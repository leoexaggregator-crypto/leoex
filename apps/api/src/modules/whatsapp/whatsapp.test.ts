import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHIPMENT_STATUSES, type ShipmentStatus } from '@avc/shared-types';
import {
  ACTIVE_STATUSES, SERVICE_STATUSES, currentStage, isServiceStatus,
  notifiableServiceStatus, reportedServiceStatus,
} from './whatsapp-status.js';
import { buildDelivery, formatAddress, WIRE_PHONE_FORMAT, type DeliveryRow } from './delivery-payload.js';
import { classifyStatusResponse } from './whatsapp-client.js';
import { backoffFor, BACKOFF_MS, MAX_ATTEMPTS, WhatsAppService } from './whatsapp.service.js';
import { safeBaseUrl, readWhatsAppConfig, DEFAULT_WHATSAPP_BASE_URL } from './whatsapp.config.js';
import { secretsMatch } from './whatsapp.guard.js';
import { phoneLookupValues } from './whatsapp.controller.js';
import { queueWhatsAppStatus } from './whatsapp-queue.js';
import { maskPhone } from '../../common/phone.js';
import { redactQuerySecrets } from '../../common/filters.js';

describe('status vocabulary', () => {
  it('never invents a value outside the service’s twelve', () => {
    for (const status of SHIPMENT_STATUSES) {
      const notify = notifiableServiceStatus(status);
      if (notify) expect(SERVICE_STATUSES).toContain(notify);
      expect(SERVICE_STATUSES).toContain(reportedServiceStatus(status));
    }
  });

  it('answers a lookup for every status we can be in', () => {
    for (const status of SHIPMENT_STATUSES) {
      expect(isServiceStatus(reportedServiceStatus(status))).toBe(true);
      expect(currentStage(status).length).toBeGreaterThan(3);
    }
  });

  it('stays silent on the three statuses that have no honest counterpart', () => {
    // Internal decisions and a parcel still travelling back: announcing
    // "returned to sender" for any of them would be untrue.
    expect(notifiableServiceStatus('PICKUP_REQUESTED')).toBeNull();
    expect(notifiableServiceStatus('RETURN_REQUESTED')).toBeNull();
    expect(notifiableServiceStatus('RETURNING')).toBeNull();
    // …but a lookup still describes them.
    expect(reportedServiceStatus('PICKUP_REQUESTED')).toBe('order_confirmed');
    expect(reportedServiceStatus('RETURNING')).toBe('returned_to_sender');
  });

  it('maps the two hub statuses to the two hub templates', () => {
    expect(notifiableServiceStatus('PROCESSING')).toBe('received_at_hub');
    expect(notifiableServiceStatus('AT_HUB')).toBe('arrived_at_hub');
  });

  it('counts only parcels still moving as active', () => {
    expect(ACTIVE_STATUSES).toContain('OUT_FOR_DELIVERY');
    expect(ACTIVE_STATUSES).not.toContain('DELIVERED');
    expect(ACTIVE_STATUSES).not.toContain('CANCELLED');
  });
});

describe('phone matching', () => {
  it('matches the international digits the service sends against every stored shape', () => {
    // 0771234567 arrives as 94771234567.
    const values = phoneLookupValues('94771234567');
    expect(values).toContain('0771234567');
    expect(values).toContain('94771234567');
    expect(values).toContain('+94771234567');
    expect(values).toContain('771234567');
  });

  it('works from a locally typed number too', () => {
    expect(phoneLookupValues('077 123 4567')).toContain('94771234567');
  });

  it('has nothing to look up for junk', () => {
    expect(phoneLookupValues('')).toEqual([]);
    expect(phoneLookupValues('hello')).toEqual([]);
  });

  it('keeps a number out of logs while leaving it recognisable', () => {
    expect(maskPhone('0771234567')).toBe('077•••4567');
    expect(maskPhone(null)).toBe('—');
    expect(redactQuerySecrets('/v1/integrations/whatsapp/customers?phone=94771234567'))
      .toBe('/v1/integrations/whatsapp/customers?phone=947***4567');
    expect(redactQuerySecrets('/x?status=active&phone=0771234567&limit=5'))
      .toBe('/x?status=active&phone=077***4567&limit=5');
  });
});

