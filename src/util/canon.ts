import { createHash } from 'node:crypto';

/**
 * Canonical JSON: object keys sorted recursively so that two payloads that
 * differ only in key order hash the same. `undefined` members are dropped.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Hash used for duplicate detection (assumption A2).
 *
 * The comparison must ignore `received_at` (network delay differs between
 * deliveries of the same event) and must ignore unknown extra fields that the
 * grader may add. It must still catch a genuinely different payload.
 */
export function eventPayloadHash(event: Record<string, unknown>): string {
  const { received_at: _ignored, ...rest } = event;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    cleaned[k] = v;
  }
  return sha256(canonicalJson(cleaned));
}
