import { inferTagFromPath, normalizePath } from "./pathMatcher.js";
import { detectSecuritySchemes } from "./redactor.js";
import { inferQueryParamSchema, inferSchema, mergeSchemas } from "./schema.js";

const SECURITY_SCHEME_DEFS = {
  bearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  },
  basicAuth: {
    type: "http",
    scheme: "basic",
  },
  apiKeyAuth: {
    type: "apiKey",
    in: "header",
    name: "X-API-Key",
  },
  cookieAuth: {
    type: "apiKey",
    in: "cookie",
    name: "session",
  },
  customAuthHeader: {
    type: "apiKey",
    in: "header",
    name: "Authorization",
  },
};

/**
 * Aggregate normalized HTTP exchanges by `(METHOD, normalizedPathTemplate)`
 * so both OpenAPI and test collection exporters work from one model.
 * @param {Array<object>} exchanges
 */
export function aggregateEndpoints(exchanges) {
  const endpointMap = new Map();
  const serverUrls = new Set();
  const allSecuritySchemes = new Set();

  for (const ex of exchanges) {
    if (ex.baseUrl) {
      serverUrls.add(ex.baseUrl);
    }
    const { template, params: pathParams } = normalizePath(ex.path);
    const method = ex.method.toLowerCase();
    const key = `${method} ${template}`;

    if (!endpointMap.has(key)) {
      endpointMap.set(key, {
        key,
        method,
        path: template,
        tag: inferTagFromPath(template),
        count: 0,
        totalDurationMs: 0,
        pathParams: new Map(),
        queryParams: new Map(),
        securitySchemes: new Set(),
        requestBodies: new Map(),
        responses: new Map(),
        samples: [],
      });
    }

    const ep = endpointMap.get(key);
    ep.count += 1;
    ep.totalDurationMs += ex.durationMs || 0;
    ep.samples.push(ex);

    for (const p of pathParams) {
      if (!ep.pathParams.has(p.name)) {
        ep.pathParams.set(p.name, {
          name: p.name,
          in: "path",
          required: true,
          schema: p.schema,
          example: p.value,
        });
      }
    }

    for (const [qName, qValue] of Object.entries(ex.query || {})) {
      const schema = inferQueryParamSchema(String(qValue));
      if (!ep.queryParams.has(qName)) {
        ep.queryParams.set(qName, {
          name: qName,
          in: "query",
          required: false,
          schema,
          example: qValue,
        });
      } else {
        const existing = ep.queryParams.get(qName);
        existing.schema = mergeSchemas(existing.schema, schema);
      }
    }

    const schemes = detectSecuritySchemes(ex.request?.rawHeaders || ex.request?.headers);
    for (const scheme of schemes) {
      ep.securitySchemes.add(scheme);
      allSecuritySchemes.add(scheme);
    }

    if (ex.request?.body !== null && ex.request?.body !== undefined) {
      const mediaType = ex.request.contentType || (typeof ex.request.body === "object" ? "application/json" : "text/plain");
      const schema = inferSchema(ex.request.body);
      if (!ep.requestBodies.has(mediaType)) {
        ep.requestBodies.set(mediaType, { schema, example: ex.request.body });
      } else {
        const prev = ep.requestBodies.get(mediaType);
        prev.schema = mergeSchemas(prev.schema, schema);
      }
    }

    const status = String(ex.response?.status || 200);
    if (!ep.responses.has(status)) {
      ep.responses.set(status, {
        status,
        content: new Map(),
      });
    }
    const respBucket = ep.responses.get(status);
    if (ex.response?.body !== null && ex.response?.body !== undefined) {
      const resMedia = ex.response.contentType || (typeof ex.response.body === "object" ? "application/json" : "text/plain");
      const resSchema = inferSchema(ex.response.body);
      if (!respBucket.content.has(resMedia)) {
        respBucket.content.set(resMedia, { schema: resSchema, example: ex.response.body });
      } else {
        const prev = respBucket.content.get(resMedia);
        prev.schema = mergeSchemas(prev.schema, resSchema);
      }
    }
  }

  return {
    endpoints: [...endpointMap.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)),
    servers: [...serverUrls],
    securitySchemes: [...allSecuritySchemes],
  };
}