const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  id: 42n, companyId: 1, orderId: 9n, courierId: 1, courierServiceId: 1,
  status: 'OUT_FOR_DELIVERY', statusRank: 80, bookingState: 'BOOKED', bookingError: null,
  bookingAttempts: 0, nextBookingAttemptAt: null, lastPolledAt: null,
  weightGrams: 1000, lengthCm: null, widthCm: null, heightCm: null, pieces: 1, parcelType: null,
  declaredValueMinor: 0n, codAmountMinor: 0n, currency: 'LKR', fxRateToBase: 1 as never,
  isFragile: false, handlingNotes: null, pickupLocationId: 3n, destAddressId: 7n,
  originZoneId: null, destZoneId: null,
  etaAt: new Date('2026-09-15T09:00:00Z'), pickedUpAt: null, deliveredAt: null,
  attempts: 0, lastEventAt: new Date('2026-09-13T14:05:00Z'), quoteId: null,
  createdAt: new Date('2026-09-12T08:00:00Z'), updatedAt: new Date('2026-09-13T14:05:00Z'),
  trackingNumber: { number: 'LEO-2026-000042' },
  destAddress: {
    line1: 'No 12, Galle Road', line2: null, cityName: 'Moratuwa', district: 'Colombo',
    postalCode: '10400', contactName: 'Nimal Perera', contactPhone: '0771234567',
  },
  pickupLocation: { label: 'Colombo 03 Hub', address: { line1: '221 Union Place', line2: null, cityName: 'Colombo 03', district: 'Colombo', postalCode: null } },
  order: {
    sellerReference: 'ORD-9911',
    recipient: { id: 7n, name: 'N. Perera', phone: '0771234567' },
    customer: { id: 4n, name: 'Silva Stores', phone: '0712223334' },
  },
  ...over,
} as DeliveryRow);

describe('the payload the service reads', () => {
  it('carries exactly the documented field names', () => {
    expect(Object.keys(buildDelivery(row())).sort()).toEqual([
      'current_stage', 'customer', 'customer_id', 'delivered_at', 'delivery_address',
      'estimated_time_window', 'expected_delivery_date', 'id', 'order_number',
      'pickup_address', 'rider', 'status', 'tracking_number', 'updated_at',
    ]);
  });

  it('describes a parcel on its way', () => {
    const payload = buildDelivery(row());
    expect(payload).toMatchObject({
      id: 42,
      customer_id: 7,
      customer: { name: 'Nimal Perera', phone: '0771234567' },
      tracking_number: 'LEO-2026-000042',
      order_number: 'ORD-9911',
      status: 'out_for_delivery',
      pickup_address: '221 Union Place, Colombo 03, Colombo',
      delivery_address: 'No 12, Galle Road, Moratuwa, Colombo, 10400',
      expected_delivery_date: '2026-09-15',
      estimated_time_window: null,
      rider: null,
      current_stage: 'On the way to you',
      updated_at: '2026-09-13T14:05:00.000Z',
      delivered_at: null,
    });
    // Numbers, not stringified BigInts: the service casts them.
    expect(typeof payload.id).toBe('number');
  });

  it('sends the phone in one canonical shape whatever it was typed as', () => {
    // Both of these exist in production.
    expect(buildDelivery(row({ destAddress: { ...row().destAddress, contactPhone: '782552895' } })).customer)
      .toMatchObject({ phone: '0782552895' });
    expect(buildDelivery(row({ destAddress: { ...row().destAddress, contactPhone: '940766060771' } })).customer)
      .toMatchObject({ phone: '0766060771' });
    // Something we cannot read is passed through rather than dropped.
    expect(buildDelivery(row({ destAddress: { ...row().destAddress, contactPhone: '12345' } })).customer)
      .toMatchObject({ phone: '12345' });
  });

  it('pins the phone format the two services agreed on', () => {
    // The bridge takes `0771234567` and does local → E.164 itself. That is an
    // undocumented handshake between two codebases on separate servers, so it is
    // named here: if either side is refactored, this fails before a customer
    // stops receiving messages.
    expect(WIRE_PHONE_FORMAT.source).toBe('^0\\d{9}$');
    for (const typed of ['0771234567', '+94 77 123 4567', '94771234567', '771234567', '940766060771']) {
      const payload = buildDelivery(row({ destAddress: { ...row().destAddress, contactPhone: typed } }));
      expect(payload.customer!.phone, typed).toMatch(WIRE_PHONE_FORMAT);
    }
  });

  it('prefers this parcel’s own delivery contact over the shared recipient row', () => {
    const shared = buildDelivery(row({
      destAddress: { ...row().destAddress, contactName: null, contactPhone: null },
    }));
    expect(shared.customer).toEqual({ name: 'N. Perera', phone: '0771234567' });
  });

  it('falls back to the pickup label when the hub has no address', () => {
    expect(buildDelivery(row({ pickupLocation: { label: 'Colombo 03 Hub', address: null } })).pickup_address)
      .toBe('Colombo 03 Hub');
    expect(buildDelivery(row({ pickupLocation: null })).pickup_address).toBeNull();
  });

  it('reports a delivered parcel with its timestamp', () => {
    const payload = buildDelivery(row({ status: 'DELIVERED', deliveredAt: new Date('2026-09-14T04:30:00Z') }));
    expect(payload.status).toBe('delivered');
    expect(payload.delivered_at).toBe('2026-09-14T04:30:00.000Z');
  });

  it('does not repeat a city that is also the district', () => {
    expect(formatAddress({ line1: 'A', line2: null, cityName: 'Colombo', district: 'colombo', postalCode: null }))
      .toBe('A, Colombo');
    expect(formatAddress(null)).toBeNull();
  });
});

