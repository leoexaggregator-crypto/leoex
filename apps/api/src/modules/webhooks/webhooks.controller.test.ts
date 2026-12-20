import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentHash } from '../tracking/status-mapper.js';
import { WebhooksController } from './webhooks.controller.js';
import { computeSignature, verifySignature } from './signature.js';

/**
 * The controller is exercised directly with a scripted Prisma double; the
 * point is the authentication decisions, not the HTTP plumbing.
 */
function harness(webhook: unknown, opts: { ip?: string; courier?: boolean } = {}) {
  const upserts: Record<string, unknown>[] = [];
  let processed = 0;
  const prisma = {
    courier: { findUnique: async () => (opts.courier === false ? null : { id: 7, isActive: true }) },
    courierEndpoint: { findFirst: async () => ({ headers: webhook === undefined ? { 'X-Static': '1' } : { webhook } }) },
    rawCarrierEvent: { upsert: async (args: Record<string, unknown>) => { upserts.push(args); return {}; } },
  };
  const gateway = { processRawEventsSerial: async () => { processed += 1; return 0; } };
  const controller = new WebhooksController(prisma as never, gateway as never);
  const send = async (body: Record<string, unknown>, headers: Record<string, string> = {}, raw = JSON.stringify(body)) => {
    const result = await controller.receive('dex', headers, body, { rawBody: raw, ip: opts.ip ?? '203.0.113.9', traceId: 't' } as never);
    // setImmediate is what schedules processing; let it run before asserting.
    await new Promise((r) => setImmediate(r));
    return result;
  };
  return { send, upserts, processed: () => processed };
}

const body = { tracking_number: 'DEX1', status_code: 'DEL', status_desc: 'Delivered' };
const sign = (secret: string, raw: string) => createHmac('sha256', secret).update(raw).digest('hex');

describe('webhook intake — authentication decisions', () => {
  it('rejects a carrier with no webhook configuration instead of trusting it by default', async () => {
    const h = harness(undefined);
    await expect(h.send(body)).rejects.toMatchObject({ status: 401, response: { code: 'WEBHOOK_UNCONFIGURED' } });
    expect(h.upserts).toHaveLength(0);
    expect(h.processed()).toBe(0);
  });

  it('rejects a webhook block that names no scheme', async () => {
    const h = harness({ header: 'X-Signature', secret: 's' });
    await expect(h.send(body)).rejects.toMatchObject({ response: { code: 'WEBHOOK_UNCONFIGURED' } });
  });

  it('still 404s an unknown slug before looking at configuration', async () => {
    const h = harness(undefined, { courier: false });
    await expect(h.send(body)).rejects.toMatchObject({ status: 404 });
  });

  describe('scheme NONE', () => {
    it('is a misconfiguration without a source-IP allow-list', async () => {
      const h = harness({ scheme: 'NONE' });
      await expect(h.send(body)).rejects.toMatchObject({ status: 401, response: { code: 'WEBHOOK_UNCONFIGURED' } });
      const empty = harness({ scheme: 'NONE', allowIps: [] });
      await expect(empty.send(body)).rejects.toMatchObject({ response: { code: 'WEBHOOK_UNCONFIGURED' } });
    });

    it('rejects a source outside the allow-list without storing anything', async () => {
      const h = harness({ scheme: 'NONE', allowIps: ['198.51.100.4'] }, { ip: '203.0.113.9' });
      await expect(h.send(body)).rejects.toMatchObject({ status: 403, response: { code: 'WEBHOOK_IP_REJECTED' } });
      expect(h.upserts).toHaveLength(0);
    });

    it('accepts an allow-listed source, including the IPv4-mapped form Node reports', async () => {
      const h = harness({ scheme: 'NONE', allowIps: ['198.51.100.4'] }, { ip: '::ffff:198.51.100.4' });
      expect(await h.send(body)).toMatchObject({ accepted: true });
      expect(h.upserts[0]).toMatchObject({ create: { signatureOk: true, mapResult: 'PENDING', awb: 'DEX1' } });
      expect(h.processed()).toBe(1);
    });
  });

  describe('HMAC schemes', () => {
    const config = { scheme: 'HMAC_SHA256_HEX', header: 'X-Signature', secret: 'top-secret' };

    it('stores a verified event keyed by the hash of the raw body and queues processing', async () => {
      const raw = JSON.stringify(body);
      const h = harness(config);
      await h.send(body, { 'x-signature': sign('top-secret', raw) }, raw);
      expect(h.upserts[0]).toMatchObject({
        where: { courierId_contentHash: { courierId: 7, contentHash: contentHash(7, raw) } },
        create: { signatureOk: true, mapResult: 'PENDING', payload: body },
      });
      expect(h.processed()).toBe(1);
    });

    it('keeps a failed signature as a truncated sample under its own key, so it can never shadow the real event', async () => {
      const big = { ...body, padding: 'p'.repeat(5000) };
      const raw = JSON.stringify(big);
      const h = harness(config);
      expect(await h.send(big, { 'x-signature': 'deadbeef' }, raw)).toMatchObject({ accepted: true });
      expect(h.processed()).toBe(0);

      const failed = h.upserts[0] as { where: { courierId_contentHash: { contentHash: string } }; create: { payload: { sample: string; truncated: boolean }; mapResult: string; signatureOk: boolean } };
      expect(failed.where.courierId_contentHash.contentHash).toBe(`failed:${contentHash(7, raw)}`);
      expect(failed.create).toMatchObject({ mapResult: 'SIGNATURE_FAILED', signatureOk: false });
      expect(failed.create.payload.truncated).toBe(true);
      expect(failed.create.payload.sample).toHaveLength(2048);

      // The same bytes, now correctly signed, land under the un-prefixed key.
      await h.send(big, { 'x-signature': sign('top-secret', raw) }, raw);
      const ok = h.upserts[1] as { where: { courierId_contentHash: { contentHash: string } } };
      expect(ok.where.courierId_contentHash.contentHash).toBe(contentHash(7, raw));
      expect(ok.where.courierId_contentHash.contentHash).not.toBe(failed.where.courierId_contentHash.contentHash);
      expect(h.processed()).toBe(1);
    });

    it('does not consult the IP allow-list for signed schemes', async () => {
      const raw = JSON.stringify(body);
      const h = harness({ ...config, allowIps: ['198.51.100.4'] }, { ip: '203.0.113.9' });
      expect(await h.send(body, { 'x-signature': sign('top-secret', raw) }, raw)).toMatchObject({ accepted: true });
    });
  });
});

