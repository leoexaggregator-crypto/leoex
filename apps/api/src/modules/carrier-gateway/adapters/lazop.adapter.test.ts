import { describe, expect, it } from 'vitest';
import { CarrierError, type CreateShipmentRequest } from '../adapter.contract.js';
import { LazopAdapter, MAX_RESPONSE_BYTES, lazopSign, readCapped, type LazopCallLog } from './lazop.adapter.js';

const ctx = { courierId: 7, environment: 'SANDBOX' as const, traceId: 't-1' };

const shipment: CreateShipmentRequest = {
  trackingNumber: 'LEO-2026-000042', serviceCode: 'DEX-STD', weightGrams: 1500, pieces: 1,
  codAmountMinor: 450000n, declaredValueMinor: 450000n, currency: 'LKR',
  sender: { name: 'Ceylon Threads', phone: '0771234567', line1: '12 Galle Rd', city: 'Colombo', district: 'Colombo', postalCode: '00300', countryIso2: 'LK' },
  recipient: { name: 'Nimal Perera', phone: '0719876543', line1: '5 Temple Rd', city: 'Kandy', district: 'Kandy', countryIso2: 'LK' },
  description: 'Sarees',
};

function fakeFetch(handler: (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => { status: number; body: unknown }) {
  const calls: { url: string; init: { method: string; body?: string; headers: Record<string, string> } }[] = [];
  const fetch = async (url: string, init: { method: string; body?: string; headers: Record<string, string>; signal: AbortSignal }) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return { status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  return { fetch, calls };
}

const endpoints = [
  { operation: 'CREATE_SHIPMENT', baseUrl: 'https://api.daraz.lk/rest', path: '/logistics/order/create', method: 'POST', timeoutMs: 5000,
    requestMap: { order_no: '$.reference', 'consignee.name': '$.recipient.name', 'consignee.phone': '$.recipient.phone', 'consignee.address': '$.recipient.line1', 'consignee.city': '$.recipient.city', cod_amount: '$.cod_amount', weight: '$.weight_kg', merchant_code: '$.integration_code', channel: 'LEOEX' },
    responseMap: { awb: 'data.waybill_no', label_url: 'data.label' } },
  { operation: 'TRACK', baseUrl: 'https://api.daraz.lk/rest', path: '/logistics/order/trace', method: 'GET', timeoutMs: 5000,
    responseMap: { events: 'data.traces', 'event.code': 'status_code', 'event.text': 'status_desc', 'event.time': 'event_time', 'event.location': 'site' } },
];
const creds = { appKey: 'k', appSecret: 'secret', integrationCode: '0b3fcc3f-3de2-404d-9690-29298e53a741', accessToken: null };

describe('Lazada Open Platform signature', () => {
  it('matches the reference algorithm: HMAC-SHA256 over path + sorted key/value pairs, upper-case hex', () => {
    const sign = lazopSign('secret', '/order/get', { timestamp: '1', app_key: 'k', sign_method: 'sha256', order_id: '9' });
    expect(sign).toBe('6EADA9BC0C3C3CFD659E3FB360B740FD36471632B1280FE0227C5AF300D28F77');
  });

  it("reproduces the documentation's own example (/test/api, foo=1 bar=2 foo_bar=3 foobar=4)", () => {
    // Reference value from Daraz's Python sample, run outside this codebase.
    expect(lazopSign('helloworld', '/test/api', { foo: '1', bar: '2', foo_bar: '3', foobar: '4' }))
      .toBe('BD011266EC150C787B2201495AA2D6F326BB6910DE77E84EA28F5215DCD7FA5E');
  });

  it('signs UTF-8, so Sinhala/Tamil names verify', () => {
    expect(lazopSign('helloworld', '/logistics/epis/packages/consign', { app_key: '505866', timestamp: '1759380000000', sign_method: 'sha256', name: 'නිමල් පෙරේරා' }))
      .toBe('3B65ED726D300FC3706FBFEB89B08115A2D8A774A7A8BBFD57DCD7CD015B0182');
  });

  it('leaves out sign and empty values, as the official SDKs do', () => {
    const base = lazopSign('s', '/a', { x: '1', y: '2' });
    expect(lazopSign('s', '/a', { x: '1', y: '2', z: '', sign: 'OLD' })).toBe(base);
  });

  it('changes with the secret, the path and any parameter', () => {
    const base = lazopSign('secret', '/a', { x: '1' });
    expect(lazopSign('other', '/a', { x: '1' })).not.toBe(base);
    expect(lazopSign('secret', '/b', { x: '1' })).not.toBe(base);
    expect(lazopSign('secret', '/a', { x: '2' })).not.toBe(base);
  });
});

describe('LazopAdapter', () => {
  it('books a shipment: signs the call, maps our shape into DEX fields, reads the waybill back', async () => {
    const logs: LazopCallLog[] = [];
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { code: '0', data: { waybill_no: 'DEX123456789', label: 'https://cdn/label.pdf' } } }));
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch, log: (l) => { logs.push(l); }, now: () => new Date(1_700_000_000_000) });

    const result = await adapter.createShipment(shipment, 'idem', ctx);
    expect(result).toMatchObject({ awb: 'DEX123456789', labelUrl: 'https://cdn/label.pdf', state: 'BOOKED' });

    const call = calls[0]!;
    expect(call.url).toBe('https://api.daraz.lk/rest/logistics/order/create');
    expect(call.init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const params = new URLSearchParams(call.init.body);
    expect(params.get('app_key')).toBe('k');
    expect(params.get('sign_method')).toBe('sha256');
    expect(params.get('timestamp')).toBe('1700000000000');
    expect(params.get('order_no')).toBe('LEO-2026-000042');
    expect(params.get('cod_amount')).toBe('4500.00');
    expect(params.get('weight')).toBe('1.500');
    expect(params.get('merchant_code')).toBe(creds.integrationCode);
    expect(params.get('channel')).toBe('LEOEX');
    expect(JSON.parse(params.get('consignee')!)).toMatchObject({ name: 'Nimal Perera', city: 'Kandy' });

    // The signature covers every business parameter, so a tampered field fails verification.
    const all: Record<string, string> = {};
    for (const [k, v] of params.entries()) if (k !== 'sign') all[k] = v;
    expect(params.get('sign')).toBe(lazopSign('secret', '/logistics/order/create', all));

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ operation: 'CREATE_SHIPMENT', success: true, httpStatus: 200 });
    expect(JSON.stringify(logs[0]!.request)).not.toContain('secret');
  });

  it('turns a DEX error envelope into a typed CarrierError', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { code: 'IllegalAccessToken', message: 'The access token is invalid' } }));
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch, log: () => undefined });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toMatchObject({ name: 'CarrierError', code: 'AUTH_FAILED', retryable: false });

    const busy = fakeFetch(() => ({ status: 503, body: 'upstream unavailable' }));
    const adapter2 = new LazopAdapter('daraz-express', endpoints, creds, { fetch: busy.fetch, log: () => undefined });
    await expect(adapter2.createShipment(shipment, 'idem', ctx)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', retryable: true });
  });

  it('refuses to book when the response has no waybill rather than inventing one', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { code: '0', data: {} } }));
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch, log: () => undefined });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toBeInstanceOf(CarrierError);
  });

  it('polls tracking over GET with the signature in the query string and maps events', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { code: '0', data: { traces: [
      { status_code: 'OFD', status_desc: 'Out for delivery', event_time: '2026-08-29T08:00:00Z', site: 'Kandy hub' },
      { status_code: 'DEL', status_desc: 'Delivered', event_time: 1756460000, site: 'Kandy' },
    ] } } }));
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch, log: () => undefined });
    const events = await adapter.fetchTracking('DEX123456789', ctx);
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.url).toContain('/logistics/order/trace?');
    expect(calls[0]!.url).toContain('sign=');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ awb: 'DEX123456789', rawCode: 'OFD', rawText: 'Out for delivery', locationText: 'Kandy hub' });
    expect(events[0]!.occurredAt.toISOString()).toBe('2026-08-29T08:00:00.000Z');
    expect(events[1]!.occurredAt.getTime()).toBe(1756460000 * 1000);
  });

  it('parses a single-event webhook body using the same map', () => {
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch: async () => { throw new Error('no network'); }, log: () => undefined });
    const events = adapter.parseWebhook({}, { tracking_number: 'DEX1', status_code: 'DEL', status_desc: 'Delivered', event_time: '2026-08-29T10:00:00Z' });
    expect(events).toEqual([expect.objectContaining({ awb: 'DEX1', rawCode: 'DEL', rawText: 'Delivered' })]);
  });

  it('reports a missing endpoint as NOT_SUPPORTED instead of guessing a URL', async () => {
    const adapter = new LazopAdapter('daraz-express', [], creds, { fetch: async () => { throw new Error('no network'); }, log: () => undefined });
    await expect(adapter.cancelShipment('DEX1', ctx)).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    expect(adapter.capabilities().createShipment).toBe(false);
  });

  it('refuses to call without an app key and secret', async () => {
    const adapter = new LazopAdapter('daraz-express', endpoints, { ...creds, appSecret: null }, { fetch: async () => { throw new Error('no network'); }, log: () => undefined });
    await expect(adapter.fetchTracking('DEX1', ctx)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  });

  it('never logs the signed query string — app_key, access_token and sign travel in the URL on GET', async () => {
    const logs: LazopCallLog[] = [];
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { code: '0', data: { traces: [] } } }));
    const adapter = new LazopAdapter('daraz-express', endpoints, { ...creds, accessToken: 'tok-123' }, { fetch, log: (l) => { logs.push(l); } });
    await adapter.fetchTracking('DEX1', ctx);
    expect(calls[0]!.url).toContain('access_token=tok-123');
    expect(calls[0]!.init).toMatchObject({ redirect: 'error' });
    expect(logs[0]!.url).toBe('https://api.daraz.lk/rest/logistics/order/trace');
    const serialised = JSON.stringify(logs[0]);
    expect(serialised).not.toContain('tok-123');
    expect(serialised).not.toContain('sign=');
  });

  it('refuses an endpoint that points inside the network, and logs the refusal', async () => {
    const logs: LazopCallLog[] = [];
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    for (const baseUrl of ['http://api.daraz.lk/rest', 'https://169.254.169.254/latest', 'https://10.0.0.5:8080/rest', 'https://localhost/rest']) {
      const adapter = new LazopAdapter('daraz-express', [{ ...endpoints[1]!, baseUrl }], creds, { fetch, log: (l) => { logs.push(l); } });
      await expect(adapter.fetchTracking('DEX1', ctx), baseUrl).rejects.toMatchObject({ code: 'VALIDATION', retryable: false });
    }
    expect(calls).toHaveLength(0);
    expect(logs.every((l) => !l.success && l.errorCode === 'VALIDATION')).toBe(true);
  });

  it('applies the same scrutiny to a label URL the carrier hands back', async () => {
    const label = { operation: 'LABEL', baseUrl: 'https://api.daraz.lk/rest', path: '/logistics/label', method: 'POST', timeoutMs: 5000 };
    const { fetch, calls } = fakeFetch((url) => (url.includes('/logistics/label')
      ? { status: 200, body: { code: '0', data: { label_url: 'https://192.168.1.10/label.pdf' } } }
      : { status: 200, body: '%PDF-1.4' }));
    const adapter = new LazopAdapter('daraz-express', [label], creds, { fetch, log: () => undefined });
    await expect(adapter.fetchLabel('DEX1', 'PDF', ctx)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(calls).toHaveLength(1);

    const ok = fakeFetch((url) => (url.includes('/logistics/label')
      ? { status: 200, body: { code: '0', data: { label_url: 'https://cdn.daraz.lk/label.pdf' } } }
      : { status: 200, body: '%PDF-1.4' }));
    const adapter2 = new LazopAdapter('daraz-express', [label], creds, { fetch: ok.fetch, log: () => undefined });
    expect((await adapter2.fetchLabel('DEX1', 'PDF', ctx))?.toString('utf8')).toBe('%PDF-1.4');
    expect(ok.calls[1]!.init).toMatchObject({ method: 'GET', redirect: 'error' });
  });

  it('caps the response body so an oversized answer cannot exhaust memory', async () => {
    const huge = 'x'.repeat(MAX_RESPONSE_BYTES + 1);
    const { fetch } = fakeFetch(() => ({ status: 200, body: huge }));
    const adapter = new LazopAdapter('daraz-express', endpoints, creds, { fetch, log: () => undefined });
    await expect(adapter.fetchTracking('DEX1', ctx)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });

    // Streaming path: stop reading as soon as the cap is crossed.
    let reads = 0; let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024);
    const streaming = { status: 200, text: async () => '', body: { getReader: () => ({ read: async () => { reads += 1; return reads > 10 ? { done: true } : { done: false, value: chunk }; }, cancel: async () => { cancelled = true; } }) } };
    await expect(readCapped(streaming)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(reads).toBe(3);
    expect(cancelled).toBe(true);
    const declared = { status: 200, text: async () => '', headers: { get: (n: string) => (n === 'content-length' ? String(MAX_RESPONSE_BYTES * 2) : null) } };
    await expect(readCapped(declared)).rejects.toThrow(/exceeds/);
  });
});

