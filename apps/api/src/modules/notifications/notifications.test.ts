import { describe, expect, it } from 'vitest';
import {
  ALWAYS_DELIVER, TemplateError, decideDispatch, extractPlaceholders,
  render, smsSegments, validateTemplate,
  type DispatchRule, type TemplateRow,
} from './template.js';
import {
  computeSignature, signOutbound, verifySignature, type SignatureConfig,
} from '../webhooks/signature.js';
import { createHmac } from 'node:crypto';

const NOW = new Date('2026-08-27T10:00:00Z');

const smsTemplate: TemplateRow = {
  event: 'shipment.out_for_delivery',
  channel: 'SMS',
  locale: 'en',
  body: 'Your parcel {{trackingNumber}} is out for delivery today. Keep {{codAmount}} ready. Track: {{trackUrl}}',
  variables: ['trackingNumber', 'codAmount', 'trackUrl'],
};

describe('template validation at save time', () => {
  it('accepts a template whose placeholders all resolve', () => {
    expect(validateTemplate(smsTemplate).ok).toBe(true);
  });

  it('rejects a placeholder the event does not provide', () => {
    const result = validateTemplate({ ...smsTemplate, body: 'Parcel {{trackingNo}} shipped', variables: ['trackingNumber'] });
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toContain('{{trackingNo}}');
  });

  it('flags a declared variable that is never used', () => {
    const result = validateTemplate({ ...smsTemplate, variables: [...smsTemplate.variables, 'unused'] });
    expect(result.problems.join()).toContain('Declares "unused"');
  });

  it('catches unbalanced braces that would render as literal text', () => {
    const result = validateTemplate({ ...smsTemplate, body: 'Parcel {{trackingNumber} shipped', variables: [] });
    expect(result.problems.join()).toContain('Unbalanced');
  });

  it('rejects an email template with no subject', () => {
    const result = validateTemplate({ channel: 'EMAIL', body: 'Hello', subject: null, variables: [] });
    expect(result.problems.join()).toContain('subject');
  });

  it('warns when a push body will be truncated by the device', () => {
    const result = validateTemplate({ channel: 'PUSH', body: 'x'.repeat(200), variables: [] });
    expect(result.problems.join()).toContain('truncated');
  });

  it('extracts placeholders regardless of internal spacing', () => {
    expect(extractPlaceholders('{{a}} {{ b }} {{a}}')).toEqual(['a', 'b']);
  });
});

describe('rendering', () => {
  it('substitutes every value', () => {
    const result = render(smsTemplate, {
      trackingNumber: 'AVC-2026-000458',
      codAmount: 'Rs. 12,475.00',
      trackUrl: 'avc.lk/t/AVC-2026-000458',
    });
    expect(result.body).toBe(
      'Your parcel AVC-2026-000458 is out for delivery today. Keep Rs. 12,475.00 ready. Track: avc.lk/t/AVC-2026-000458',
    );
  });

  it('renders with a gap rather than dropping the whole message, and reports what was missing', () => {
    const r = render(smsTemplate, { trackingNumber: 'AVC-2026-000458' });
    expect(r.missing.length).toBeGreaterThan(0);
    expect(r.body).toContain('AVC-2026-000458');
  });

  it('names exactly which variables were missing', () => {
    const r = render(smsTemplate, { trackingNumber: 'X' });
    expect(r.missing).toContain('codAmount');
    expect(r.missing).toContain('trackUrl');
  });

  it('treats an empty string as missing', () => {
    const r = render(smsTemplate, { trackingNumber: 'X', codAmount: '', trackUrl: 'y' });
    expect(r.missing).toContain('codAmount');
  });

  it('accepts numeric values', () => {
    const result = render(
      { ...smsTemplate, body: 'Attempt {{n}}', variables: ['n'] },
      { n: 2 },
    );
    expect(result.body).toBe('Attempt 2');
  });
});