describe('a Daraz Message Service push', () => {
  // Authorization = hex HMAC-SHA256 over appKey + rawBody, keyed on the secret.
  const darazSign = (appKey: string, secret: string, raw: string) =>
    createHmac('sha256', secret).update(`${appKey}${raw}`).digest('hex');

  const PUSH = {
    seller_id: '100056775',
    message_type: 14,
    data: {
      trade_order_id: '57244869716603',
      buyer_id: '1001916603',
      fulfillment_package_id: 'FP018711048499663',
      status: 'DELIVERED',
      status_update_time: 1627440482,
    },
    timestamp: 1627441249,
    site: 'daraz_lk',
  };

  it('verifies the signature Daraz documents, over the app key and the raw body', () => {
    const raw = JSON.stringify(PUSH);
    const config = {
      scheme: 'HMAC_SHA256_HEX' as const, header: 'Authorization',
      secret: 'app-secret', appKey: '505866', payloadTemplate: '{app_key}{body}',
    };
    const result = verifySignature(config, { authorization: darazSign('505866', 'app-secret', raw) }, raw, new Date());
    expect(result.ok).toBe(true);
  });

  it('rejects the same body signed without the app key', () => {
    const raw = JSON.stringify(PUSH);
    const config = {
      scheme: 'HMAC_SHA256_HEX' as const, header: 'Authorization',
      secret: 'app-secret', appKey: '505866', payloadTemplate: '{app_key}{body}',
    };
    const wrong = createHmac('sha256', 'app-secret').update(raw).digest('hex');
    expect(verifySignature(config, { authorization: wrong }, raw, new Date())).toMatchObject({ ok: false, code: 'MISMATCH' });
  });

  it('does not let a body containing the literal token rewrite the signed string', () => {
    // "{app_key}" inside the payload must stay data, not become a placeholder.
    const raw = JSON.stringify({ note: '{app_key}' });
    const config = {
      scheme: 'HMAC_SHA256_HEX' as const, header: 'Authorization',
      secret: 's', appKey: 'K', payloadTemplate: '{app_key}{body}',
    };
    expect(computeSignature(config, raw)).toBe(createHmac('sha256', 's').update(`K${raw}`).digest('hex'));
  });
});
