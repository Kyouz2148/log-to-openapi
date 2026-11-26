const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URI_RE = /^https?:\/\/[^\s]+$/i;

/**
 * Detect common JSON Schema string formats.
 * @param {string} value
 */
export function inferStringFormat(value) {
  if (UUID_RE.test(value)) return "uuid";
  if (EMAIL_RE.test(value)) return "email";
  if (ISO_DATE_TIME_RE.test(value)) return "date-time";
  if (ISO_DATE_RE.test(value)) return "date";
  if (URI_RE.test(value)) return "uri";
  return null;
}

/**
 * Infer a JSON Schema (OpenAPI 3.1 compatible) from a single JS value.
 * @param {unknown} value
 * @returns {object}
 */
export function inferSchema(value) {
  if (value === null) {
    return { type: "null" };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { type: "array", items: {} };
    }
    const itemSchema = value
      .slice(0, 20)
      .map((item) => inferSchema(item))
      .reduce((acc, next) => mergeSchemas(acc, next));
    return { type: "array", items: itemSchema };
  }
  if (typeof value === "object") {
    const properties = {};
    const required = [];
    for (const [key, nested] of Object.entries(value)) {
      properties[key] = inferSchema(nested);
      required.push(key);
    }
    const schema = {
      type: "object",
      properties,
    };
    if (required.length > 0) {
      schema.required = required;
    }
    return schema;
  }
  if (typeof value === "number") {
    return { type: Number.isInteger(value) ? "integer" : "number" };
  }
  if (typeof value === "boolean") {
    return { type: "boolean" };
  }
  if (typeof value === "string") {
    const format = inferStringFormat(value);
    return format ? { type: "string", format } : { type: "string" };
  }
  return {};
}

/**
 * Merge two inferred JSON Schemas from multiple observations of the same endpoint.
 * Preserves `required` only for keys present in every observed payload.
 * @param {object} a
 * @param {object} b
 * @returns {object}
 */
export function mergeSchemas(a, b) {
  if (!a || Object.keys(a).length === 0) return b || {};
  if (!b || Object.keys(b).length === 0) return a || {};

  if (JSON.stringify(a) === JSON.stringify(b)) {
    return a;
  }

  // Merge object + object
  if (a.type === "object" && b.type === "object") {
    const propsA = a.properties || {};
    const propsB = b.properties || {};
    const allKeys = new Set([...Object.keys(propsA), ...Object.keys(propsB)]);
    const properties = {};

    for (const key of allKeys) {
      if (propsA[key] && propsB[key]) {
        properties[key] = mergeSchemas(propsA[key], propsB[key]);
      } else {
        properties[key] = propsA[key] || propsB[key];
      }
    }

    const reqA = new Set(a.required || []);
    const reqB = new Set(b.required || []);
    const required = [...reqA].filter((key) => reqB.has(key));

    const merged = { type: "object", properties };
    if (required.length > 0) {
      merged.required = required;
    }
    return merged;
  }

  // Merge array + array
  if (a.type === "array" && b.type === "array") {
    return {
      type: "array",
      items: mergeSchemas(a.items || {}, b.items || {}),
    };
  }

  // Integer + Number -> Number
  if (
    (a.type === "integer" && b.type === "number") ||
    (a.type === "number" && b.type === "integer")
  ) {
    return { type: "number" };
  }

  // String + String (different formats) -> drop conflicting format
  if (a.type === "string" && b.type === "string") {
    return a.format && a.format === b.format ? { type: "string", format: a.format } : { type: "string" };
  }

  // Type + null -> OpenAPI 3.1 type array
  if (b.type === "null" && typeof a.type === "string" && a.type !== "null") {
    return { ...a, type: [a.type, "null"] };
  }
  if (a.type === "null" && typeof b.type === "string" && b.type !== "null") {
    return { ...b, type: [b.type, "null"] };
  }
  if (Array.isArray(a.type) && b.type === "null") {
    return a.type.includes("null") ? a : { ...a, type: [...a.type, "null"] };
  }
  if (Array.isArray(b.type) && a.type === "null") {
    return b.type.includes("null") ? b : { ...b, type: [...b.type, "null"] };
  }

  // Incompatible primitive/complex shapes -> oneOf deduplicated
  const variants = [...(a.oneOf || [a]), ...(b.oneOf || [b])];
  const unique = [];
  const seen = new Set();
  for (const variant of variants) {
    const key = JSON.stringify(variant);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(variant);
    }
  }
  return unique.length === 1 ? unique[0] : { oneOf: unique };
}

/**
 * Infer scalar OpenAPI schema for a query string value.
 * @param {string} raw
 */
export function inferQueryParamSchema(raw) {
  if (/^(true|false)$/i.test(raw)) {
    return { type: "boolean" };
  }
  if (/^-?\d+$/.test(raw)) {
    return { type: "integer" };
  }
  if (/^-?\d+\.\d+$/.test(raw)) {
    return { type: "number" };
  }
  const format = inferStringFormat(raw);
  return format ? { type: "string", format } : { type: "string" };
}