describe('SMS segment costing', () => {
  it('counts one segment for a short English message', () => {
    expect(smsSegments('Your parcel is out for delivery')).toBe(1);
  });

  it('counts a second segment past 160 GSM-7 characters', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
  });

  it('drops to 70 characters per segment for Sinhala — twice the cost', () => {
    const sinhala = 'ඔබගේ පාර්සලය අද බෙදාහැරීමට යවා ඇත';
    expect(smsSegments(sinhala)).toBe(1);
    expect(smsSegments(sinhala.repeat(4))).toBeGreaterThan(1);
    expect(smsSegments('ක'.repeat(71))).toBe(2);
  });

  it('handles Tamil the same way', () => {
    expect(smsSegments('உ'.repeat(71))).toBe(2);
  });

  it('reports segments on a rendered message so cost is trackable per send', () => {
    const result = render(smsTemplate, {
      trackingNumber: 'AVC-2026-000458', codAmount: 'Rs. 12,475.00', trackUrl: 'avc.lk/t/x',
    });
    expect(result.segments).toBe(1);
  });
});

describe('dispatch rules', () => {
  const rule: DispatchRule = {
    event: 'shipment.in_transit', audience: 'CUSTOMER', channel: 'PUSH',
    isEnabled: true, throttleSeconds: 300, respectQuietHours: true,
  };
  const base = { optedOut: false, lastSentAt: null, now: NOW, localHour: 14, quietHours: { from: 21, to: 7 } };

  it('sends during waking hours', () => {
    expect(decideDispatch(rule, base).kind).toBe('SEND');
  });

  it('suppresses a disabled channel', () => {
    expect(decideDispatch({ ...rule, isEnabled: false }, base).kind).toBe('SUPPRESS');
  });

  it('suppresses for an opted-out recipient', () => {
    const d = decideDispatch(rule, { ...base, optedOut: true });
    expect(d.kind).toBe('SUPPRESS');
  });

  it('collapses a carrier re-push storm into one message', () => {
    const d = decideDispatch(rule, { ...base, lastSentAt: new Date(NOW.getTime() - 60_000) });
    expect(d.kind).toBe('SUPPRESS');
    if (d.kind === 'SUPPRESS') expect(d.reason).toMatch(/Throttled/);
  });

  it('sends again once the throttle window has passed', () => {
    expect(decideDispatch(rule, { ...base, lastSentAt: new Date(NOW.getTime() - 400_000) }).kind).toBe('SEND');
  });

  it('defers a routine notification inside quiet hours', () => {
    const d = decideDispatch(rule, { ...base, localHour: 23 });
    expect(d.kind).toBe('DEFER');
    if (d.kind === 'DEFER') expect(d.untilHour).toBe(7);
  });

  it('handles a quiet window that wraps past midnight', () => {
    expect(decideDispatch(rule, { ...base, localHour: 3 }).kind).toBe('DEFER');
    expect(decideDispatch(rule, { ...base, localHour: 8 }).kind).toBe('SEND');
  });

  it('delivers out-for-delivery even at 3am and even if opted out', () => {
    const critical = { ...rule, event: 'shipment.out_for_delivery' };
    expect(decideDispatch(critical, { ...base, localHour: 3 }).kind).toBe('SEND');
    expect(decideDispatch(critical, { ...base, optedOut: true }).kind).toBe('SEND');
  });

  it('protects the transactional messages a user must not be able to mute', () => {
    for (const event of ['seller.approved', 'settlement.paid', 'security.new_device_login']) {
      expect(ALWAYS_DELIVER).toContain(event);
    }
  });

  it('still respects an explicitly disabled channel even for a critical event', () => {
    const d = decideDispatch(
      { ...rule, event: 'shipment.out_for_delivery', isEnabled: false },
      { ...base, localHour: 3 },
    );
    expect(d.kind).toBe('SUPPRESS');
  });
});

// ─── webhook signatures ────────────────────────────────────────────────────

const BODY = '{"awb":"DHL123456789","status":"DEL","at":"2026-08-27T09:55:00Z"}';
const SECRET = 'whsec_test_9f2b';