describe('what the service’s answers mean', () => {
  it('takes 202 with a message id as sent', () => {
    expect(classifyStatusResponse({ status: 202, body: { ok: true, queued: true, message_id: 123 } }))
      .toEqual({ kind: 'SENT', messageId: '123' });
  });

  it('treats queued:false as a deliberate skip, never a retry', () => {
    const outcome = classifyStatusResponse({ status: 200, body: { ok: true, queued: false, reason: 'duplicate' } });
    expect(outcome.kind).toBe('SKIPPED');
    expect(outcome).toMatchObject({ reason: 'duplicate' });
  });

  it('gives up on the answers retrying cannot change', () => {
    expect(classifyStatusResponse({ status: 404, body: {} }).kind).toBe('FAILED');
    expect(classifyStatusResponse({ status: 422, body: { message: 'status invalid' } }).kind).toBe('FAILED');
    const unauthorised = classifyStatusResponse({ status: 401, body: {} });
    expect(unauthorised.kind).toBe('FAILED');
    expect(unauthorised).toMatchObject({ error: expect.stringContaining('WHATSAPP_INBOUND_TOKEN') });
  });

  it('backs off on a rate cap, a server error and a dead connection', () => {
    expect(classifyStatusResponse({ status: 429, body: {} }).kind).toBe('RETRY');
    expect(classifyStatusResponse({ status: 503, body: {} }).kind).toBe('RETRY');
    expect(classifyStatusResponse({ status: null, body: null, networkError: 'timed out' }).kind).toBe('RETRY');
  });

  it('spreads the retries and then stops', () => {
    expect(backoffFor(1)).toBe(BACKOFF_MS[0]);
    expect(backoffFor(MAX_ATTEMPTS)).toBe(BACKOFF_MS[BACKOFF_MS.length - 1]);
    expect(backoffFor(99)).toBe(BACKOFF_MS[BACKOFF_MS.length - 1]);
  });
});

