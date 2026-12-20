/**
 * Adds Magnum Xpress as an international API carrier.
 *
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/seed-magnum.ts
 *
 * Their Partner API v1 (https://pos.magnumxpress.com/api/v1, documented in
 * /root/magnum-xpress-partner-api-v1.html) takes one bearer key for every
 * branch: POST /orders books, GET /orders/{order_ref} tracks, GET /quote
 * prices, and they push status changes to our webhook signed with
 * HMAC-SHA256 over the raw body. The request and response shapes live in
 * `adapters/magnum-xpress.adapter.ts`.
 *
 * Idempotent: re-running leaves anything an operator has since edited alone.
 *
 * Still needed after this, in this order:
 *   1. the API key and the webhook secret they issue (carrier page → API →
 *      Credentials: API key / API secret, or set-carrier-credentials.ts);
 *   2. "Test connection" on the carrier page (GET /ping);
 *   3. "Import their prices" on the same tab, check the draft card on
 *      International rates and publish it from Rate cards;
 *   4. give them our webhook URL: https://leoex.lk/hooks/courier/magnum-xpress
 */
import { PrismaClient } from '@prisma/client';
import { MAGNUM_BASE_URL, MAGNUM_SLUG } from '../src/modules/carrier-gateway/adapters/magnum-xpress.adapter.js';

const prisma = new PrismaClient();

/**
 * How Magnum signs a push: `X-Magnum-Signature: sha256=<hex HMAC-SHA256 of
 * the raw body>`, keyed on the webhook secret. The controller strips the
 * `sha256=` prefix. `useAppCredentials` reads the secret from the stored
 * credential (the "API secret" field) instead of from this JSON column.
 */
const WEBHOOK_HEADERS = {
  webhook: { scheme: 'HMAC_SHA256_HEX', header: 'X-Magnum-Signature', useAppCredentials: true },
};

const TERMINAL = ['DELIVERED', 'RETURNED', 'CANCELLED'];

