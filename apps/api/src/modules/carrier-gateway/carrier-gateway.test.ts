import { describe, expect, it } from 'vitest';
import { ManualCarrierAdapter } from './adapters/manual.adapter.js';
import { isCarrierTestMessage } from './carrier-gateway.service.js';
import {
  applyRequestMap, applyResponseMap, getPath, redactSecrets, setPath,
} from './field-map.js';
import {
  CLOSED_BREAKER, canAttempt, decideRetry, recordFailure, recordSuccess, tick,
  type BreakerSnapshot,
} from './circuit-breaker.js';
import type { AdapterContext, CarrierAdapter, CreateShipmentRequest, RateRequest } from './adapter.contract.js';

const ctx: AdapterContext = { courierId: 1, environment: 'SANDBOX', traceId: 'trace-1' };

const party = {
  name: 'Nimali Perera', phone: '0771234567', line1: '42 Galle Road',
  city: 'Colombo', district: 'Colombo', postalCode: '00300', countryIso2: 'LK',
};

const createReq: CreateShipmentRequest = {
  trackingNumber: 'AVC-2026-000458',
  serviceCode: 'STD',
  weightGrams: 1400,
  pieces: 1,
  codAmountMinor: 1_247_500n,
  declaredValueMinor: 1_200_000n,
  currency: 'LKR',
  sender: { ...party, name: 'ABC Fashion' },
  recipient: party,
};

describe('manual carrier adapter', () => {
  // Typed as the interface, not the class: the point of the manual adapter is
  // that the rest of the platform can only see it through the contract.
  const adapter: CarrierAdapter = new ManualCarrierAdapter('local-express', {
    rateLookup: async (_req: RateRequest) => [
      { serviceCode: 'STD', costMinor: 35_000n, currency: 'LKR', transitMinHours: 24, transitMaxHours: 72 },
    ],
  });

  it('satisfies the same contract as an API carrier', () => {
    for (const method of ['rate', 'createShipment', 'requestPickup', 'cancelShipment',
      'fetchTracking', 'fetchLabel', 'parseWebhook', 'verifyWebhook', 'reportCod', 'createReturn']) {
      expect(typeof (adapter as unknown as Record<string, unknown>)[method]).toBe('function');
    }
  });

  it('quotes from the configured rate card without any network call', async () => {
    const quotes = await adapter.rate({
      originCityId: 1, destCityId: 2, originCountryIso2: 'LK', destCountryIso2: 'LK',
      weightGrams: 1400, codAmountMinor: 0n, declaredValueMinor: 0n, currency: 'LKR',
    }, ctx);
    expect(quotes[0]!.costMinor).toBe(35_000n);
  });

  it('returns PENDING with no AWB, so the seller is never blocked on a human', async () => {
    const result = await adapter.createShipment(createReq, 'idem-1', ctx);
    expect(result.state).toBe('PENDING');
    expect(result.awb).toBeNull();
  });

  it('carries our tracking number into the raw record for the operator', async () => {
    const result = await adapter.createShipment(createReq, 'idem-1', ctx);
    expect(JSON.stringify(result.raw)).toContain('AVC-2026-000458');
  });

  it('declares honestly that it cannot produce labels or receive webhooks', () => {
    const caps = adapter.capabilities();
    expect(caps.label).toBe(false);
    expect(caps.webhooks).toBe(false);
    expect(caps.createShipment).toBe(true);
  });

  it('returns no tracking events rather than throwing — there is nothing to poll', async () => {
    expect(await adapter.fetchTracking('AVC-2026-000458', ctx)).toEqual([]);
  });

  it('never verifies a webhook signature', () => {
    expect(adapter.verifyWebhook({}, '')).toBe(false);
  });
});

