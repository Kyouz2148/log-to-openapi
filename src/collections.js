import { aggregateEndpoints } from "./openapi.js";

/**
 * Pick the most representative sample exchange for an endpoint (preferring 2xx responses).
 * @param {object} ep
 */
function pickRepresentativeSample(ep) {
  const okSample = ep.samples.find((s) => s.response.status >= 200 && s.response.status < 300);
  return okSample || ep.samples[0];
}

/**
 * Generate a Postman Collection v2.1 JSON object ready for import and automated Newman runs.
 * @param {Array<object>} exchanges
 * @param {object} [options]
 */
export function buildPostmanCollection(exchanges, options = {}) {
  const { endpoints, servers, securitySchemes } = aggregateEndpoints(exchanges);
  const baseUrl = options.serverUrl || servers[0] || "http://localhost:3000";
  const folders = new Map();

  for (const ep of endpoints) {
    const sample = pickRepresentativeSample(ep);
    const expectedStatus = sample.response?.status || 200;

    const headerList = Object.entries(sample.request?.headers || {})
      .filter(([key]) => key !== "host" && key !== "content-length")
      .map(([key, value]) => ({
        key,
        value: key === "authorization" && value.startsWith("Bearer ") ? "Bearer {{bearerToken}}" : String(value),
      }));

    const queryList = Object.entries(sample.query || {}).map(([key, value]) => ({
      key,
      value: String(value),
    }));

    const pathSegments = sample.path.split("/").filter(Boolean);
    const querySuffix = queryList.length > 0
      ? `?${queryList.map((q) => `${encodeURIComponent(q.key)}=${encodeURIComponent(q.value)}`).join("&")}`
      : "";

    const requestObj = {
      method: ep.method.toUpperCase(),
      header: headerList,
      url: {
        raw: `{{baseUrl}}${sample.path}${querySuffix}`,
        host: ["{{baseUrl}}"],
        path: pathSegments,
        query: queryList,
      },
    };

    if (sample.request?.body !== null && sample.request?.body !== undefined) {
      requestObj.body = {
        mode: "raw",
        raw:
          typeof sample.request.body === "string"
            ? sample.request.body
            : JSON.stringify(sample.request.body, null, 2),
        options: {
          raw: {
            language: sample.request.contentType?.includes("json") || typeof sample.request.body === "object"
              ? "json"
              : "text",
          },
        },
      };
    }

    const item = {
      name: `${ep.method.toUpperCase()} ${ep.path}`,
      request: requestObj,
      event: [
        {
          listen: "test",
          script: {
            type: "text/javascript",
            exec: [
              `pm.test("Status code is ${expectedStatus}", function () {`,
              `  pm.response.to.have.status(${expectedStatus});`,
              "});",
            ],
          },
        },
      ],
    };

    if (!folders.has(ep.tag)) {
      folders.set(ep.tag, { name: ep.tag, item: [] });
    }
    folders.get(ep.tag).item.push(item);
  }

  const variables = [{ key: "baseUrl", value: baseUrl }];
  if (securitySchemes.includes("bearerAuth")) {
    variables.push({ key: "bearerToken", value: "REPLACE_WITH_TOKEN" });
  }

  return {
    info: {
      name: options.title || "API Collection (log-to-openapi)",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    variable: variables,
    item: [...folders.values()],
  };
}

/**
 * Generate a `.http` file compatible with VS Code REST Client and JetBrains HTTP Client.
 * @param {Array<object>} exchanges
 * @param {object} [options]
 */
export function buildHttpFile(exchanges, options = {}) {
  const { endpoints, servers } = aggregateEndpoints(exchanges);
  const baseUrl = options.serverUrl || servers[0] || "http://localhost:3000";
  const lines = [
    `@baseUrl = ${baseUrl}`,
    `@bearerToken = REPLACE_WITH_TOKEN`,
    "",
  ];

  for (const ep of endpoints) {
    const sample = pickRepresentativeSample(ep);
    const qs = Object.entries(sample.query || {});
    const querySuffix =
      qs.length > 0
        ? `?${qs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
        : "";

    lines.push(`### ${ep.method.toUpperCase()} ${ep.path} (status observado: ${sample.response?.status || 200})`);
    lines.push(`${ep.method.toUpperCase()} {{baseUrl}}${sample.path}${querySuffix}`);

    for (const [key, value] of Object.entries(sample.request?.headers || {})) {
      if (key === "host" || key === "content-length") continue;
      const outValue = key === "authorization" && value.startsWith("Bearer ") ? "Bearer {{bearerToken}}" : value;
      lines.push(`${key}: ${outValue}`);
    }

    if (sample.request?.body !== null && sample.request?.body !== undefined) {
      lines.push("");
      lines.push(
        typeof sample.request.body === "string"
          ? sample.request.body
          : JSON.stringify(sample.request.body, null, 2),
      );
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Generate an executable Node.js (`node:test`) smoke test suite derived from captured QA traffic.
 * @param {Array<object>} exchanges
 * @param {object} [options]
 */
export function buildNodeSmokeTests(exchanges, options = {}) {
  const { endpoints, servers } = aggregateEndpoints(exchanges);
  const defaultBaseUrl = options.serverUrl || servers[0] || "http://localhost:3000";

  const testCases = endpoints.map((ep) => {
    const sample = pickRepresentativeSample(ep);
    const qs = Object.entries(sample.query || {});
    const querySuffix =
      qs.length > 0
        ? `?${qs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
        : "";

    const headers = {};
    for (const [k, v] of Object.entries(sample.request?.headers || {})) {
      if (k !== "host" && k !== "content-length" && k !== "authorization") {
        headers[k] = v;
      }
    }

    return {
      name: `${ep.method.toUpperCase()} ${ep.path} -> ${sample.response?.status || 200}`,
      method: ep.method.toUpperCase(),
      urlPath: `${sample.path}${querySuffix}`,
      headers,
      hasAuth: Boolean(sample.request?.headers?.authorization),
      body: sample.request?.body ?? null,
      expectedStatus: sample.response?.status || 200,
    };
  });

  return `import assert from "node:assert/strict";
import test from "node:test";

const BASE_URL = process.env.API_BASE_URL || ${JSON.stringify(defaultBaseUrl)};
const AUTH_TOKEN = process.env.API_TOKEN || "";

const CASES = ${JSON.stringify(testCases, null, 2)};

for (const tc of CASES) {
  test(tc.name, async () => {
    const headers = { ...tc.headers };
    if (tc.hasAuth && AUTH_TOKEN) {
      headers.authorization = AUTH_TOKEN.startsWith("Bearer ") ? AUTH_TOKEN : \`Bearer \${AUTH_TOKEN}\`;
    }

    const init = {
      method: tc.method,
      headers,
    };

    if (tc.body !== null && tc.method !== "GET" && tc.method !== "HEAD") {
      init.body = typeof tc.body === "string" ? tc.body : JSON.stringify(tc.body);
      if (!headers["content-type"] && typeof tc.body === "object") {
        headers["content-type"] = "application/json";
      }
    }

    const res = await fetch(\`\${BASE_URL}\${tc.urlPath}\`, init);
    assert.equal(res.status, tc.expectedStatus);
  });
}
`;
}
