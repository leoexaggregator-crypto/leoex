import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CarrierError, type CreateShipmentRequest } from '../adapter.contract.js';
import { verifySignature } from '../../webhooks/signature.js';
import { MagnumXpressAdapter, packageTypeOf } from './magnum-xpress.adapter.js';
import { adapterFeatures, adapterForSlug } from './registry.js';
import type { LazopCallLog } from './lazop.adapter.js';

const ctx = { courierId: 3, environment: 'PRODUCTION' as const, traceId: 't-1' };
const creds = { appKey: 'mxp_live_abc123', appSecret: 'whsec', integrationCode: null, accessToken: null };

const shipment: CreateShipmentRequest = {
  trackingNumber: 'LEO-2026-000231', serviceCode: 'MXP-INTL',
  weightGrams: 2500, pieces: 1, codAmountMinor: 0n, declaredValueMinor: 1_500_000n, currency: 'LKR',
  sender: { name: 'Nimal Silva', phone: '+94 77 123 4567', line1: 'No 12, Beach Road', city: 'Matara', countryIso2: 'LK' },
  recipient: { name: 'John Smith', phone: '+61400000000', line1: '12 Smith Street', city: 'Truganina VIC', postalCode: '3029', countryIso2: 'AU' },
  description: 'Tea and spices', handlingNotes: 'Fragile - glass jars',
  branch: { code: 'LEOEX-B9', name: 'Matara Branch', phone: '0412222333' },
  merchant: { code: 'LEOEX-S5521', businessName: 'Silva Traders', contactName: 'Nimal Silva', phone: '0771234567' },
};

interface Call { url: string; method: string; headers: Record<string, string>; body?: string }

/** A Magnum double: answers by "METHOD path", records what was sent. */
function magnum(script: Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const logs: LazopCallLog[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const path = new URL(url).pathname.replace(/^\/api\/v1/, '');
    const hit = script[`${init.method} ${path}`] ?? { status: 404, body: { ok: false, error: { code: 'ORDER_NOT_FOUND', message: 'No order' }, request_id: 'r-404' } };
    return {
      status: hit.status ?? 200,
      text: async () => JSON.stringify(hit.body),
      headers: { get: (n: string) => hit.headers?.[n.toLowerCase()] ?? null },
    };
  };
  const adapter = new MagnumXpressAdapter('magnum-xpress', [], creds, { fetch, log: (l) => { logs.push(l); } });
  return { adapter, calls, logs };
}

const CREATED = {
  ok: true, request_id: 'r-1',
  data: {
    order_ref: 'LEO-2026-000231', invoice_number: 'MXP202610025398', tracking_number: null,
    status: 'order_received', status_label: 'Order received', courier: 'Magnum Xpress (UPS)',
    price: { amount: 19150, currency: 'LKR' },
    tracking_url: 'https://magnumxpress.com/tracking.php?track_id=MXP202610025398', created_at: '2026-10-02T09:05:17Z',
  },
};