/**
 * Generate a complete OpenAPI 3.1.0 specification object from captured exchanges.
 * @param {Array<object>} exchanges
 * @param {object} [options]
 */
export function buildOpenApiSpec(exchanges, options = {}) {
  const { endpoints, servers, securitySchemes } = aggregateEndpoints(exchanges);
  const specServers = (options.serverUrl ? [options.serverUrl] : servers).filter(Boolean);

  const spec = {
    openapi: "3.1.0",
    info: {
      title: options.title || "API Documentada via QA Traffic",
      version: options.version || "1.0.0",
      description:
        options.description ||
        "Especificação OpenAPI gerada automaticamente pelo log-to-openapi a partir de requisições HTTP reais.",
    },
    servers:
      specServers.length > 0
        ? specServers.map((url) => ({ url }))
        : [{ url: "http://localhost:3000" }],
    paths: {},
  };

  if (securitySchemes.length > 0) {
    spec.components = { securitySchemes: {} };
    for (const scheme of securitySchemes) {
      if (SECURITY_SCHEME_DEFS[scheme]) {
        spec.components.securitySchemes[scheme] = SECURITY_SCHEME_DEFS[scheme];
      }
    }
  }

  for (const ep of endpoints) {
    if (!spec.paths[ep.path]) {
      spec.paths[ep.path] = {};
    }

    const operation = {
      tags: [ep.tag],
      summary: `${ep.method.toUpperCase()} ${ep.path}`,
      operationId: `${ep.method}_${ep.path.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "root"}`,
    };

    const parameters = [...ep.pathParams.values(), ...ep.queryParams.values()];
    if (parameters.length > 0) {
      operation.parameters = parameters;
    }

    if (ep.securitySchemes.size > 0) {
      operation.security = [...ep.securitySchemes].map((s) => ({ [s]: [] }));
    }

    if (ep.requestBodies.size > 0) {
      const content = {};
      for (const [mediaType, info] of ep.requestBodies.entries()) {
        content[mediaType] = {
          schema: info.schema,
          example: info.example,
        };
      }
      operation.requestBody = {
        required: true,
        content,
      };
    }

    operation.responses = {};
    for (const [status, bucket] of ep.responses.entries()) {
      const responseObj = {
        description: `Resposta HTTP ${status} observada nos logs de QA`,
      };
      if (bucket.content.size > 0) {
        responseObj.content = {};
        for (const [mediaType, info] of bucket.content.entries()) {
          responseObj.content[mediaType] = {
            schema: info.schema,
            example: info.example,
          };
        }
      }
      operation.responses[status] = responseObj;
    }

    spec.paths[ep.path][ep.method] = operation;
  }

  return spec;
}

/**
 * Serialize a plain JS object into clean YAML without external dependencies.
 * @param {unknown} value
 * @param {number} [indent=0]
 * @returns {string}
 */
export function toYaml(value, indent = 0) {
  const pad = "  ".repeat(indent);

  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (
      value === "" ||
      /^[\d.-]|^(true|false|null|yes|no)$/i.test(value) ||
      /[:#{}[\],&*?|<>=!%@`'"\n\r]/.test(value) ||
      value.startsWith(" ") ||
      value.endsWith(" ")
    ) {
      return JSON.stringify(value);
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item !== null && typeof item === "object") {
          const rendered = toYaml(item, indent + 1);
          const trimmed = rendered.trimStart();
          return `${pad}- ${trimmed}`;
        }
        return `${pad}- ${toYaml(item, indent + 1)}`;
      })
      .join("\n");
  }

  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return entries
      .map(([key, val]) => {
        const safeKey = /^[a-zA-Z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
        if (val !== null && typeof val === "object" && (!Array.isArray(val) || val.length > 0)) {
          if (Array.isArray(val) && val.length === 0) {
            return `${pad}${safeKey}: []`;
          }
          if (!Array.isArray(val) && Object.keys(val).length === 0) {
            return `${pad}${safeKey}: {}`;
          }
          return `${pad}${safeKey}:\n${toYaml(val, indent + 1)}`;
        }
        return `${pad}${safeKey}: ${toYaml(val, indent + 1)}`;
      })
      .join("\n");
  }

  return String(value);
}
