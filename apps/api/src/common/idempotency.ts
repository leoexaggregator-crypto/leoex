import { createHash } from 'node:crypto';

/**
 * Inbound idempotency.
 *
 * The rule this exists to enforce: a repeated request must never create a
 * second shipment. Duplicate bookings cost real money, produce two AWBs for one
 * parcel, and corrupt COD reconciliation. Mobile clients generate the key when
 * the user taps confirm, so a retry after a network drop is safe by
 * construction rather than by luck.
 */

export interface IdempotencyRecord {
  readonly key: string;
  readonly endpoint: string;
  readonly requestHash: string;
  readonly status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  readonly responseStatus: number | null;
  readonly responseSnapshot: unknown;
  readonly lockedAt: Date;
  readonly expiresAt: Date;
}

export type IdempotencyDecision =
  | { readonly kind: 'PROCEED' }
  | { readonly kind: 'REPLAY'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'CONFLICT'; readonly message: string }
  | { readonly kind: 'IN_FLIGHT'; readonly message: string }
  | { readonly kind: 'RETRY_AFTER_FAILURE' };

/** Stable hash over the request body, insensitive to key ordering. */
export function hashRequest(body: unknown): string {
  return createHash('sha256').update(canonicalise(body)).digest('hex');
}

function canonicalise(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalise).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalise(v)}`).join(',')}}`;
}

export interface IdempotencyOptions {
  /** How long an IN_PROGRESS record is trusted before it is treated as stale. */
  readonly staleLockMs?: number;
}

/**
 * Decides what to do with an incoming request that carries an idempotency key.
 *
 * Five outcomes:
 *   PROCEED             — first time; take the lock and run the handler.
 *   REPLAY              — same key, same body; return the stored response.
 *   CONFLICT            — same key, different body. Refusing is correct: the
 *                         client reused a key for a different operation, and
 *                         guessing which one it meant is worse than a 409.
 *   IN_FLIGHT           — the original request is still running. The client
 *                         retried too fast; tell it to wait rather than
 *                         double-booking.
 *   RETRY_AFTER_FAILURE — the first attempt failed and left nothing behind, so
 *                         the retry is allowed to proceed.
 */
export function decideIdempotency(
  existing: IdempotencyRecord | null,
  requestHash: string,
  now: Date,
  options: IdempotencyOptions = {},
): IdempotencyDecision {
  if (!existing) return { kind: 'PROCEED' };
  if (existing.expiresAt <= now) return { kind: 'PROCEED' };

  if (existing.requestHash !== requestHash) {
    return {
      kind: 'CONFLICT',
      message:
        'This Idempotency-Key was already used with a different request body. ' +
        'Use a new key for a new operation.',
    };
  }

  if (existing.status === 'COMPLETED') {
    return {
      kind: 'REPLAY',
      status: existing.responseStatus ?? 200,
      body: existing.responseSnapshot,
    };
  }

  if (existing.status === 'FAILED') return { kind: 'RETRY_AFTER_FAILURE' };

  const staleAfter = options.staleLockMs ?? 60_000;
  if (now.getTime() - existing.lockedAt.getTime() > staleAfter) {
    // The original worker died mid-request. Holding the lock forever would
    // strand the client permanently, so a stale lock is reclaimable.
    return { kind: 'PROCEED' };
  }

  return {
    kind: 'IN_FLIGHT',
    message: 'A request with this Idempotency-Key is still being processed',
  };
}

/** Endpoints where the header is mandatory rather than optional. */
export const IDEMPOTENCY_REQUIRED: readonly string[] = [
  'POST /v1/seller/orders',
  'POST /v1/seller/orders/bulk',
  'POST /v1/admin/orders',
  'POST /v1/partner/shipments',
  'POST /v1/admin/settlements/run',
  'POST /v1/seller/wallet/topup',
];

export function requiresIdempotencyKey(method: string, path: string): boolean {
  return IDEMPOTENCY_REQUIRED.includes(`${method.toUpperCase()} ${path}`);
}

/** Rejects a key that is too short to be collision-resistant. */
export function isValidKey(key: string): boolean {
  return typeof key === 'string' && key.length >= 16 && key.length <= 255 && /^[\w.:-]+$/.test(key);
}
