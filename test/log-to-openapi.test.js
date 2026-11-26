import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  buildOpenApiSpec,
  generateFromCaptureFile,
  inferSchema,
  mergeSchemas,
  normalizePath,
  parseCaptureContent,
  startProxyRecorder,
  toYaml,
} from "../src/index.js";

test("normalizePath detects numeric IDs, UUIDs, and ObjectIds without touching static segments", () => {
  const simple = normalizePath("/api/v1/users/42");
  assert.equal(simple.template, "/api/v1/users/{userId}");
  assert.deepEqual(simple.params[0].schema, { type: "integer" });

  const nested = normalizePath("/orders/550e8400-e29b-41d4-a716-446655440000/items/9");
  assert.equal(nested.template, "/orders/{orderId}/items/{itemId}");
  assert.deepEqual(nested.params[0].schema, { type: "string", format: "uuid" });

  const staticRoute = normalizePath("/api/v2/users/me/settings");
  assert.equal(staticRoute.template, "/api/v2/users/me/settings");
  assert.equal(staticRoute.params.length, 0);
});

test("inferSchema and mergeSchemas handle formats, nullable values, and partial required keys", () => {
  const first = inferSchema({
    id: 1,
    email: "qa@example.com",
    createdAt: "2026-11-26T10:00:00Z",
    nickname: null,
  });
  const second = inferSchema({
    id: 2,
    email: "dev@example.com",
    createdAt: "2026-11-26T11:00:00Z",
    nickname: "kyouz",
    role: "admin",
  });

  const merged = mergeSchemas(first, second);
  assert.deepEqual(merged.properties.id, { type: "integer" });
  assert.deepEqual(merged.properties.email, { type: "string", format: "email" });
  assert.deepEqual(merged.properties.createdAt, { type: "string", format: "date-time" });
  assert.deepEqual(merged.properties.nickname, { type: ["string", "null"] });
  assert.deepEqual(merged.required, ["id", "email", "createdAt", "nickname"]);
});

test("parseCaptureContent supports Chrome HAR 1.2 exports and redacts sensitive fields", () => {
  const har = JSON.stringify({
    log: {
      entries: [
        {
          startedDateTime: "2026-11-26T10:15:00.000Z",
          time: 34,
          request: {
            method: "POST",
            url: "https://api.example.com/v1/sessions?remember=true",
            headers: [
              { name: "Authorization", value: "Bearer secret-jwt-token" },
              { name: "Content-Type", value: "application/json" },
            ],
            postData: {
              mimeType: "application/json",
              text: JSON.stringify({ email: "user@example.com", password: "my-secret-password" }),
            },
          },
          response: {
            status: 201,
            headers: [{ name: "Content-Type", value: "application/json" }],
            content: {
              mimeType: "application/json",
              text: JSON.stringify({ access_token: "abc", userId: 7 }),
            },
          },
        },
      ],
    },
  });

  const exchanges = parseCaptureContent(har);
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].request.headers.authorization, "Bearer <REDACTED>");
  assert.equal(exchanges[0].request.body.password, "<REDACTED>");
  assert.equal(exchanges[0].response.body.access_token, "<REDACTED>");

  const spec = buildOpenApiSpec(exchanges);
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.components.securitySchemes.bearerAuth);
  assert.ok(spec.paths["/v1/sessions"].post);
  assert.match(toYaml(spec), /openapi: "3\.1\.0"/);
});

test("live proxy recorder captures real HTTP QA session and generates OpenAPI, Postman, .http, and Node smoke tests", async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "log2openapi-"));
  const targetServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && req.url === "/users") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: 101, name: body.name, email: body.email }));
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/users/101")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: 101, name: "Alan", active: true }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });
  });

  await new Promise((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  const targetPort = targetServer.address().port;
  const captureFile = path.join(tempDir, "session.ndjson");
  const outDir = path.join(tempDir, "out");

  const recorder = await startProxyRecorder({
    targetUrl: `http://127.0.0.1:${targetPort}`,
    port: 0,
    captureFile,
    ignorePaths: ["/health"],
  });

  try {
    // Ignored path
    const healthRes = await fetch(`${recorder.listenUrl}/health`);
    assert.equal(healthRes.status, 200);

    // POST /users
    const createRes = await fetch(`${recorder.listenUrl}/users`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer qa-token-123",
      },
      body: JSON.stringify({ name: "Alan", email: "alan@example.com", password: "123" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.id, 101);

    // GET /users/101?verbose=true
    const getRes = await fetch(`${recorder.listenUrl}/users/101?verbose=true`, {
      headers: { authorization: "Bearer qa-token-123" },
    });
    assert.equal(getRes.status, 200);
  } finally {
    await recorder.close();
  }

  assert.equal(recorder.getCapturedCount(), 2);

  try {
    const generated = await generateFromCaptureFile(captureFile, {
      outDir,
      title: "Sample QA API",
    });

    assert.equal(generated.summary.totalRequests, 2);
    assert.equal(generated.summary.uniqueEndpoints, 2);

    const openApiJson = JSON.parse(readFileSync(path.join(outDir, "openapi.json"), "utf8"));
    const postmanJson = JSON.parse(readFileSync(path.join(outDir, "collection.postman.json"), "utf8"));
    const httpText = readFileSync(path.join(outDir, "requests.http"), "utf8");
    const smokeFile = path.join(outDir, "api.smoke.test.mjs");
    const smokeText = readFileSync(smokeFile, "utf8");

    assert.ok(openApiJson.paths["/users"].post);
    assert.ok(openApiJson.paths["/users/{userId}"].get);
    assert.equal(openApiJson.paths["/users"].post.requestBody.content["application/json"].example.password, "<REDACTED>");
    assert.equal(postmanJson.item.length, 1);
    assert.equal(postmanJson.item[0].item.length, 2);
    assert.match(httpText, /POST \{\{baseUrl\}\}\/users/);
    assert.match(smokeText, /POST \/users -> 201/);

    // Execute the auto-generated smoke test suite asynchronously so targetServer's event loop stays free!
    const execFileAsync = promisify(execFile);
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const { stdout: testOutput } = await execFileAsync(process.execPath, ["--test", smokeFile], {
      encoding: "utf8",
      env: {
        ...cleanEnv,
        API_BASE_URL: `http://127.0.0.1:${targetPort}`,
        API_TOKEN: "qa-token-123",
      },
    });
    assert.match(testOutput, /pass 2/);
  } finally {
    targetServer.closeAllConnections?.();
    await new Promise((resolve) => targetServer.close(resolve));
    rmSync(tempDir, { recursive: true, force: true });
  }
});