describe('configuration', () => {
  it('refuses a base URL that would hand our token to the wrong host', () => {
    expect(safeBaseUrl('http://webchat.lk')).toBe(DEFAULT_WHATSAPP_BASE_URL);
    expect(safeBaseUrl('https://user:pass@evil.example')).toBe(DEFAULT_WHATSAPP_BASE_URL);
    expect(safeBaseUrl('not a url')).toBe(DEFAULT_WHATSAPP_BASE_URL);
    expect(safeBaseUrl('https://webchat.lk/')).toBe('https://webchat.lk');
    expect(safeBaseUrl(undefined)).toBe(DEFAULT_WHATSAPP_BASE_URL);
  });

  it('is off until it is configured, and can be switched off when it is', () => {
    expect(readWhatsAppConfig({}).enabled).toBe(false);
    expect(readWhatsAppConfig({ WHATSAPP_INBOUND_TOKEN: 'x' }).enabled).toBe(true);
    expect(readWhatsAppConfig({ WHATSAPP_INBOUND_TOKEN: 'x', WHATSAPP_ENABLED: 'false' }).enabled).toBe(false);
  });

  it('compares tokens without leaking their length', () => {
    expect(secretsMatch('abc123', 'abc123')).toBe(true);
    expect(secretsMatch('abc123', 'abc124')).toBe(false);
    expect(secretsMatch('short', 'a-much-longer-token')).toBe(false);
    expect(secretsMatch('', '')).toBe(false);
    expect(secretsMatch('anything', '')).toBe(false);
  });
});

describe('draining the queue', () => {
  /**
   * A dispatch row, a shipment behind it, and a stubbed service. Enough of
   * Prisma to run `drain` for real, so the claim, the guard and every outcome
   * are exercised rather than described.
   */
  const harness = (
    queued: { id: bigint; shipmentId: bigint; trackingNumber: string; serviceStatus: string | null; attempts: number },
    answer: { status: number; body: unknown } | { throws: string },
  ) => {
    const updates: Record<string, unknown>[] = [];
    const posted: { url: string; body: unknown }[] = [];
    const prisma = {
      whatsAppDispatch: {
        findMany: async () => [queued],
        updateMany: async () => ({ count: 1 }),
        count: async () => 0,
        update: async ({ data }: { data: Record<string, unknown> }) => { updates.push(data); return data; },
      },
      shipment: { findUnique: async () => row() },
    } as never;
    const service = new WhatsAppService(prisma);
    (service as unknown as { fetchImpl: unknown }).fetchImpl = async (url: string, init: { body?: string }) => {
      if ('throws' in answer) throw Object.assign(new Error(answer.throws), { name: 'AbortError' });
      posted.push({ url, body: JSON.parse(init.body ?? '{}') });
      return { status: answer.status, text: async () => JSON.stringify(answer.body) };
    };
    return { service, updates, posted };
  };

  const row42 = { id: 1n, shipmentId: 42n, trackingNumber: 'LEO-2026-000042', serviceStatus: 'delivered', attempts: 0 };

  beforeEach(() => { process.env.WHATSAPP_INBOUND_TOKEN = 'test-token'; });
  afterEach(() => { delete process.env.WHATSAPP_INBOUND_TOKEN; });

  it('sends the status change with the delivery record attached', async () => {
    const { service, updates, posted } = harness(row42, { status: 202, body: { ok: true, queued: true, message_id: 77 } });
    expect(await service.drain()).toMatchObject({ sent: 1, skipped: 0, failed: 0, requeued: 0 });
    expect(posted[0]!.url).toContain('/api/delivery/status-changed');
    expect(posted[0]!.body).toMatchObject({
      tracking_number: 'LEO-2026-000042',
      status: 'delivered',
      delivery: { tracking_number: 'LEO-2026-000042', customer: { phone: '0771234567' } },
    });
    expect(updates[0]).toMatchObject({ status: 'SENT', messageId: '77' });
  });

  it('refuses a row whose tracking number is not the parcel’s, without calling the service', async () => {
    // The service never looks the number up when a delivery travels with the
    // push, so this guard is all that stands between a corrupt row and a
    // confident, wrong message to a real customer.
    const { service, updates, posted } = harness({ ...row42, trackingNumber: 'LEO-2026-999999-PROBE' }, { status: 202, body: { queued: true } });
    expect(await service.drain()).toMatchObject({ sent: 0, failed: 1 });
    expect(posted).toEqual([]);
    expect(updates[0]).toMatchObject({ status: 'FAILED' });
    expect(String(updates[0]!.errorMessage)).toContain('not sent');
  });

  it('takes a deliberate skip as final', async () => {
    const { service, updates } = harness(row42, { status: 200, body: { ok: true, queued: false, reason: 'rate-capped' } });
    expect(await service.drain()).toMatchObject({ skipped: 1 });
    expect(updates[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'rate-capped' });
  });

  it('leaves a server error queued for the next pass', async () => {
    const { service, updates } = harness(row42, { status: 503, body: { error: 'down' } });
    expect(await service.drain()).toMatchObject({ requeued: 1, failed: 0 });
    // Still QUEUED: only the error is written, and the claim has already pushed
    // `nextAttemptAt` out by the backoff for this attempt.
    expect(updates[0]!.status).toBeUndefined();
    expect(String(updates[0]!.errorMessage)).toContain('503');
  });

  it('gives up once the attempts are spent', async () => {
    const { service, updates } = harness({ ...row42, attempts: MAX_ATTEMPTS - 1 }, { status: 503, body: {} });
    expect(await service.drain()).toMatchObject({ failed: 1, requeued: 0 });
    expect(updates[0]).toMatchObject({ status: 'FAILED' });
    expect(String(updates[0]!.errorMessage)).toContain('gave up');
  });

  it('treats a timeout as worth retrying', async () => {
    const { service, updates } = harness(row42, { throws: 'aborted' });
    expect(await service.drain()).toMatchObject({ requeued: 1 });
    expect(String(updates[0]!.errorMessage)).toContain('did not answer');
  });

  it('does nothing at all while the token is unset', async () => {
    delete process.env.WHATSAPP_INBOUND_TOKEN;
    const { service, posted } = harness(row42, { status: 202, body: { queued: true } });
    expect(await service.drain()).toMatchObject({ sent: 0, skipped: 0, failed: 0, requeued: 0 });
    expect(posted).toEqual([]);
  });
});

