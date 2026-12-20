/**
 * Config-driven request and response mapping.
 *
 * Most carrier REST APIs differ only in field names and nesting, not in
 * substance. Rather than writing an adapter class per carrier, the generic REST
 * adapter is driven by two JSON maps stored on the courier_endpoints row — so
 * onboarding a typical carrier is configuration, not code.
 */

export type PathValue = string | number | boolean | null | undefined | PathValue[] | { [k: string]: PathValue };

/**
 * Reads a dotted path with array indexing: `data.shipments[0].awb_no`.
 * Returns undefined rather than throwing — a carrier omitting an optional
 * field must not crash ingestion.
 */
export function getPath(source: unknown, path: string): unknown {
  if (source == null) return undefined;
  const segments = path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);

  let cursor: unknown = source;
  for (const segment of segments) {
    if (cursor == null) return undefined;
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      cursor = cursor[index];
    } else if (typeof cursor === 'object') {
      cursor = (cursor as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return cursor;
}

/** Segments that would write to the prototype chain instead of the object. */
const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Writes a dotted path, creating intermediate objects and arrays as needed.
 * Maps are admin-edited JSON, so a path like `__proto__.polluted` must fail
 * loudly rather than mutate every object in the process.
 */
export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  for (const segment of segments) {
    if (UNSAFE_SEGMENTS.has(segment)) throw new Error(`Unsafe path segment "${segment}" in "${path}"`);
  }
  let cursor: Record<string, unknown> | unknown[] = target;

  segments.forEach((segment, index) => {
    const isLast = index === segments.length - 1;
    const nextIsIndex = !isLast && /^\d+$/.test(segments[index + 1]!);

    if (isLast) {
      if (Array.isArray(cursor)) cursor[Number(segment)] = value;
      else (cursor as Record<string, unknown>)[segment] = value;
      return;
    }

    let next = Array.isArray(cursor)
      ? (cursor as unknown[])[Number(segment)]
      : (cursor as Record<string, unknown>)[segment];

    if (next == null || typeof next !== 'object') {
      next = nextIsIndex ? [] : {};
      if (Array.isArray(cursor)) (cursor as unknown[])[Number(segment)] = next;
      else (cursor as Record<string, unknown>)[segment] = next;
    }
    cursor = next as Record<string, unknown> | unknown[];
  });
}

/**
 * A request map is `{ "carrier.field.path": "$.our.field.path" }`.
 * Values starting with `$.` are read from the source; anything else is a
 * literal, which is how per-carrier constants (account codes, product codes)
 * are configured without code.
 */
export function applyRequestMap(
  source: Record<string, unknown>,
  map: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [target, expression] of Object.entries(map)) {
    if (typeof expression === 'string' && expression.startsWith('$.')) {
      const value = getPath(source, expression.slice(2));
      if (value !== undefined) setPath(out, target, value);
    } else {
      setPath(out, target, expression);
    }
  }
  return out;
}

/** A response map is `{ "ourField": "carrier.response.path" }`. */
export function applyResponseMap(
  response: unknown,
  map: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [target, path] of Object.entries(map)) {
    const value = getPath(response, path);
    if (value !== undefined) setPath(out, target, value);
  }
  return out;
}

const SECRET_KEY_RE = /(api[-_]?key|secret|password|passwd|token|authorization|auth|credential|account[-_]?id|signature|integration[-_]?code|merchant[-_]?code)/i;

/**
 * Redacts secrets before a request or response is written to courier_api_logs.
 *
 * Applied at the logging boundary rather than at the call site, so a new
 * carrier adapter cannot accidentally leak a credential into the log table by
 * forgetting to sanitise.
 */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[depth-limit]';
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY_RE.test(key) ? '***REDACTED***' : redactSecrets(v, depth + 1);
  }
  return out;
}
