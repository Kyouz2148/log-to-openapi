import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildHttpFile,
  buildNodeSmokeTests,
  buildPostmanCollection,
} from "./collections.js";
import { aggregateEndpoints, buildOpenApiSpec, toYaml } from "./openapi.js";
import { parseCaptureContent, parseCaptureFile } from "./parser.js";

export {
  buildHttpFile,
  buildNodeSmokeTests,
  buildPostmanCollection,
} from "./collections.js";
export { aggregateEndpoints, buildOpenApiSpec, toYaml } from "./openapi.js";
export { normalizeExchange, parseCaptureContent, parseCaptureFile } from "./parser.js";
export { inferPathParamSchema, inferTagFromPath, isDynamicSegment, normalizePath } from "./pathMatcher.js";
export { startProxyRecorder } from "./proxy.js";
export { detectSecuritySchemes, redactHeaders, redactPayload } from "./redactor.js";
export { inferQueryParamSchema, inferSchema, inferStringFormat, mergeSchemas } from "./schema.js";

/**
 * Summarize discovered endpoints for terminal inspection.
 * @param {Array<object>} exchanges
 */
export function summarizeExchanges(exchanges) {
  const { endpoints, servers, securitySchemes } = aggregateEndpoints(exchanges);
  return {
    totalRequests: exchanges.length,
    uniqueEndpoints: endpoints.length,
    servers,
    securitySchemes,
    endpoints: endpoints.map((ep) => ({
      method: ep.method.toUpperCase(),
      path: ep.path,
      tag: ep.tag,
      hits: ep.count,
      avgDurationMs: ep.count > 0 ? Math.round(ep.totalDurationMs / ep.count) : 0,
      statuses: [...ep.responses.keys()].map(Number).sort((a, b) => a - b),
    })),
  };
}

/**
 * Generate OpenAPI JSON/YAML, Postman collection, `.http`, and automated Node smoke tests
 * from normalized exchanges and write selected outputs to disk.
 * @param {Array<object>} exchanges
 * @param {object} [options]
 */
export async function generateArtifactsFromExchanges(exchanges, options = {}) {
  const outDir = path.resolve(options.outDir || "./docs-generated");
  const formats = new Set(
    options.formats && options.formats.length > 0
      ? options.formats
      : ["openapi", "yaml", "postman", "http", "tests"],
  );

  const openApiSpec = buildOpenApiSpec(exchanges, options);
  const postmanCollection = buildPostmanCollection(exchanges, options);
  const httpFileContent = buildHttpFile(exchanges, options);
  const smokeTestsContent = buildNodeSmokeTests(exchanges, options);
  const yamlContent = `${toYaml(openApiSpec)}\n`;

  const writtenFiles = [];
  if (!options.dryRun) {
    await mkdir(outDir, { recursive: true });

    if (formats.has("all") || formats.has("openapi")) {
      const target = path.join(outDir, "openapi.json");
      await writeFile(target, `${JSON.stringify(openApiSpec, null, 2)}\n`, "utf8");
      writtenFiles.push(target);
    }
    if (formats.has("all") || formats.has("yaml")) {
      const target = path.join(outDir, "openapi.yaml");
      await writeFile(target, yamlContent, "utf8");
      writtenFiles.push(target);
    }
    if (formats.has("all") || formats.has("postman")) {
      const target = path.join(outDir, "collection.postman.json");
      await writeFile(target, `${JSON.stringify(postmanCollection, null, 2)}\n`, "utf8");
      writtenFiles.push(target);
    }
    if (formats.has("all") || formats.has("http")) {
      const target = path.join(outDir, "requests.http");
      await writeFile(target, httpFileContent, "utf8");
      writtenFiles.push(target);
    }
    if (formats.has("all") || formats.has("tests")) {
      const target = path.join(outDir, "api.smoke.test.mjs");
      await writeFile(target, smokeTestsContent, "utf8");
      writtenFiles.push(target);
    }
  }

  return {
    outDir,
    writtenFiles,
    summary: summarizeExchanges(exchanges),
    openApiSpec,
    yamlContent,
    postmanCollection,
    httpFileContent,
    smokeTestsContent,
  };
}

/**
 * Read a capture file (`.ndjson`, `.har`, or `.json`) and generate all artifacts.
 * @param {string} inputFile
 * @param {object} [options]
 */
export async function generateFromCaptureFile(inputFile, options = {}) {
  const exchanges = await parseCaptureFile(path.resolve(inputFile));
  return generateArtifactsFromExchanges(exchanges, options);
}
