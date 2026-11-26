import { readFile } from "node:fs/promises";
import { redactHeaders, redactPayload } from "./redactor.js";

/**
 * Parse a body string as JSON if content-type or payload looks like JSON.
 * @param {string | unknown} rawBody
 * @param {string} [contentType=""]
 */
export function parseBodyValue(rawBody, contentType = "") {
  if (rawBody === undefined || rawBody === null || rawBody === "") {
    return null;
  }
  if (typeof rawBody === "object") {
    return redactPayload(rawBody);
  }
  const text = String(rawBody).trim();
  if (!text) {
    return null;
  }

  const looksJson =
    contentType.toLowerCase().includes("json") ||
    text.startsWith("{") ||
    text.startsWith("[");

  if (looksJson) {
    try {
      return redactPayload(JSON.parse(text));
    } catch {
      return text;
    }
  }
  return text;
}

/**
 * Normalize an array of HTTP Archive (HAR) header objects into a lowercase dictionary.
 * @param {Array<{name: string, value: string}>} headerList
 */
function harHeadersToMap(headerList = []) {
  const out = {};
  for (const item of headerList) {
    if (item && item.name) {
      out[item.name.toLowerCase()] = item.value ?? "";
    }
  }
  return out;
}

/**
 * Normalize one captured exchange entry (either native NDJSON record or HAR entry).
 * @param {object} entry
 */
export function normalizeExchange(entry) {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  // HAR 1.2 entry format
  if (entry.request && entry.response && typeof entry.request.url === "string") {
    let urlObj;
    try {
      urlObj = new URL(entry.request.url);
    } catch {
      urlObj = new URL(`http://localhost${entry.request.url.startsWith("/") ? "" : "/"}${entry.request.url}`);
    }

    const reqHeaders = redactHeaders(harHeadersToMap(entry.request.headers));
    const resHeaders = redactHeaders(harHeadersToMap(entry.response.headers));
    const rawHeaders = harHeadersToMap(entry.request.headers);

    const reqMime = entry.request.postData?.mimeType || reqHeaders["content-type"] || "";
    const resMime = entry.response.content?.mimeType || resHeaders["content-type"] || "";

    const query = {};
    for (const [k, v] of urlObj.searchParams.entries()) {
      query[k] = v;
    }

    return {
      timestamp: entry.startedDateTime || new Date().toISOString(),
      method: (entry.request.method || "GET").toUpperCase(),
      baseUrl: `${urlObj.protocol}//${urlObj.host}`,
      path: urlObj.pathname || "/",
      query,
      durationMs: Math.round(Number(entry.time || 0)),
      request: {
        headers: reqHeaders,
        rawHeaders,
        contentType: reqMime.split(";")[0].trim(),
        body: parseBodyValue(entry.request.postData?.text, reqMime),
      },
      response: {
        status: Number(entry.response.status || 200),
        headers: resHeaders,
        contentType: resMime.split(";")[0].trim(),
        body: parseBodyValue(entry.response.content?.text, resMime),
      },
    };
  }

  // Native capture record
  const method = String(entry.method || "GET").toUpperCase();
  const rawUrl = String(entry.path || entry.url || "/");
  let path = rawUrl;
  const query = { ...(entry.query || {}) };

  if (rawUrl.includes("?")) {
    const [p, qs] = rawUrl.split("?");
    path = p || "/";
    for (const [k, v] of new URLSearchParams(qs).entries()) {
      if (!(k in query)) {
        query[k] = v;
      }
    }
  }

  const reqHeaders = entry.request?.headers || entry.requestHeaders || {};
  const resHeaders = entry.response?.headers || entry.responseHeaders || {};
  const reqType = entry.request?.contentType || reqHeaders["content-type"] || "";
  const resType = entry.response?.contentType || resHeaders["content-type"] || "";

  return {
    timestamp: entry.timestamp || new Date().toISOString(),
    method,
    baseUrl: entry.baseUrl || null,
    path,
    query,
    durationMs: Number(entry.durationMs || 0),
    request: {
      headers: redactHeaders(reqHeaders),
      rawHeaders: entry.request?.rawHeaders || reqHeaders,
      contentType: String(reqType).split(";")[0].trim(),
      body: parseBodyValue(entry.request?.body ?? entry.requestBody, reqType),
    },
    response: {
      status: Number(entry.response?.status ?? entry.status ?? 200),
      headers: redactHeaders(resHeaders),
      contentType: String(resType).split(";")[0].trim(),
      body: parseBodyValue(entry.response?.body ?? entry.responseBody, resType),
    },
  };
}

/**
 * Parse NDJSON, HAR, or JSON array log content into normalized HTTP exchanges.
 * @param {string} rawText
 */
export function parseCaptureContent(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return [];
  }

  // Check if entire file is JSON (HAR or JSON array)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeExchange).filter(Boolean);
      }
      if (parsed?.log?.entries && Array.isArray(parsed.log.entries)) {
        return parsed.log.entries.map(normalizeExchange).filter(Boolean);
      }
      // Single object exchange
      if (parsed && typeof parsed === "object" && (parsed.method || parsed.request)) {
        const single = normalizeExchange(parsed);
        return single ? [single] : [];
      }
    } catch {
      // Fallback to NDJSON line-by-line below
    }
  }

  const results = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    try {
      const parsed = JSON.parse(clean);
      const normalized = normalizeExchange(parsed);
      if (normalized) {
        results.push(normalized);
      }
    } catch {
      // Ignore malformed lines cleanly
    }
  }
  return results;
}

/**
 * Read and parse an `.ndjson`, `.har`, or `.json` capture file from disk.
 * @param {string} filePath
 */
export async function parseCaptureFile(filePath) {
  const content = await readFile(filePath, "utf8");
  return parseCaptureContent(content);
}