describe('path access', () => {
  const doc = { data: { shipments: [{ awb_no: 'DHL123', legs: [{ status: 'SP' }] }] }, ok: true };

  it('reads a nested path with array indexing', () => {
    expect(getPath(doc, 'data.shipments[0].awb_no')).toBe('DHL123');
    expect(getPath(doc, 'data.shipments[0].legs[0].status')).toBe('SP');
  });

  it('returns undefined for a missing optional field instead of throwing', () => {
    expect(getPath(doc, 'data.shipments[0].missing')).toBeUndefined();
    expect(getPath(doc, 'data.shipments[9].awb_no')).toBeUndefined();
    expect(getPath(null, 'a.b')).toBeUndefined();
  });

  it('writes nested paths, creating objects and arrays as needed', () => {
    const target: Record<string, unknown> = {};
    setPath(target, 'shipment.parcels[0].weight', 1400);
    setPath(target, 'shipment.parcels[1].weight', 800);
    expect(target).toEqual({ shipment: { parcels: [{ weight: 1400 }, { weight: 800 }] } });
  });

  it('refuses to write through the prototype chain — request maps are admin-edited JSON', () => {
    for (const path of ['__proto__.polluted', 'a.__proto__.b', 'constructor.prototype.polluted', 'x.prototype']) {
      expect(() => setPath({}, path, true), path).toThrow(/Unsafe path segment/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(() => applyRequestMap({ a: 1 }, { '__proto__.polluted': '$.a' })).toThrow(/Unsafe path segment/);
  });
});

describe('config-driven request mapping', () => {
  it('maps our fields onto a carrier payload shape', () => {
    const mapped = applyRequestMap(
      { trackingNumber: 'AVC-2026-000458', weightGrams: 1400, recipient: { name: 'Nimali', phone: '0771234567' } },
      {
        'consignment.reference': '$.trackingNumber',
        'consignment.weight_g': '$.weightGrams',
        'consignment.consignee.full_name': '$.recipient.name',
        'consignment.consignee.mobile': '$.recipient.phone',
        'consignment.product_code': 'EXPRESS',
        'account': '12345',
      },
    );
    expect(mapped).toEqual({
      consignment: {
        reference: 'AVC-2026-000458',
        weight_g: 1400,
        consignee: { full_name: 'Nimali', mobile: '0771234567' },
        product_code: 'EXPRESS',
      },
      account: '12345',
    });
  });

  it('omits a mapped field the source does not have, rather than sending null', () => {
    const mapped = applyRequestMap({ a: 1 }, { 'x.y': '$.missing', 'x.z': '$.a' });
    expect(mapped).toEqual({ x: { z: 1 } });
  });

  it('treats a non-$ value as a per-carrier literal constant', () => {
    expect(applyRequestMap({}, { mode: 'PREPAID' })).toEqual({ mode: 'PREPAID' });
  });

  it('reads a carrier response back into our shape', () => {
    const mapped = applyResponseMap(
      { result: { waybill: 'DHL123456789', label: { url: 'https://x/l.pdf' } } },
      { awb: 'result.waybill', labelUrl: 'result.label.url', missing: 'result.nope' },
    );
    expect(mapped).toEqual({ awb: 'DHL123456789', labelUrl: 'https://x/l.pdf' });
  });
});

describe('secret redaction at the logging boundary', () => {
  it('redacts credentials anywhere in the payload', () => {
    const redacted = redactSecrets({
      headers: { Authorization: 'Bearer abc123', 'X-Api-Key': 'sk_live_9999' },
      body: { account_id: 'ACC-1', payload: { password: 'hunter2', weight: 1400 } },
    }) as Record<string, Record<string, unknown>>;

    expect(redacted.headers!.Authorization).toBe('***REDACTED***');
    expect(redacted.headers!['X-Api-Key']).toBe('***REDACTED***');
    expect(redacted.body!.account_id).toBe('***REDACTED***');
    expect((redacted.body!.payload as Record<string, unknown>).password).toBe('***REDACTED***');
  });

  it('leaves operational fields intact so logs stay useful', () => {
    const redacted = redactSecrets({ body: { payload: { password: 'x', weight: 1400 } } }) as Record<string, Record<string, Record<string, unknown>>>;
    expect(redacted.body!.payload!.weight).toBe(1400);
  });

  it('handles arrays and deep nesting without stack overflow', () => {
    let deep: Record<string, unknown> = { secret: 'x' };
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };
    expect(() => redactSecrets(deep)).not.toThrow();
    expect(redactSecrets([{ api_key: 'a' }, { weight: 1 }])).toEqual([
      { api_key: '***REDACTED***' }, { weight: 1 },
    ]);
  });
});

describe('circuit breaker', () => {
  const now = new Date('2026-08-27T10:00:00Z');
  const later = (ms: number) => new Date(now.getTime() + ms);

  it('stays closed below the failure threshold', () => {
    let b: BreakerSnapshot = CLOSED_BREAKER;
    for (let i = 0; i < 4; i += 1) b = recordFailure(b, now);
    expect(b.state).toBe('CLOSED');
    expect(canAttempt(b, now)).toBe(true);
  });

  it('opens on the fifth consecutive failure and blocks further calls', () => {
    let b: BreakerSnapshot = CLOSED_BREAKER;
    for (let i = 0; i < 5; i += 1) b = recordFailure(b, now);
    expect(b.state).toBe('OPEN');
    expect(canAttempt(b, now)).toBe(false);
  });

  it('resets the failure count on any success', () => {
    let b: BreakerSnapshot = CLOSED_BREAKER;
    b = recordFailure(b, now);
    b = recordFailure(b, now);
    b = recordSuccess(b);
    expect(b.failures).toBe(0);
  });

  it('half-opens after the cooldown and closes on the first good probe (successes are not persisted between ticks)', () => {
    let b: BreakerSnapshot = CLOSED_BREAKER;
    for (let i = 0; i < 5; i += 1) b = recordFailure(b, now);
    b = tick(b, later(59_000));
    expect(b.state).toBe('OPEN');
    b = tick(b, later(60_000));
    expect(b.state).toBe('HALF_OPEN');
    b = recordSuccess(b);
    expect(b.state).toBe('CLOSED');
  });

  it('re-opens immediately when a probe fails', () => {
    let b: BreakerSnapshot = CLOSED_BREAKER;
    for (let i = 0; i < 5; i += 1) b = recordFailure(b, now);
    b = tick(b, later(60_000));
    expect(b.state).toBe('HALF_OPEN');
    b = recordFailure(b, later(61_000));
    expect(b.state).toBe('OPEN');
  });
});

describe('retry policy', () => {
  const noJitter = () => 1;

  it('never retries a validation failure — the address is wrong, not the network', () => {
    const d = decideRetry('VALIDATION', 1);
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/Deterministic/);
  });

  it('retries an auth failure exactly once, then escalates', () => {
    expect(decideRetry('AUTH_FAILED', 1).retry).toBe(true);
    const second = decideRetry('AUTH_FAILED', 2);
    expect(second.retry).toBe(false);
    expect(second.reason).toMatch(/alert Super Admin/);
  });

  it('backs off exponentially on timeouts', () => {
    expect(decideRetry('TIMEOUT', 1, { random: noJitter }).delayMs).toBe(2_000);
    expect(decideRetry('TIMEOUT', 2, { random: noJitter }).delayMs).toBe(4_000);
    expect(decideRetry('TIMEOUT', 3, { random: noJitter }).delayMs).toBe(8_000);
    expect(decideRetry('TIMEOUT', 4, { random: noJitter }).delayMs).toBe(16_000);
  });

  it('caps the delay so a job cannot sleep for hours', () => {
    expect(decideRetry('TIMEOUT', 20, { maxAttempts: 100, random: noJitter }).delayMs).toBe(300_000);
  });

  it('applies jitter so a recovering carrier is not hit by every job at once', () => {
    expect(decideRetry('TIMEOUT', 3, { random: () => 0 }).delayMs).toBe(0);
    expect(decideRetry('TIMEOUT', 3, { random: () => 0.5 }).delayMs).toBe(4_000);
  });

  it('honours Retry-After when the carrier rate limits us', () => {
    const d = decideRetry('RATE_LIMITED', 2, { retryAfterMs: 30_000 });
    expect(d.delayMs).toBe(30_000);
    expect(d.reason).toMatch(/Retry-After/);
  });

  it('dead-letters once attempts are exhausted', () => {
    const d = decideRetry('TIMEOUT', 5);
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/dead-letter/);
  });
});