describe('inbound webhook verification', () => {
  const config: SignatureConfig = {
    scheme: 'HMAC_SHA256_HEX', header: 'X-Signature', secret: SECRET,
  };

  it('accepts a correctly signed payload', () => {
    const signature = createHmac('sha256', SECRET).update(BODY).digest('hex');
    expect(verifySignature(config, { 'X-Signature': signature }, BODY, NOW).ok).toBe(true);
  });

  it('rejects a tampered body — the whole point', () => {
    const signature = createHmac('sha256', SECRET).update(BODY).digest('hex');
    const tampered = BODY.replace('DEL', 'RTO');
    const result = verifySignature(config, { 'X-Signature': signature }, tampered, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MISMATCH');
  });

  it('rejects a payload signed with the wrong secret', () => {
    const signature = createHmac('sha256', 'wrong').update(BODY).digest('hex');
    expect(verifySignature(config, { 'X-Signature': signature }, BODY, NOW).ok).toBe(false);
  });

  it('rejects a missing signature header', () => {
    const result = verifySignature(config, {}, BODY, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MISSING');
  });

  it('is insensitive to header casing, which carriers vary freely', () => {
    const signature = createHmac('sha256', SECRET).update(BODY).digest('hex');
    expect(verifySignature(config, { 'x-signature': signature }, BODY, NOW).ok).toBe(true);
    expect(verifySignature(config, { 'X-SIGNATURE': signature }, BODY, NOW).ok).toBe(true);
  });

  it('accepts a scheme-prefixed signature such as sha256=…', () => {
    const signature = createHmac('sha256', SECRET).update(BODY).digest('hex');
    expect(verifySignature(config, { 'X-Signature': `sha256=${signature}` }, BODY, NOW).ok).toBe(true);
  });

  it('supports base64 and sha1 carriers', () => {
    const b64: SignatureConfig = { ...config, scheme: 'HMAC_SHA256_BASE64' };
    expect(verifySignature(b64, { 'X-Signature': computeSignature(b64, BODY) }, BODY, NOW).ok).toBe(true);

    const sha1: SignatureConfig = { ...config, scheme: 'HMAC_SHA1_HEX' };
    expect(verifySignature(sha1, { 'X-Signature': computeSignature(sha1, BODY) }, BODY, NOW).ok).toBe(true);
  });

  it('refuses when no secret is configured rather than accepting everything', () => {
    const result = verifySignature({ ...config, secret: '' }, { 'X-Signature': 'x' }, BODY, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('UNCONFIGURED');
  });

  it('allows an explicitly unsigned carrier, which is a deliberate configuration', () => {
    expect(verifySignature({ ...config, scheme: 'NONE' }, {}, BODY, NOW).ok).toBe(true);
  });
});

describe('replay protection', () => {
  const config: SignatureConfig = {
    scheme: 'HMAC_SHA256_HEX', header: 'X-Signature', secret: SECRET,
    timestampHeader: 'X-Timestamp', toleranceSeconds: 300,
    payloadTemplate: '{timestamp}.{body}',
  };

  const sign = (ts: number) => createHmac('sha256', SECRET).update(`${ts}.${BODY}`).digest('hex');

  it('accepts a fresh timestamped payload', () => {
    const ts = Math.floor(NOW.getTime() / 1000);
    const result = verifySignature(config, { 'X-Signature': sign(ts), 'X-Timestamp': String(ts) }, BODY, NOW);
    expect(result.ok).toBe(true);
  });

  it('rejects a replayed payload from an hour ago', () => {
    const ts = Math.floor(NOW.getTime() / 1000) - 3600;
    const result = verifySignature(config, { 'X-Signature': sign(ts), 'X-Timestamp': String(ts) }, BODY, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('STALE');
  });

  it('rejects a payload whose timestamp was swapped to defeat the window', () => {
    const oldTs = Math.floor(NOW.getTime() / 1000) - 3600;
    const freshTs = Math.floor(NOW.getTime() / 1000);
    // Signature covers the timestamp, so substituting a fresh one breaks it.
    const result = verifySignature(
      config, { 'X-Signature': sign(oldTs), 'X-Timestamp': String(freshTs) }, BODY, NOW,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MISMATCH');
  });

  it('rejects a missing timestamp header when one is required', () => {
    const ts = Math.floor(NOW.getTime() / 1000);
    const result = verifySignature(config, { 'X-Signature': sign(ts) }, BODY, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MISSING');
  });
});

describe('outbound signature for seller callbacks', () => {
  it('emits a versioned, timestamped signature', () => {
    const sig = signOutbound(SECRET, BODY, 1_756_288_800);
    expect(sig).toMatch(/^t=1756288800,v1=[0-9a-f]{64}$/);
  });

  it('changes when the body changes', () => {
    expect(signOutbound(SECRET, BODY, 1)).not.toBe(signOutbound(SECRET, `${BODY} `, 1));
  });
});