describe('seller authorisation', () => {
  const creds2 = { appKey: '505866', appSecret: 'secret', integrationCode: null, accessToken: 'old-token' };
  const authEndpoints = [{ operation: 'TRACK', baseUrl: 'https://api.daraz.lk/rest', path: '/x', method: 'GET', timeoutMs: 5000 }];

  const TOKEN = {
    code: '0',
    access_token: '50000701114ZrEcSHJ9pQ2f',
    expires_in: 604800,
    refresh_token: '50001700f14Kk1RmA6b',
    refresh_expires_in: 2592000,
    account: 'seller@ceylonthreads.lk',
    country: 'lk',
    account_platform: 'seller_center',
    user_info: { country: 'lk', seller_id: '100211455', user_id: '100211455', short_code: 'LKA1234' },
  };

  it('builds the authorize URL at the host root, not under /rest', () => {
    const url = LazopAdapter.authorizeUrl('https://api.daraz.lk/rest', '505866', 'https://leoex.lk/oauth/daraz', 'courier-2');
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://api.daraz.lk/oauth/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code',
      // A stale browser session is the usual way a token ends up on the wrong seller.
      force_auth: 'true',
      redirect_uri: 'https://leoex.lk/oauth/daraz',
      client_id: '505866',
      state: 'courier-2',
    });
  });

  it('exchanges a code for a token without sending the old access token', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: TOKEN }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    const token = await adapter.exchangeAuthCode('0_105569_abc', ctx);

    expect(calls[0]!.url).toBe('https://api.daraz.lk/rest/auth/token/create');
    const params = new URLSearchParams(calls[0]!.init.body);
    expect(params.get('code')).toBe('0_105569_abc');
    // Signing a token request with a token that is expired — which is why we
    // are here — would fail every renewal.
    expect(params.get('access_token')).toBeNull();
    expect(token.accessToken).toBe('50000701114ZrEcSHJ9pQ2f');
    expect(token.refreshToken).toBe('50001700f14Kk1RmA6b');
  });

  it('records which seller the token belongs to', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: TOKEN }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    const token = await adapter.exchangeAuthCode('c', ctx);
    expect(token).toMatchObject({ account: 'seller@ceylonthreads.lk', sellerId: '100211455', shortCode: 'LKA1234', country: 'lk' });
  });

  it('turns the two expiry windows into instants', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: TOKEN }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {}, now: () => new Date(1_700_000_000_000) });
    const token = await adapter.exchangeAuthCode('c', ctx);
    const hours = (d: Date) => Math.round((d.getTime() - Date.now()) / 3_600_000);
    expect(hours(token.expiresAt)).toBe(168);           // 7 days
    expect(hours(token.refreshExpiresAt!)).toBe(720);   // 30 days
  });

  it('reads the refresh response, which names the seller differently', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {
      code: '0', access_token: 'new-token', expires_in: 604800,
      refresh_token: 'new-refresh', refresh_expires_in: 2592000,
      account: 'seller@ceylonthreads.lk',
      country_user_info: [{ country: 'lk', seller_id: '100211455', short_code: 'LKA1234' }],
    } }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    const token = await adapter.refreshAccessToken('old-refresh', ctx);
    expect(calls[0]!.url).toBe('https://api.daraz.lk/rest/auth/token/refresh');
    expect(new URLSearchParams(calls[0]!.init.body).get('refresh_token')).toBe('old-refresh');
    expect(token).toMatchObject({ accessToken: 'new-token', refreshToken: 'new-refresh', sellerId: '100211455' });
  });

  it('treats a missing expiry as an hour rather than as forever', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { code: '0', access_token: 't' } }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    const token = await adapter.exchangeAuthCode('c', ctx);
    expect(Math.round((token.expiresAt.getTime() - Date.now()) / 60_000)).toBe(60);
    expect(token.refreshToken).toBeNull();
  });

  it('refuses a response with no token in it', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { code: '0' } }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    await expect(adapter.exchangeAuthCode('c', ctx)).rejects.toThrow(/no access token/);
  });

  it('reports an expired or reused code as the auth failure it is', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { type: 'ISV', code: 'IllegalAccessToken', message: 'invalid code' } }));
    const adapter = new LazopAdapter('daraz-express', authEndpoints, creds2, { fetch, log: () => {} });
    await expect(adapter.exchangeAuthCode('used-already', ctx)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  });
});
