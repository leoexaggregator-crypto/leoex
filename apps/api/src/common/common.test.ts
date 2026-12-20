import { describe, expect, it } from 'vitest';
import {
  decideIdempotency, hashRequest, isValidKey, requiresIdempotencyKey,
  type IdempotencyRecord,
} from './idempotency.js';
import { MODEL_SCOPE_COLUMNS, scopeToWhere, withScope } from './scope-filter.js';
import { maintenanceAllows } from './maintenance.js';
import type { ScopeFilter } from '../modules/identity/authorization.js';

const NOW = new Date('2026-08-27T10:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

function record(o: Partial<IdempotencyRecord> = {}): IdempotencyRecord {
  return {
    key: 'k'.repeat(20), endpoint: 'POST /v1/seller/orders',
    requestHash: 'hash-a', status: 'COMPLETED',
    responseStatus: 201, responseSnapshot: { tracking_number: 'AVC-2026-000458' },
    lockedAt: NOW, expiresAt: later(86_400_000),
    ...o,
  };
}

describe('request hashing', () => {
  it('is insensitive to key ordering', () => {
    expect(hashRequest({ a: 1, b: 2 })).toBe(hashRequest({ b: 2, a: 1 }));
  });

  it('distinguishes different values', () => {
    expect(hashRequest({ cod: 1000 })).not.toBe(hashRequest({ cod: 1001 }));
  });

  it('distinguishes a missing key from a null one', () => {
    expect(hashRequest({ a: 1 })).not.toBe(hashRequest({ a: 1, b: null }));
  });

  it('ignores undefined, which JSON drops anyway', () => {
    expect(hashRequest({ a: 1, b: undefined })).toBe(hashRequest({ a: 1 }));
  });

  it('handles BigInt money values without throwing', () => {
    expect(() => hashRequest({ codAmountMinor: 1_247_500n })).not.toThrow();
  });

  it('distinguishes nested differences', () => {
    expect(hashRequest({ p: { w: 1400 } })).not.toBe(hashRequest({ p: { w: 1401 } }));
  });
});

describe('idempotency decisions', () => {
  it('proceeds when the key has never been seen', () => {
    expect(decideIdempotency(null, 'hash-a', NOW).kind).toBe('PROCEED');
  });

  it('replays the original response for an identical retry', () => {
    const decision = decideIdempotency(record(), 'hash-a', NOW);
    expect(decision.kind).toBe('REPLAY');
    if (decision.kind === 'REPLAY') {
      expect(decision.status).toBe(201);
      expect(decision.body).toEqual({ tracking_number: 'AVC-2026-000458' });
    }
  });

  it('never books a second shipment on a retried create', () => {
    // The property that matters: same key, same body, twice → one shipment.
    const first = decideIdempotency(null, 'hash-a', NOW);
    expect(first.kind).toBe('PROCEED');
    const second = decideIdempotency(record(), 'hash-a', later(500));
    expect(second.kind).toBe('REPLAY');
  });

  it('refuses a key reused with a different body', () => {
    const decision = decideIdempotency(record(), 'hash-b', NOW);
    expect(decision.kind).toBe('CONFLICT');
    if (decision.kind === 'CONFLICT') expect(decision.message).toMatch(/different request body/);
  });

  it('tells a too-fast retry to wait rather than double-booking', () => {
    const decision = decideIdempotency(
      record({ status: 'IN_PROGRESS', responseSnapshot: null, responseStatus: null }),
      'hash-a', later(1_000),
    );
    expect(decision.kind).toBe('IN_FLIGHT');
  });

  it('reclaims a lock left behind by a worker that died', () => {
    const decision = decideIdempotency(
      record({ status: 'IN_PROGRESS', responseSnapshot: null }),
      'hash-a', later(120_000),
    );
    expect(decision.kind).toBe('PROCEED');
  });

  it('lets a retry through after the first attempt failed', () => {
    expect(decideIdempotency(record({ status: 'FAILED' }), 'hash-a', NOW).kind)
      .toBe('RETRY_AFTER_FAILURE');
  });

  it('proceeds once the record has expired', () => {
    expect(decideIdempotency(record({ expiresAt: NOW }), 'hash-a', later(1)).kind).toBe('PROCEED');
  });

  it('detects a conflict even on an expired-but-present record only when fresh', () => {
    // Expired first: a stale key may be legitimately recycled.
    expect(decideIdempotency(record({ expiresAt: NOW }), 'hash-b', later(1)).kind).toBe('PROCEED');
  });
});

describe('idempotency key requirements', () => {
  it('demands a key on order creation', () => {
    expect(requiresIdempotencyKey('POST', '/v1/seller/orders')).toBe(true);
    expect(requiresIdempotencyKey('POST', '/v1/admin/settlements/run')).toBe(true);
  });

  it('does not demand one on a read', () => {
    expect(requiresIdempotencyKey('GET', '/v1/seller/orders')).toBe(false);
  });

  it('rejects a key too short to be collision-resistant', () => {
    expect(isValidKey('short')).toBe(false);
    expect(isValidKey('a'.repeat(16))).toBe(true);
    expect(isValidKey('a'.repeat(256))).toBe(false);
  });

  it('rejects a key with characters that would break header parsing', () => {
    expect(isValidKey('has spaces here!!')).toBe(false);
    expect(isValidKey('01J9F2K7QX3ZR8TVWY4A6BCDEF')).toBe(true);
  });
});

describe('scope translation to query predicates', () => {
  const columns = MODEL_SCOPE_COLUMNS.order!;

  it('gives an unfiltered query for global scope', () => {
    expect(scopeToWhere({ kind: 'ALL' }, columns)).toEqual({});
  });

  it('returns an impossible predicate for NONE — never an empty object', () => {
    // An empty object here would return the entire table. This is the single
    // most dangerous mistake this module could make.
    const where = scopeToWhere({ kind: 'NONE' }, columns);
    expect(where).not.toEqual({});
    expect(where).toEqual({ id: { in: [] } });
  });

  it('narrows to the seller ids the principal holds', () => {
    expect(scopeToWhere({ kind: 'SELLERS', sellerIds: [14] }, columns))
      .toEqual({ sellerId: { in: [14] } });
  });

  it('narrows to branch ids', () => {
    expect(scopeToWhere({ kind: 'BRANCHES', branchIds: [3, 4] }, columns))
      .toEqual({ branchId: { in: [3, 4] } });
  });

  it('fails closed when the model has no column for the scope dimension', () => {
    const filter: ScopeFilter = { kind: 'COUNTRIES', countryIds: [1] };
    expect(scopeToWhere(filter, columns)).toEqual({ id: { in: [] } });
  });

  it('ANDs the scope with caller filters so a query cannot widen its own reach', () => {
    const combined = withScope(
      { sellerId: 999, status: 'DELIVERED' },
      { kind: 'SELLERS', sellerIds: [14] },
      columns,
    );
    expect(combined).toEqual({
      AND: [{ sellerId: { in: [14] } }, { sellerId: 999, status: 'DELIVERED' }],
    });
  });

  it('leaves caller filters untouched under global scope', () => {
    expect(withScope({ status: 'DELIVERED' }, { kind: 'ALL' }, columns))
      .toEqual({ status: 'DELIVERED' });
  });

  it('still restricts an unfiltered list request', () => {
    expect(withScope({}, { kind: 'SELLERS', sellerIds: [14] }, columns))
      .toEqual({ sellerId: { in: [14] } });
  });
});

describe('maintenanceAllows', () => {
  it('lets platform staff through everywhere', () => {
    expect(maintenanceAllows('/v1/admin/settings/maintenance.enabled', 'ADMIN')).toBe(true);
    expect(maintenanceAllows('/v1/seller/orders', 'ADMIN')).toBe(true);
  });
  it('blocks sellers, customers and anonymous callers on ordinary routes', () => {
    expect(maintenanceAllows('/v1/seller/orders', 'SELLER_USER')).toBe(false);
    expect(maintenanceAllows('/v1/customer/me', 'CUSTOMER')).toBe(false);
    expect(maintenanceAllows('/v1/public/track/LEO-1', null)).toBe(false);
    expect(maintenanceAllows('/v1/customer/auth/register', undefined)).toBe(false);
  });
  it('keeps the routes the maintenance pages need open for everyone', () => {
    expect(maintenanceAllows('/v1/public/maintenance', null)).toBe(true);
    expect(maintenanceAllows('/v1/public/app-config?app=seller&version=2.0.0', null)).toBe(true);
    expect(maintenanceAllows('/v1/auth/login', null)).toBe(true);
    expect(maintenanceAllows('/v1/auth/refresh', 'SELLER_USER')).toBe(true);
    expect(maintenanceAllows('/v1/auth/logout/', 'CUSTOMER')).toBe(true);
    expect(maintenanceAllows('/hooks/courier/koombiyo', null)).toBe(true);
    expect(maintenanceAllows('/health', null)).toBe(true);
  });
  it('does not let a prefix match widen the allow-list', () => {
    expect(maintenanceAllows('/v1/public/maintenance-extra', null)).toBe(false);
    expect(maintenanceAllows('/v1/auth/login/../../seller/orders', 'SELLER_USER')).toBe(false);
  });
});

describe('trace id from the client', () => {
  it('honours a plain id and replaces anything else', async () => {
    const { TRACE_ID } = await import('./trace.middleware.js');
    expect(TRACE_ID.test('abc-123_XYZ')).toBe(true);
    expect(TRACE_ID.test('a'.repeat(64))).toBe(true);
    expect(TRACE_ID.test('a'.repeat(65))).toBe(false);
    expect(TRACE_ID.test('')).toBe(false);
    expect(TRACE_ID.test('x\r\nSet-Cookie: a=b')).toBe(false);
    expect(TRACE_ID.test('<script>')).toBe(false);
  });
});

describe('production secret check', () => {
  const good = { NODE_ENV: 'production', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), VAULT_MASTER_KEY: 'c'.repeat(32), OTP_PEPPER: 'd'.repeat(32) };
  const quiet = { warn: () => undefined } as never;

  it('refuses placeholder or short secrets in production', async () => {
    const { assertProductionSecrets } = await import('../app.module.js');
    expect(() => assertProductionSecrets({ ...good, JWT_ACCESS_SECRET: 'change-me-access-but-long-enough' }, quiet)).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => assertProductionSecrets({ ...good, VAULT_MASTER_KEY: 'short' }, quiet)).toThrow(/VAULT_MASTER_KEY/);
    expect(() => assertProductionSecrets({ ...good, JWT_REFRESH_SECRET: undefined }, quiet)).toThrow(/JWT_REFRESH_SECRET/);
    expect(() => assertProductionSecrets(good, quiet)).not.toThrow();
    // The first import loads the whole app module graph, which takes ~5 s on
    // the server — right at vitest's default limit.
  }, 20_000);
  it('warns rather than throws for a missing OTP pepper, and stays quiet outside production', async () => {
    const { assertProductionSecrets } = await import('../app.module.js');
    const warned: string[] = [];
    assertProductionSecrets({ ...good, OTP_PEPPER: undefined }, { warn: (m: string) => { warned.push(m); } } as never);
    expect(warned[0]).toMatch(/OTP_PEPPER/);
    expect(() => assertProductionSecrets({ NODE_ENV: 'development' }, quiet)).not.toThrow();
  });
});

describe('security SMS at rest', () => {
  it('stores the wording but never the code', async () => {
    const { redactCodes } = await import('../modules/notifications/notifications.service.js');
    expect(redactCodes('LEOEX: Your password reset code is 483920. It expires in 10 minutes.'))
      .toBe('LEOEX: Your password reset code is ••••••. It expires in 10 minutes.');
    expect(redactCodes('Code 1234 and 12345678')).toBe('Code •••••• and ••••••');
    expect(redactCodes('Parcel LX-123 in 10 minutes')).toBe('Parcel LX-123 in 10 minutes');
  });
});

describe('forgot-password hint', () => {
  it('comes from the identifier the caller typed, never from the account', async () => {
    const { hintFor } = await import('../modules/auth/password-reset.controller.js');
    expect(hintFor('0771234567')).toBe('••••4567');
    expect(hintFor('+94 77 123 4567')).toBe('••••4567');
    expect(hintFor('someone@example.com')).toBeNull();
    expect(hintFor('12')).toBeNull();
  });
});
