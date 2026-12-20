import { describe, expect, it } from 'vitest';
import {
  TrackingNumberError, computeCheckDigit, formatTrackingNumber, looksLikeTrackingNumber,
  normaliseTrackingNumber, parseTrackingNumber, qrPayload,
} from './tracking-number.js';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import {
  contentHash, decideTransition, mapCarrierStatus, matchesPattern,
  type StatusMappingRow,
} from './status-mapper.js';

describe('tracking number formatting', () => {
  it('produces the canonical form from the specification', () => {
    expect(formatTrackingNumber('AVC', 2026, 458n)).toBe('AVC-2026-000458');
  });

  it('pads to six digits by default and does not truncate beyond', () => {
    expect(formatTrackingNumber('AVC', 2026, 1n)).toBe('AVC-2026-000001');
    expect(formatTrackingNumber('AVC', 2026, 12_345_678n)).toBe('AVC-2026-12345678');
  });

  it('honours a configured prefix and pad width', () => {
    expect(formatTrackingNumber('LKX', 2027, 42n, { pad: 8 })).toBe('LKX-2027-00000042');
  });

  it('rejects a prefix that is not 2-6 uppercase letters', () => {
    expect(() => formatTrackingNumber('A', 2026, 1n)).toThrow(TrackingNumberError);
    expect(() => formatTrackingNumber('AVC1', 2026, 1n)).toThrow(/Invalid tracking prefix/);
  });

  it('uppercases a lowercase prefix rather than rejecting it', () => {
    expect(formatTrackingNumber('avc', 2026, 458n)).toBe('AVC-2026-000458');
  });

  it('rejects an implausible year', () => {
    expect(() => formatTrackingNumber('AVC', 1999, 1n)).toThrow(/Invalid tracking year/);
  });
});

describe('check digit', () => {
  it('appends a check digit when enabled', () => {
    const n = formatTrackingNumber('AVC', 2026, 458n, { checkDigit: true });
    expect(n).toMatch(/^AVC-2026-000458-[0-9X]$/);
  });

  it('is deterministic', () => {
    expect(computeCheckDigit(2026, 458n)).toBe(computeCheckDigit(2026, 458n));
  });

  it('catches transposition of adjacent digits — the phone-support error', () => {
    // 458 read aloud as 485
    expect(computeCheckDigit(2026, 458n)).not.toBe(computeCheckDigit(2026, 485n));
  });

  it('catches a single wrong digit', () => {
    let differing = 0;
    for (let i = 0; i < 10; i += 1) {
      if (computeCheckDigit(2026, BigInt(450 + i)) !== computeCheckDigit(2026, 458n)) differing += 1;
    }
    expect(differing).toBeGreaterThanOrEqual(9);
  });

  it('rejects a number whose check digit does not match', () => {
    const good = formatTrackingNumber('AVC', 2026, 458n, { checkDigit: true });
    const bad = `${good.slice(0, -1)}${good.endsWith('9') ? '8' : '9'}`;
    expect(() => parseTrackingNumber(bad)).toThrow(/Check digit/);
  });
});

describe('parsing and lookup normalisation', () => {
  it('parses the canonical form', () => {
    expect(parseTrackingNumber('AVC-2026-000458')).toEqual({
      prefix: 'AVC', year: 2026, sequence: 458n, checkDigit: null,
    });
  });

  it('accepts what a customer actually pastes', () => {
    for (const input of ['avc-2026-000458', ' AVC-2026-000458 ', 'AVC2026000458', 'avc 2026 000458']) {
      expect(parseTrackingNumber(input).sequence).toBe(458n);
    }
  });

  it('normalises to a dash-free uppercase lookup key', () => {
    expect(normaliseTrackingNumber('avc-2026-000458')).toBe('AVC2026000458');
    expect(normaliseTrackingNumber('AVC 2026 000458')).toBe('AVC2026000458');
  });

  it('rejects a carrier AWB, so search routes it elsewhere', () => {
    expect(looksLikeTrackingNumber('DHL123456789')).toBe(false);
    expect(looksLikeTrackingNumber('0771234567')).toBe(false);
    expect(looksLikeTrackingNumber('AVC-2026-000458')).toBe(true);
  });

  it('throws with an actionable message on rubbish input', () => {
    expect(() => parseTrackingNumber('not a number')).toThrow(/expected the form AVC-2026-000458/);
  });
});

