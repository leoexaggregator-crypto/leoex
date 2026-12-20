import { describe, expect, it } from 'vitest';
import { allowedSmsEndpoint, isLegacyEndpoint, normaliseMsisdn, sendSms, type SmsFetch } from './sms.js';

const capture = (status: number, body: unknown) => {
  const calls: { url: string; init: { method: string; headers: Record<string, string>; body?: string } }[] = [];
  const fetch: SmsFetch = async (url, init) => { calls.push({ url, init }); return { status, text: async () => JSON.stringify(body) }; };
  return { fetch, calls };
};

describe('normaliseMsisdn', () => {
  it('turns every local spelling into 94XXXXXXXXX', () => {
    expect(normaliseMsisdn('0771234567')).toBe('94771234567');
    expect(normaliseMsisdn('+94 77 123 4567')).toBe('94771234567');
    expect(normaliseMsisdn('94771234567')).toBe('94771234567');
    expect(normaliseMsisdn('771234567')).toBe('94771234567');
    expect(normaliseMsisdn('0094771234567')).toBe('94771234567');
  });
  it('rejects garbage rather than sending to a wrong number', () => {
    expect(normaliseMsisdn('')).toBeNull();
    expect(normaliseMsisdn('12345')).toBeNull();
  });
});

describe('sendSms', () => {
  const config = { endpoint: 'https://app.fitsms.lk/api/v4/sms/send', apiToken: 'tok', senderId: 'LeoEx' };

  it('posts JSON with a Bearer token to the fitsms v4 endpoint and reads the ruid back', async () => {
    const { fetch, calls } = capture(200, { status: 'success', data: { ruid: '03bd1b3d590f40819aa83a49c1ca1a41', to: '94771234567', status: 'pending', from: 'LeoEx' } });
    const r = await sendSms(config, '0771234567', 'Hello', fetch);
    expect(r).toMatchObject({ ok: true, providerRef: '03bd1b3d590f40819aa83a49c1ca1a41', httpStatus: 200, error: null });
    expect(calls[0]!.url).toBe(config.endpoint);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ recipient: '94771234567', sender_id: 'LeoEx', type: 'plain', message: 'Hello' });
  });

  it('still speaks the text.lk v3 shape, which returns a uid', async () => {
    const v3 = { ...config, endpoint: 'https://app.text.lk/api/v3/sms/send' };
    const { fetch, calls } = capture(200, { status: 'success', message: 'Your message was successfully delivered', data: { uid: 'abc123' } });
    const r = await sendSms(v3, '0771234567', 'Hello', fetch);
    expect(r).toMatchObject({ ok: true, providerRef: 'abc123' });
    expect(calls[0]!.init.method).toBe('POST');
  });

  it('uses GET with query parameters on the legacy http endpoint', async () => {
    const legacy = { ...config, endpoint: 'https://app.text.lk/api/http/sms/send' };
    expect(isLegacyEndpoint(legacy.endpoint)).toBe(true);
    const { fetch, calls } = capture(200, { status: 'success', data: { id: 9 } });
    const r = await sendSms(legacy, '+94771234567', 'Hi there', fetch);
    expect(r.ok).toBe(true);
    expect(r.providerRef).toBe('9');
    const url = new URL(calls[0]!.url);
    expect(calls[0]!.init.method).toBe('GET');
    expect(url.searchParams.get('recipient')).toBe('94771234567');
    expect(url.searchParams.get('sender_id')).toBe('LeoEx');
    expect(url.searchParams.get('api_token')).toBe('tok');
    expect(url.searchParams.get('message')).toBe('Hi there');
  });

  it('treats a 200 carrying status:"error" as a refusal, not a send', async () => {
    const { fetch } = capture(200, { status: 'error', message: 'Sender ID not approved' });
    const r = await sendSms(config, '0771234567', 'x', fetch);
    expect(r).toMatchObject({ ok: false, error: 'Sender ID not approved', httpStatus: 200 });
  });

  it('reports a gateway error as a failed send, never as a thrown exception', async () => {
    const { fetch } = capture(401, { status: 'error', message: 'Invalid API token' });
    const r = await sendSms(config, '0771234567', 'x', fetch);
    expect(r).toMatchObject({ ok: false, error: 'Invalid API token', httpStatus: 401 });
    const bad = await sendSms({ ...config, apiToken: '' }, '0771234567', 'x', fetch);
    expect(bad.ok).toBe(false);
    const nonum = await sendSms(config, 'nope', 'x', fetch);
    expect(nonum.error).toMatch(/phone/i);
  });
});

describe('allowedSmsEndpoint', () => {
  it('accepts the known gateways over TLS, on either API shape', () => {
    expect(allowedSmsEndpoint('https://app.fitsms.lk/api/v4/sms/send')).toBe(true);
    expect(allowedSmsEndpoint('https://app.text.lk/api/http/sms/send')).toBe(true);
    expect(allowedSmsEndpoint('https://app.text.lk/api/v3/sms/send')).toBe(true);
  });
  it('refuses anywhere the API token could be exfiltrated to', () => {
    expect(allowedSmsEndpoint('http://app.text.lk/api/v3/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('https://evil.example/api/http/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('https://app.text.lk.evil.example/api/v3/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('https://app.text.lk@evil.example/')).toBe(false);
    expect(allowedSmsEndpoint('https://app.text.lk:8443/api/v3/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('http://app.fitsms.lk/api/v4/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('https://app.fitsms.lk.evil.example/api/v4/sms/send')).toBe(false);
    expect(allowedSmsEndpoint('not a url')).toBe(false);
    expect(allowedSmsEndpoint('')).toBe(false);
  });
});
