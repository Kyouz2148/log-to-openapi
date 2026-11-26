const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NUMERIC_ID_RE = /^\d+$/;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
const VERSION_SEGMENT_RE = /^v\d+(?:\.\d+)?$/i;
const LONG_TOKEN_RE = /^(?=.*[0-9])(?=.*[a-zA-Z])[A-Za-z0-9_-]{16,}$/;

/**
 * Derive a readable OpenAPI parameter name from the preceding path segment.
 * Example: `/orders/123` -> `{orderId}`, `/users/uuid/items/5` -> `{userId}` & `{itemId}`.
 * @param {string | undefined} prevSegment
 * @param {Set<string>} usedNames
 * @returns {string}
 */
function inferParamName(prevSegment, usedNames) {
  let base = "id";
  if (prevSegment && !prevSegment.startsWith("{") && !VERSION_SEGMENT_RE.test(prevSegment)) {
    let singular = prevSegment.replace(/[^a-zA-Z0-9]/g, "");
    if (singular.endsWith("ies") && singular.length > 3) {
      singular = `${singular.slice(0, -3)}y`;
    } else if (singular.endsWith("s") && singular.length > 2 && !singular.endsWith("ss")) {
      singular = singular.slice(0, -1);
    }
    if (singular) {
      base = `${singular.charAt(0).toLowerCase()}${singular.slice(1)}Id`;
    }
  }

  let candidate = base;
  let counter = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base}${counter}`;
    counter += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * Check if a concrete URL segment represents a dynamic identifier rather than a static route name.
 * @param {string} segment
 */
export function isDynamicSegment(segment) {
  if (!segment || VERSION_SEGMENT_RE.test(segment)) {
    return false;
  }
  return (
    NUMERIC_ID_RE.test(segment) ||
    UUID_RE.test(segment) ||
    OBJECT_ID_RE.test(segment) ||
    LONG_TOKEN_RE.test(segment)
  );
}

/**
 * Infer schema metadata for a concrete path parameter example.
 * @param {string} value
 */
export function inferPathParamSchema(value) {
  if (NUMERIC_ID_RE.test(value)) {
    return { type: "integer" };
  }
  if (UUID_RE.test(value)) {
    return { type: "string", format: "uuid" };
  }
  return { type: "string" };
}

/**
 * Normalize a raw request path (without query string) into an OpenAPI path template
 * and extract concrete path parameters.
 * @param {string} rawPath
 * @returns {{ template: string, params: Array<{ name: string, value: string, schema: object }> }}
 */
export function normalizePath(rawPath) {
  const cleanPath = (rawPath || "/").split("?")[0] || "/";
  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { template: "/", params: [] };
  }

  const usedNames = new Set();
  const params = [];
  const normalizedSegments = segments.map((segment, index) => {
    if (isDynamicSegment(segment)) {
      const prev = index > 0 ? segments[index - 1] : undefined;
      const name = inferParamName(prev, usedNames);
      params.push({
        name,
        value: segment,
        schema: inferPathParamSchema(segment),
      });
      return `{${name}}`;
    }
    return segment;
  });

  return {
    template: `/${normalizedSegments.join("/")}`,
    params,
  };
}

/**
 * Derive a clean OpenAPI tag name from a normalized route template.
 * Skips prefixes like `/api` or `/v1`.
 * @param {string} template
 */
export function inferTagFromPath(template) {
  const segments = template
    .split("/")
    .filter(Boolean)
    .filter((seg) => !seg.startsWith("{"));

  for (const seg of segments) {
    if (seg.toLowerCase() === "api" || VERSION_SEGMENT_RE.test(seg)) {
      continue;
    }
    return seg;
  }
  return "default";
}