describe('QR payload', () => {
  it('encodes the bare tracking number, never a URL', () => {
    const payload = qrPayload('AVC-2026-000458');
    expect(payload).toBe('AVC-2026-000458');
    expect(payload).not.toMatch(/https?:/);
  });
});

// ─── status mapping ────────────────────────────────────────────────────────

const ROWS: StatusMappingRow[] = [
  { id: 1n, courierId: 1, rawCode: 'SP',  rawTextPattern: null, internalStatus: 'PICKED_UP', priority: 100 },
  { id: 2n, courierId: 2, rawCode: 'COL', rawTextPattern: null, internalStatus: 'PICKED_UP', priority: 100 },
  { id: 3n, courierId: 3, rawCode: '3',   rawTextPattern: null, internalStatus: 'PICKED_UP', priority: 100 },
  { id: 4n, courierId: 1, rawCode: 'OD',  rawTextPattern: null, internalStatus: 'OUT_FOR_DELIVERY', priority: 100 },
  { id: 5n, courierId: 2, rawCode: null,  rawTextPattern: '/customer not available/i', internalStatus: 'DELIVERY_ATTEMPTED', priority: 90 },
  { id: 6n, courierId: 3, rawCode: '9',   rawTextPattern: null, internalStatus: 'DELIVERED', priority: 100 },
  { id: 7n, courierId: null, rawCode: null, rawTextPattern: 'delivered', internalStatus: 'DELIVERED', priority: 10 },
];

describe('status mapping — the three carriers from the specification', () => {
  it('collapses three carrier vocabularies into PICKED_UP', () => {
    const a = mapCarrierStatus({ courierId: 1, rawCode: 'SP',  rawText: 'Shipment picked' }, ROWS);
    const b = mapCarrierStatus({ courierId: 2, rawCode: 'COL', rawText: 'Collected' }, ROWS);
    const c = mapCarrierStatus({ courierId: 3, rawCode: '3',   rawText: 'Pickup complete' }, ROWS);
    for (const outcome of [a, b, c]) {
      expect(outcome.kind).toBe('MAPPED');
      if (outcome.kind === 'MAPPED') expect(outcome.status).toBe('PICKED_UP');
    }
  });

  it('does not leak one carrier code into another carrier', () => {
    // "SP" belongs to carrier 1 only. Carrier 2 sending it must not map.
    expect(mapCarrierStatus({ courierId: 2, rawCode: 'SP' }, ROWS).kind).toBe('UNMAPPED');
  });

  it('matches on a regex text pattern when there is no code', () => {
    const out = mapCarrierStatus({ courierId: 2, rawText: 'Customer not available at address' }, ROWS);
    expect(out.kind).toBe('MAPPED');
    if (out.kind === 'MAPPED') {
      expect(out.status).toBe('DELIVERY_ATTEMPTED');
      expect(out.matchedBy).toBe('PATTERN');
    }
  });

  it('prefers an exact code over a text pattern', () => {
    const out = mapCarrierStatus({ courierId: 3, rawCode: '9', rawText: 'delivered' }, ROWS);
    expect(out.kind).toBe('MAPPED');
    if (out.kind === 'MAPPED') expect(out.matchedBy).toBe('CODE');
  });

  it('falls back to the carrier-agnostic default map', () => {
    const out = mapCarrierStatus({ courierId: 99, rawText: 'Parcel delivered to recipient' }, ROWS);
    expect(out.kind).toBe('MAPPED');
    if (out.kind === 'MAPPED') expect(out.matchedBy).toBe('DEFAULT');
  });

  it('returns UNMAPPED rather than throwing when a carrier invents a status', () => {
    const out = mapCarrierStatus({ courierId: 1, rawCode: 'ZZZ_NEW_CODE' }, ROWS);
    expect(out.kind).toBe('UNMAPPED');
    if (out.kind === 'UNMAPPED') expect(out.reason).toContain('ZZZ_NEW_CODE');
  });

  it('is case- and whitespace-insensitive on codes', () => {
    expect(mapCarrierStatus({ courierId: 1, rawCode: ' sp ' }, ROWS).kind).toBe('MAPPED');
  });

  it('degrades a malformed regex to a substring test instead of breaking ingestion', () => {
    expect(matchesPattern('customer not available', '/[unclosed/i')).toBe(false);
    expect(matchesPattern('a [unclosed thing', '[unclosed')).toBe(true);
  });
});

// ─── state machine ─────────────────────────────────────────────────────────