describe('enqueueing a status change', () => {
  const fakeTx = (rows: unknown[], number: string | null = 'LEO-2026-000042') => ({
    trackingNumber: { findFirst: async () => (number ? { number } : null) },
    whatsAppDispatch: { create: async ({ data }: { data: unknown }) => { rows.push(data); return data; } },
  } as never);

  it('queues a status the service has a template for', async () => {
    const rows: Record<string, unknown>[] = [];
    const result = await queueWhatsAppStatus(fakeTx(rows), { shipmentId: 1n, status: 'DELIVERED' });
    expect(result).toBe('QUEUED');
    expect(rows[0]).toMatchObject({ status: 'QUEUED', serviceStatus: 'delivered', trackingNumber: 'LEO-2026-000042' });
  });

  it('records the ones we do not announce rather than dropping them silently', async () => {
    const rows: Record<string, unknown>[] = [];
    const result = await queueWhatsAppStatus(fakeTx(rows), { shipmentId: 1n, status: 'RETURN_REQUESTED' });
    expect(result).toBe('SKIPPED');
    expect(rows[0]).toMatchObject({ status: 'SKIPPED', serviceStatus: null });
    expect(String(rows[0]!.skipReason)).toContain('RETURN_REQUESTED');
  });

  it('writes nothing for a parcel the service could never identify', async () => {
    const rows: Record<string, unknown>[] = [];
    expect(await queueWhatsAppStatus(fakeTx(rows, null), { shipmentId: 1n, status: 'DELIVERED' })).toBe('NO_TRACKING_NUMBER');
    expect(rows).toEqual([]);
  });

  it('uses the tracking number the caller already has', async () => {
    const rows: Record<string, unknown>[] = [];
    await queueWhatsAppStatus(
      { whatsAppDispatch: { create: async ({ data }: { data: unknown }) => { rows.push(data as never); return data; } } } as never,
      { shipmentId: 1n, status: 'PICKED_UP', trackingNumber: 'LEO-2026-000099' },
    );
    expect(rows[0]).toMatchObject({ trackingNumber: 'LEO-2026-000099', serviceStatus: 'picked_up' });
  });
});
