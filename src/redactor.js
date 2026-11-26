const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-access-token",
]);

const SENSITIVE_BODY_KEYS = new Set([
  "password",
  "senha",
  "pass",
  "secret",
  "client_secret",
  "clientsecret",
  "token",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "api_key",
  "apikey",
  "private_key",
]);

/**
 * Inspect headers to infer OpenAPI security schemes without leaking credentials.
 * @param {Record<string, string>} headers
 * @returns {string[]}
 */
export function detectSecuritySchemes(headers = {}) {
  const detected = new Set();
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    const val = String(rawValue || "");
    if (key === "authorization") {
      if (/^bearer\s+/i.test(val)) {
        detected.add("bearerAuth");
      } else if (/^basic\s+/i.test(val)) {
        detected.add("basicAuth");
      } else {
        detected.add("customAuthHeader");
      }
    } else if (key === "x-api-key" || key === "x-auth-token") {
      detected.add("apiKeyAuth");
    } else if (key === "cookie") {
      detected.add("cookieAuth");
    }
  }
  return [...detected];
}

/**
 * Redact sensitive headers while keeping header names visible.
 * @param {Record<string, string | string[]>} headers
 * @returns {Record<string, string>}
 */
export function redactHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const stringVal = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    if (SENSITIVE_HEADERS.has(lower)) {
      if (lower === "authorization" && /^bearer\s+/i.test(stringVal)) {
        out[lower] = "Bearer <REDACTED>";
      } else if (lower === "authorization" && /^basic\s+/i.test(stringVal)) {
        out[lower] = "Basic <REDACTED>";
      } else {
        out[lower] = "<REDACTED>";
      }
    } else {
      out[lower] = stringVal;
    }
  }
  return out;
}

/**
 * Recursively redact sensitive JSON payload keys while preserving structure and types.
 * @param {unknown} value
 * @returns {unknown}
 */
export function redactPayload(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactPayload(item));
  }
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, nested] of Object.entries(value)) {
      if (SENSITIVE_BODY_KEYS.has(key.toLowerCase())) {
        result[key] = typeof nested === "string" ? "<REDACTED>" : nested;
      } else {
        result[key] = redactPayload(nested);
      }
    }
    return result;
  }
  return value;
}