const at = (iso: string) => new Date(iso);

describe('state machine', () => {
  it('advances on a legal forward transition', () => {
    const d = decideTransition(
      { status: 'PICKED_UP', statusRank: 40, lastEventAt: at('2026-08-01T08:00:00Z') },
      { status: 'IN_TRANSIT', occurredAt: at('2026-08-01T10:00:00Z') },
    );
    expect(d.kind).toBe('APPLY');
    if (d.kind === 'APPLY') expect(d.status).toBe('IN_TRANSIT');
  });

  it('never moves a delivered parcel backwards on a late webhook', () => {
    const d = decideTransition(
      { status: 'DELIVERED', statusRank: 100, lastEventAt: at('2026-08-02T09:00:00Z') },
      { status: 'IN_TRANSIT', occurredAt: at('2026-08-01T10:00:00Z') },
    );
    expect(d.kind).toBe('RECORD_ONLY');
  });

  it('records an out-of-order event without advancing the shipment', () => {
    const d = decideTransition(
      { status: 'OUT_FOR_DELIVERY', statusRank: 80, lastEventAt: at('2026-08-02T09:00:00Z') },
      { status: 'AT_HUB', occurredAt: at('2026-08-02T06:00:00Z') },
    );
    expect(d.kind).toBe('RECORD_ONLY');
    if (d.kind === 'RECORD_ONLY') expect(d.reason).toMatch(/Out-of-order/);
  });

  it('treats a duplicate scan as record-only', () => {
    const d = decideTransition(
      { status: 'IN_TRANSIT', statusRank: 60, lastEventAt: at('2026-08-01T10:00:00Z') },
      { status: 'IN_TRANSIT', occurredAt: at('2026-08-01T11:00:00Z') },
    );
    expect(d.kind).toBe('RECORD_ONLY');
  });

  it('flags an illegal transition as an anomaly instead of applying it', () => {
    const d = decideTransition(
      { status: 'CREATED', statusRank: 10, lastEventAt: null },
      { status: 'DELIVERED', occurredAt: at('2026-08-01T10:00:00Z') },
    );
    expect(d.kind).toBe('ANOMALY');
    if (d.kind === 'ANOMALY') expect(d.reason).toMatch(/Illegal transition/);
  });

  it('lets an admin force any transition — the audited override path', () => {
    const d = decideTransition(
      { status: 'CREATED', statusRank: 10, lastEventAt: null },
      { status: 'DELIVERED', occurredAt: at('2026-08-01T10:00:00Z') },
      { force: true },
    );
    expect(d.kind).toBe('APPLY');
  });

  it('walks the full happy path', () => {
    const path = [
      'CREATED', 'CONFIRMED', 'PICKUP_REQUESTED', 'PICKED_UP', 'PROCESSING',
      'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED',
    ] as const;
    let state: { status: ShipmentStatus; statusRank: number; lastEventAt: Date | null } =
      { status: path[0], statusRank: 10, lastEventAt: null };
    for (let i = 1; i < path.length; i += 1) {
      const d = decideTransition(state, { status: path[i]!, occurredAt: at(`2026-08-0${i}T10:00:00Z`) });
      expect(d.kind, `${state.status} → ${path[i]}`).toBe('APPLY');
      if (d.kind === 'APPLY') state = { status: d.status, statusRank: d.rank, lastEventAt: at(`2026-08-0${i}T10:00:00Z`) };
    }
    expect(state.status).toBe('DELIVERED');
  });

  it('walks the failed-delivery return path', () => {
    const path = [
      'OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'RETURN_REQUESTED', 'RETURNING', 'RETURNED',
    ] as const;
    let state: { status: ShipmentStatus; statusRank: number; lastEventAt: Date | null } =
      { status: path[0], statusRank: 80, lastEventAt: null };
    for (let i = 1; i < path.length; i += 1) {
      const d = decideTransition(state, { status: path[i]!, occurredAt: at(`2026-08-0${i + 1}T10:00:00Z`) });
      expect(d.kind, `${state.status} → ${path[i]}`).toBe('APPLY');
      if (d.kind === 'APPLY') state = { status: d.status, statusRank: d.rank, lastEventAt: at(`2026-08-0${i + 1}T10:00:00Z`) };
    }
    expect(state.status).toBe('RETURNED');
  });
});