async function main() {
  const courier = await prisma.courier.upsert({
    where: { companyId_slug: { companyId: 1, slug: MAGNUM_SLUG } },
    update: {},
    create: {
      companyId: 1, name: 'Magnum Xpress', slug: MAGNUM_SLUG, integrationType: 'API',
      // Active from the start is safe: with no published rate card it is
      // excluded from every quote, so nothing can be booked on it yet.
      isActive: true, priority: 30, isDefault: false, discloseToCustomer: false,
      // They have one live host and no sandbox.
      environment: 'PRODUCTION',
      contactPhone: '0333 133 333',
      trackingUrlTemplate: 'https://magnumxpress.com/tracking.php?track_id={awb}',
      // The invoice number comes back in the booking answer, so holding the
      // label for it costs the seller no wait.
      requireAwbForLabel: true,
    },
  });

  await prisma.courierService.upsert({
    where: { courierId_code: { courierId: courier.id, code: 'MXP-INTL' } },
    update: {},
    create: {
      courierId: courier.id, code: 'MXP-INTL', name: 'Magnum Xpress International', scope: 'INTERNATIONAL',
      transitMinHours: 72, transitMaxHours: 240,
      supportsCod: false, supportsReturn: false, supportsPickup: true,
      minWeightGrams: 0, maxWeightGrams: 50_000,
    },
  });

  // Their status codes as the documentation shows them, then wording patterns
  // for the ones it does not. "Handed to courier" means the parcel has left
  // our hands, so it is a pickup from our side; the flight comes after.
  const codes: [string, string][] = [
    ['order_received', 'CONFIRMED'],
    ['picked_up', 'PICKED_UP'], ['collected', 'PICKED_UP'], ['received', 'PICKED_UP'], ['received_at_hub', 'PICKED_UP'],
    ['handed_to_courier', 'PICKED_UP'],
    ['in_transit', 'IN_TRANSIT'], ['in_transit_flight', 'IN_TRANSIT'], ['departed', 'IN_TRANSIT'],
    ['customs', 'AT_HUB'], ['customs_clearance', 'AT_HUB'], ['arrived_destination', 'AT_HUB'], ['at_hub', 'AT_HUB'],
    ['out_for_delivery', 'OUT_FOR_DELIVERY'],
    ['delivery_attempted', 'DELIVERY_ATTEMPTED'], ['delivery_failed', 'DELIVERY_ATTEMPTED'],
    ['delivered', 'DELIVERED'],
    ['returning', 'RETURNING'], ['returned', 'RETURNED'],
    ['cancelled', 'CANCELLED'], ['canceled', 'CANCELLED'],
  ];
  for (const [raw, status] of codes) {
    await prisma.courierStatusMap.upsert({
      where: { courierId_rawCode: { courierId: courier.id, rawCode: raw } },
      update: {},
      create: { courierId: courier.id, rawCode: raw, internalStatus: status as never, isTerminal: TERMINAL.includes(status), priority: 100 },
    });
  }
  const patterns: [string, string][] = [
    ['out for delivery', 'OUT_FOR_DELIVERY'], ['delivered', 'DELIVERED'], ['flight', 'IN_TRANSIT'], ['in transit', 'IN_TRANSIT'],
    ['customs', 'AT_HUB'], ['arrived', 'AT_HUB'], ['handed to', 'PICKED_UP'], ['picked', 'PICKED_UP'],
    ['attempt', 'DELIVERY_ATTEMPTED'], ['return', 'RETURNING'], ['cancel', 'CANCELLED'],
  ];
  for (const [pattern, status] of patterns) {
    const existing = await prisma.courierStatusMap.findFirst({ where: { courierId: courier.id, rawTextPattern: pattern } });
    if (!existing) {
      await prisma.courierStatusMap.create({ data: { courierId: courier.id, rawTextPattern: pattern, internalStatus: status as never, isTerminal: TERMINAL.includes(status), priority: 50 } });
    }
  }

  const ops = [
    { op: 'CREATE_SHIPMENT', path: '/orders', method: 'POST', note: 'create the shipment → invoice number, price, tracking link' },
    { op: 'TRACK', path: '/orders/{order_ref}', method: 'GET', note: 'status and scans, by our tracking number; webhooks verified here' },
    { op: 'RATE', path: '/quote', method: 'GET', note: 'their price per country and weight — read into a draft rate card' },
  ];
  for (const o of ops) {
    const existing = await prisma.courierEndpoint.findUnique({
      where: { courierId_environment_operation: { courierId: courier.id, environment: 'PRODUCTION', operation: o.op as never } },
      select: { id: true, headers: true },
    });
    if (!existing) {
      await prisma.courierEndpoint.create({
        data: {
          courierId: courier.id, environment: 'PRODUCTION', operation: o.op as never,
          baseUrl: MAGNUM_BASE_URL, path: o.path, method: o.method, authScheme: 'BEARER', timeoutMs: 20000,
          headers: o.op === 'TRACK' ? (WEBHOOK_HEADERS as never) : undefined,
        },
      });
      console.log(`  + ${o.op} ${o.method} ${o.path}  (${o.note})`);
    } else if (o.op === 'TRACK' && !(existing.headers as Record<string, unknown> | null)?.webhook) {
      await prisma.courierEndpoint.update({ where: { id: existing.id }, data: { headers: WEBHOOK_HEADERS as never } });
      console.log('  ~ TRACK: webhook signature configured');
    }
  }

  const cred = await prisma.courierCredential.findUnique({
    where: { courierId_environment: { courierId: courier.id, environment: 'PRODUCTION' } },
    select: { apiKeyEnc: true, apiSecretEnc: true },
  });
  const missing = [!cred?.apiKeyEnc && 'API key', !cred?.apiSecretEnc && 'webhook secret (stored as the API secret)'].filter(Boolean);

  console.log(`\nMagnum Xpress carrier #${courier.id} ready on ${MAGNUM_BASE_URL}.`);
  if (missing.length) {
    console.log(`Still needed: ${missing.join(', ')} — /admin/carriers/${courier.id} → API → Credentials.`);
    console.log('Until then an international booking on it goes to the manual queue.');
  }
  console.log(`Webhook URL to give Magnum: https://leoex.lk/hooks/courier/${MAGNUM_SLUG}`);
  console.log('Then: API tab → "Import their prices", check the draft on International rates and publish it from Rate cards.');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