describe('a carrier connectivity probe', () => {
  // Exactly what Daraz's console Verify button sent to production.
  const VERIFY = {
    data: { order_status: 'This is a test message', trade_order_id: '123456', status_update_time: 1788806312, trade_order_line_id: '12345' },
    site: 'daraz_pk', seller_id: '9999', timestamp: 1788806312, message_type: 0,
  };

  it('is recognised, so it does not sit in the unmapped inbox as a parser bug', () => {
    expect(isCarrierTestMessage(VERIFY)).toBe(true);
  });

  it('is matched on the carrier’s wording, not on its placeholder ids', () => {
    // A seller id of 9999 could be somebody's; "this is a test message" is never a status.
    expect(isCarrierTestMessage({ ...VERIFY, data: { ...VERIFY.data, order_status: 'DELIVERED' } })).toBe(false);
    expect(isCarrierTestMessage({ status: 'This is a TEST MESSAGE' })).toBe(true);
  });

  it('does not mistake a real event for a probe', () => {
    expect(isCarrierTestMessage({ data: { status: 'DELIVERED', fulfillment_package_id: 'FP1' } })).toBe(false);
    expect(isCarrierTestMessage(null)).toBe(false);
    expect(isCarrierTestMessage('nonsense')).toBe(false);
  });
});