describe('MagnumXpressAdapter — booking', () => {
  it('posts the order as JSON with the bearer key and files their invoice number as the waybill', async () => {
    const { adapter, calls } = magnum({ 'POST /orders': { status: 201, body: CREATED } });
    const result = await adapter.createShipment(shipment, 'k', ctx);

    expect(result).toMatchObject({ awb: 'MXP202610025398', state: 'BOOKED' });
    const call = calls[0]!;
    expect(call.url).toBe('https://pos.magnumxpress.com/api/v1/orders');
    expect(call.headers.Authorization).toBe('Bearer mxp_live_abc123');
    expect(call.headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({
      order_ref: 'LEO-2026-000231',
      branch: { code: 'LEOEX-B9', name: 'Matara Branch', city: 'Matara', phone: '0412222333' },
      merchant: { code: 'LEOEX-S5521', business_name: 'Silva Traders', contact_name: 'Nimal Silva', phone: '0771234567' },
      sender: { name: 'Nimal Silva', phone: '0771234567' },
      receiver: { name: 'John Smith', phone: '+61400000000', country_code: 'AU', address: '12 Smith Street, Truganina VIC, 3029' },
      parcel: { package_type: 'Cargo', weight_kg: 2.5, description: 'Tea and spices' },
      pickup: { contact_name: 'Nimal Silva', phone: '0771234567', city: 'Matara' },
      notes: 'Fragile - glass jars',
    });
  });

  it('treats an idempotent repeat (200) exactly like the first booking', async () => {
    const { adapter } = magnum({ 'POST /orders': { status: 200, body: { ...CREATED, data: { ...CREATED.data, idempotent: true } } } });
    expect((await adapter.createShipment(shipment, 'k', ctx)).awb).toBe('MXP202610025398');
  });

  it('refuses cash on delivery and a Sri Lankan address before calling them', async () => {
    const { adapter, calls } = magnum({});
    await expect(adapter.createShipment({ ...shipment, codAmountMinor: 100n }, 'k', ctx)).rejects.toMatchObject({ code: 'VALIDATION', retryable: false });
    await expect(adapter.createShipment({ ...shipment, recipient: { ...shipment.recipient, countryIso2: 'LK' } }, 'k', ctx)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(calls).toHaveLength(0);
  });

  it('turns a 422 into a non-retryable validation error naming the field and their request id', async () => {
    const { adapter, logs } = magnum({ 'POST /orders': { status: 422, body: { ok: false, error: { code: 'VALIDATION_FAILED', message: 'Some fields need fixing.', fields: { 'receiver.phone': 'This field is required.' } }, request_id: 'req-77' } } });
    const err = await adapter.createShipment(shipment, 'k', ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err).toMatchObject({ code: 'VALIDATION', retryable: false, httpStatus: 422 });
    expect((err as Error).message).toContain('receiver.phone: This field is required.');
    expect((err as Error).message).toContain('req-77');
    expect(logs[0]).toMatchObject({ operation: 'CREATE_SHIPMENT', success: false, httpStatus: 422 });
  });

  it('classifies a missing price, a dead key and their rate limit', async () => {
    const price = magnum({ 'POST /orders': { status: 422, body: { ok: false, error: { code: 'PRICE_UNAVAILABLE', message: 'No rate' } } } });
    await expect(price.adapter.createShipment(shipment, 'k', ctx)).rejects.toMatchObject({ code: 'VALIDATION', retryable: false });
    const auth = magnum({ 'POST /orders': { status: 401, body: { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bad key' } } } });
    await expect(auth.adapter.createShipment(shipment, 'k', ctx)).rejects.toMatchObject({ code: 'AUTH_FAILED', retryable: false });
    const slow = magnum({ 'POST /orders': { status: 429, headers: { 'retry-after': '20' }, body: { ok: false, error: { code: 'RATE_LIMITED', message: 'Slow down' } } } });
    const err = await slow.adapter.createShipment(shipment, 'k', ctx).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect((err as Error).message).toContain('retry after 20s');
  });

  it('never writes the key into the api log', async () => {
    const { adapter, logs } = magnum({ 'POST /orders': { status: 201, body: CREATED } });
    await adapter.createShipment(shipment, 'k', ctx);
    expect(JSON.stringify(logs)).not.toContain('mxp_live_abc123');
  });
});

describe('MagnumXpressAdapter — tracking', () => {
  const ORDER = {
    ok: true,
    data: {
      order_ref: 'LEO-2026-000231', invoice_number: 'MXP202610025398', tracking_number: '1ZH32V060468388240',
      status: 'in_transit_flight', status_label: 'In transit flight',
      timeline: [
        { at: '2026-10-02T09:07:00Z', location: 'Colombo, Sri Lanka', description: 'Handed to UPS at CMB hub' },
        { at: '2026-10-03T01:00:00Z', location: 'Dubai, UAE', description: 'Departed transit hub' },
      ],
    },
  };

  it('looks the order up by our tracking number and reports its status at the latest scan', async () => {
    const { adapter, calls } = magnum({ 'GET /orders/LEO-2026-000231': { body: ORDER } });
    const events = await adapter.fetchTracking('MXP202610025398', ctx, 'LEO-2026-000231');
    expect(calls[0]!.url).toBe('https://pos.magnumxpress.com/api/v1/orders/LEO-2026-000231');
    expect(events).toEqual([expect.objectContaining({
      awb: 'MXP202610025398', rawCode: 'in_transit_flight', rawText: 'Departed transit hub',
      locationText: 'Dubai, UAE', occurredAt: new Date('2026-10-03T01:00:00Z'),
    })]);
  });

  it('gives the same event for the same answer, so a re-poll adds no duplicate', async () => {
    const { adapter } = magnum({ 'GET /orders/LEO-2026-000231': { body: ORDER } });
    const a = await adapter.fetchTracking('MXP202610025398', ctx, 'LEO-2026-000231');
    const b = await adapter.fetchTracking('MXP202610025398', ctx, 'LEO-2026-000231');
    expect(a[0]!.occurredAt.getTime()).toBe(b[0]!.occurredAt.getTime());
  });

  it('reads the documented webhook into a status event keyed on the invoice number', () => {
    const { adapter } = magnum({});
    const events = adapter.parseWebhook({}, {
      event: 'order.status_changed', sent_at: '2026-10-02T09:07:07Z',
      data: {
        order_ref: 'LEO-2026-000231', invoice_number: 'MXP202610025398', tracking_number: '1ZH32V060468388240',
        status: 'handed_to_courier', status_label: 'Handed to courier', previous_status: 'order_received',
        occurred_at: '2026-10-02T09:07:00Z',
      },
    });
    expect(events).toEqual([expect.objectContaining({ awb: 'MXP202610025398', rawCode: 'handed_to_courier', rawText: 'Handed to courier', occurredAt: new Date('2026-10-02T09:07:00Z') })]);
  });

  it('takes a scan push\'s wording and place from data.update', () => {
    const { adapter } = magnum({});
    const [ev] = adapter.parseWebhook({}, {
      event: 'order.tracking_update',
      data: { invoice_number: 'MXP1', status: 'in_transit_flight', update: { at: '2026-10-04T02:00:00Z', location: 'Sydney, AU', description: 'Arrived at destination' } },
    });
    expect(ev).toMatchObject({ awb: 'MXP1', rawCode: 'in_transit_flight', rawText: 'Arrived at destination', locationText: 'Sydney, AU', occurredAt: new Date('2026-10-04T02:00:00Z') });
  });

  it('ignores a push with no status or no invoice number', () => {
    const { adapter } = magnum({});
    expect(adapter.parseWebhook({}, { event: 'x', data: { invoice_number: 'MXP1' } })).toEqual([]);
    expect(adapter.parseWebhook({}, { event: 'x', data: { status: 'delivered' } })).toEqual([]);
  });

  it('verifies their signature header over the raw body, with the sha256= prefix', () => {
    const raw = JSON.stringify({ event: 'order.created', data: { invoice_number: 'MXP1', status: 'order_received' } });
    const header = `sha256=${createHmac('sha256', 'whsec').update(raw).digest('hex')}`;
    const config = { scheme: 'HMAC_SHA256_HEX' as const, header: 'X-Magnum-Signature', secret: 'whsec', appKey: 'mxp_live_abc123', payloadTemplate: null };
    expect(verifySignature(config, { 'x-magnum-signature': header }, raw, new Date())).toEqual({ ok: true });
    expect(verifySignature(config, { 'x-magnum-signature': header }, `${raw} `, new Date())).toMatchObject({ ok: false, code: 'MISMATCH' });
  });
});

describe('MagnumXpressAdapter — prices and set-up', () => {
  it('quotes in minor units and reports the billed bracket', async () => {
    const { adapter, calls } = magnum({ 'GET /quote': { body: { ok: true, data: { price: { amount: 19150, currency: 'LKR', billed_weight_kg: 3, extrapolated: false } } } } });
    const q = await adapter.quote('AU', 2500, 'Cargo', ctx);
    expect(q).toEqual({ costMinor: 1_915_000n, currency: 'LKR', billedWeightKg: 3, extrapolated: false });
    expect(new URL(calls[0]!.url).searchParams.toString()).toBe('country_code=AU&weight_kg=2.5&package_type=Cargo');
  });

  it('lists their destinations and drops malformed rows', async () => {
    const { adapter } = magnum({ 'GET /countries': { body: { ok: true, data: { origin: 'LK', countries: [
      { country_id: 3, country_code: 'au', country_name: 'Australia', package_types: ['Cargo', 'Document'], min_weight_kg: 0.5, max_weight_kg: 50 },
      { country_id: 9, country_code: '', country_name: 'Nowhere' },
    ] } } } });
    expect(await adapter.countries(ctx)).toEqual([{ countryId: 3, iso2: 'AU', name: 'Australia', packageTypes: ['Cargo', 'Document'], minWeightKg: 0.5, maxWeightKg: 50 }]);
  });

  it('probes with /ping and names the account', async () => {
    const ok = magnum({ 'GET /ping': { body: { ok: true, data: { partner: 'LEOEX Delivery', partner_code: 'LEOEX', server_time: '2026-10-02T09:02:49Z' } } } });
    expect(await ok.adapter.probe(ctx)).toEqual({ ok: true, detail: 'Key accepted — connected as LEOEX Delivery (LEOEX)' });
    const bad = magnum({ 'GET /ping': { status: 403, body: { ok: false, error: { code: 'PARTNER_DISABLED', message: 'Account off' } } } });
    expect(await bad.adapter.probe(ctx)).toMatchObject({ ok: false });
  });

  it('says plainly what v1 does not do', async () => {
    const { adapter } = magnum({});
    await expect(adapter.cancelShipment()).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    await expect(adapter.exchangeAuthCode()).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    expect(adapter.capabilities()).toMatchObject({ createShipment: true, tracking: true, cancel: false, cod: false });
  });

  it('is what the registry hands out for its slug, with only the panels that apply', () => {
    const adapter = adapterForSlug('magnum-xpress', [], creds, { fetch: async () => ({ status: 200, text: async () => '' }), log: () => undefined });
    expect(adapter).toBeInstanceOf(MagnumXpressAdapter);
    expect(adapterFeatures('magnum-xpress')).toEqual({ sellerAuthorisation: false, collectionPoints: false, priceImport: true });
    expect(adapterFeatures('daraz-express').sellerAuthorisation).toBe(true);
  });

  it('calls papers a document and everything else cargo', () => {
    expect(packageTypeOf('Documents')).toBe('Document');
    expect(packageTypeOf('Legal papers')).toBe('Document');
    expect(packageTypeOf('Tea and spices')).toBe('Cargo');
    expect(packageTypeOf(null)).toBe('Cargo');
  });
});