describe('raw event duplicate detection', () => {
  it('produces a stable hash for the same payload', () => {
    const payload = { awb: 'DHL123', status: 'SP', at: '2026-08-01T10:00:00Z' };
    expect(contentHash(1, payload)).toBe(contentHash(1, payload));
  });

  it('separates the same payload arriving from different carriers', () => {
    const payload = { awb: 'X1', status: 'SP' };
    expect(contentHash(1, payload)).not.toBe(contentHash(2, payload));
  });

  it('changes when any field changes', () => {
    expect(contentHash(1, { a: 1 })).not.toBe(contentHash(1, { a: 2 }));
  });

  it('does not collide on nested payloads whose top-level keys match', () => {
    // The old replacer-array stringify dropped nested keys absent from the
    // top level, so these two hashed identically and the second was ignored.
    const a = { data: { awb: 'X1', status: 'PICKED_UP' } };
    const b = { data: { awb: 'X1', status: 'DELIVERED' } };
    expect(contentHash(1, a)).not.toBe(contentHash(1, b));
    expect(contentHash(1, { data: { events: [{ code: 'A' }] } })).not.toBe(contentHash(1, { data: { events: [{ code: 'B' }] } }));
  });

  it('is key-order independent at every depth for object payloads', () => {
    expect(contentHash(1, { a: { x: 1, y: 2 }, b: 1 })).toBe(contentHash(1, { b: 1, a: { y: 2, x: 1 } }));
  });

  it('hashes a raw body string as-is, so a carrier retry with identical bytes is a duplicate', () => {
    const raw = '{"awb":"X1","status":"SP"}';
    expect(contentHash(1, raw)).toBe(contentHash(1, raw));
    expect(contentHash(1, raw)).not.toBe(contentHash(1, '{"awb":"X1","status":"SP2"}'));
    expect(contentHash(1, raw)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('pattern matching is bounded', () => {
  it('truncates the subject so a catastrophic regex cannot stall ingestion', () => {
    // Untruncated, `^(a+)+$` against 5000 a's and a trailing "!" backtracks
    // exponentially; cut to 500 characters the "!" is gone and it is linear.
    const evil = '/^(a+)+$/';
    const text = `${'a'.repeat(5000)}!`;
    const started = Date.now();
    expect(matchesPattern(text, evil)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('treats an over-long pattern as a plain substring rather than compiling it', () => {
    const long = `/${'(a|aa)+'.repeat(40)}/`;
    expect(long.length).toBeGreaterThan(200);
    expect(matchesPattern('aaaa', long)).toBe(false);
    expect(matchesPattern(`x ${long} y`, long)).toBe(true);
  });

  it('only matches within the first 500 characters', () => {
    expect(matchesPattern(`${'x'.repeat(600)}delivered`, '/delivered/i')).toBe(false);
    expect(matchesPattern(`delivered${'x'.repeat(600)}`, '/delivered/i')).toBe(true);
  });
});

describe('decideTransition — listed moves down the ladder', () => {
  const t0 = new Date('2026-09-20T08:00:00Z');
  const later = new Date('2026-09-21T08:00:00Z');
  const earlier = new Date('2026-09-19T08:00:00Z');
  const at = (status: 'FAILED' | 'DELIVERY_ATTEMPTED' | 'OUT_FOR_DELIVERY' | 'DELIVERED') =>
    ({ status, statusRank: STATUS_META[status].rank, lastEventAt: t0 });

  it('a failed parcel can start its return', () => {
    expect(decideTransition(at('FAILED'), { status: 'RETURNING', occurredAt: later }).kind).toBe('APPLY');
  });
  it('a redelivery after an attempt goes out again', () => {
    expect(decideTransition(at('DELIVERY_ATTEMPTED'), { status: 'OUT_FOR_DELIVERY', occurredAt: later }).kind).toBe('APPLY');
  });
  it('a stale event is still only recorded', () => {
    expect(decideTransition(at('DELIVERY_ATTEMPTED'), { status: 'OUT_FOR_DELIVERY', occurredAt: earlier }).kind).toBe('RECORD_ONLY');
  });
  it('an unlisted backwards move is still only recorded', () => {
    expect(decideTransition(at('OUT_FOR_DELIVERY'), { status: 'PICKED_UP', occurredAt: later }).kind).toBe('RECORD_ONLY');
  });
  it('a delivered parcel never moves', () => {
    expect(decideTransition(at('DELIVERED'), { status: 'OUT_FOR_DELIVERY', occurredAt: later }).kind).toBe('RECORD_ONLY');
  });
});
