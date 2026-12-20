/**
 * Adds Daraz Express (DEX) as an API carrier.
 *
 *   npx tsx apps/api/prisma/seed-dex.ts <integration-code> [--production]
 *
 * The endpoints are the real EPIS logistics API published on the Daraz Open
 * Platform (open.daraz.com → Logistics API), not placeholders: consign to book,
 * rts to hand the parcel over, awb for the label, history for tracking, cancel
 * and reattempt for what happens when a delivery does not stick. The request
 * bodies are built in `adapters/dex-epis.adapter.ts` — EPIS takes a nested
 * package with an item list, two contacts and a payment block, which is not a
 * shape a field map can express.
 *
 * Idempotent: re-running updates the integration code and leaves anything an
 * operator has since edited alone, *except* an endpoint still sitting on one of
 * the old placeholder paths — those were never real and are corrected.
 *
 * Nothing is booked over the wire until the app key and secret are stored and
 * the carrier is switched to PRODUCTION.
 */
import { PrismaClient } from '@prisma/client';
import { EPIS_PATHS } from '../src/modules/carrier-gateway/adapters/dex-epis.adapter.js';

const prisma = new PrismaClient();
const SLUG = 'daraz-express';
/**
 * How Daraz signs a pushed message.
 *
 * `Authorization` = lower-case hex HMAC-SHA256 over `appKey + rawBody`, keyed
 * on the app secret. `useAppCredentials` tells the webhook controller to take
 * both from the carrier's stored credentials rather than repeating them here:
 * one place to rotate, and no secret sitting in a JSON column.
 */
const WEBHOOK_HEADERS = {
  webhook: {
    scheme: 'HMAC_SHA256_HEX',
    header: 'Authorization',
    payloadTemplate: '{app_key}{body}',
    useAppCredentials: true,
  },
};

const BASE = { SANDBOX: 'https://api.daraz.lk/rest', PRODUCTION: 'https://api.daraz.lk/rest' } as const;

async function main() {
  const [code, flag] = process.argv.slice(2);
  const environment = flag === '--production' ? 'PRODUCTION' : 'SANDBOX';

  const country = await prisma.country.findFirst({ where: { iso2: 'LK' } });
  if (!country) throw new Error('Sri Lanka is not seeded — run the main seed first');

  const courier = await prisma.courier.upsert({
    where: { companyId_slug: { companyId: 1, slug: SLUG } },
    update: {},
    create: {
      companyId: 1, name: 'Daraz Express (DEX)', slug: SLUG, integrationType: 'API',
      isActive: true, priority: 20, isDefault: false, discloseToCustomer: false,
      environment, contactEmail: 'dex.lk@daraz.com', contactPhone: '+94 11 773 2700',
      trackingUrlTemplate: 'https://logistics.dex.lk/track?number={awb}',
    },
  });

  const service = await prisma.courierService.upsert({
    where: { courierId_code: { courierId: courier.id, code: 'DEX-STD' } },
    update: {},
    create: {
      courierId: courier.id, code: 'DEX-STD', name: 'DEX Standard', scope: 'DOMESTIC',
      transitMinHours: 12, transitMaxHours: 72, supportsCod: true, supportsReturn: true, supportsPickup: true, maxWeightGrams: 30_000,
    },
  });

  // Carrier zones mirror the platform zone map (DEX covers the whole island).
  const zones = await prisma.zone.findMany({ where: { companyId: 1, countryId: country.id }, include: { cities: { select: { id: true } } } });
  for (const z of zones) {
    const cz = await prisma.courierZone.upsert({
      where: { courierId_code: { courierId: courier.id, code: z.code } },
      update: { name: z.name },
      create: { courierId: courier.id, code: z.code, name: z.name, countryId: country.id },
    });
    for (const c of z.cities) {
      await prisma.courierZoneCity.upsert({ where: { courierZoneId_cityId: { courierZoneId: cz.id, cityId: c.id } }, update: {}, create: { courierZoneId: cz.id, cityId: c.id } });
    }
  }
  const courierZones = await prisma.courierZone.findMany({ where: { courierId: courier.id } });
  for (const o of courierZones) for (const d of courierZones) {
    await prisma.courierServiceability.upsert({
      where: { courierServiceId_originZoneId_destZoneId: { courierServiceId: service.id, originZoneId: o.id, destZoneId: d.id } },
      update: {}, create: { courierServiceId: service.id, originZoneId: o.id, destZoneId: d.id, isServiceable: true, codAllowed: true },
    });
  }

  // DEX / Lazada logistics vocabulary → our statuses. Codes first, then text patterns.
  const codes: [string, string][] = [
    ['READY_TO_SHIP', 'CONFIRMED'], ['PICKED_UP', 'PICKED_UP'], ['SHIPPED', 'PICKED_UP'], ['COLLECTED', 'PICKED_UP'],
    ['IN_TRANSIT', 'IN_TRANSIT'], ['ARRIVED_AT_HUB', 'AT_HUB'], ['AT_SORTING_CENTER', 'AT_HUB'], ['ARRIVED_AT_DELIVERY_HUB', 'AT_HUB'],
    ['OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY'], ['DELIVERY_ATTEMPTED', 'DELIVERY_ATTEMPTED'], ['FAILED_DELIVERY', 'DELIVERY_ATTEMPTED'], ['DELIVERY_FAILED', 'DELIVERY_ATTEMPTED'],
    ['DELIVERED', 'DELIVERED'], ['RETURNING', 'RETURNING'], ['RETURN_TO_SENDER', 'RETURNING'], ['RTS', 'RETURNING'], ['RETURNED', 'RETURNED'], ['RETURN_DELIVERED', 'RETURNED'],
    ['CANCELLED', 'CANCELLED'], ['CANCELED', 'CANCELLED'], ['LOST', 'FAILED'], ['DAMAGED', 'FAILED'],
    ['PU', 'PICKED_UP'], ['IT', 'IN_TRANSIT'], ['HUB', 'AT_HUB'], ['OFD', 'OUT_FOR_DELIVERY'], ['ATT', 'DELIVERY_ATTEMPTED'], ['DEL', 'DELIVERED'], ['RTO', 'RETURNING'], ['RTD', 'RETURNED'],
  ];
  for (const [raw, status] of codes) {
    await prisma.courierStatusMap.upsert({
      where: { courierId_rawCode: { courierId: courier.id, rawCode: raw } },
      update: {},
      create: { courierId: courier.id, rawCode: raw, internalStatus: status as never, isTerminal: ['DELIVERED', 'RETURNED', 'CANCELLED'].includes(status), priority: 100 },
    });
  }
  const patterns: [string, string][] = [
    ['out for delivery', 'OUT_FOR_DELIVERY'], ['delivered', 'DELIVERED'], ['picked', 'PICKED_UP'], ['in transit', 'IN_TRANSIT'],
    ['hub', 'AT_HUB'], ['sorting', 'AT_HUB'], ['attempt', 'DELIVERY_ATTEMPTED'], ['failed', 'DELIVERY_ATTEMPTED'],
    ['returning', 'RETURNING'], ['return to', 'RETURNING'], ['returned', 'RETURNED'], ['cancel', 'CANCELLED'],
  ];
  for (const [pattern, status] of patterns) {
    const existing = await prisma.courierStatusMap.findFirst({ where: { courierId: courier.id, rawTextPattern: pattern } });
    if (!existing) {
      await prisma.courierStatusMap.create({ data: { courierId: courier.id, rawTextPattern: pattern, internalStatus: status as never, isTerminal: ['DELIVERED', 'RETURNED', 'CANCELLED'].includes(status), priority: 50 } });
    }
  }

  // The EPIS logistics API. Operation names are ours; the paths are Daraz's.
  const ops: { op: string; path: string; method: string; note: string }[] = [
    { op: 'CREATE_SHIPMENT', path: EPIS_PATHS.CREATE_SHIPMENT, method: 'POST', note: 'create and consign in one call — this is what returns the waybill' },
    { op: 'PICKUP', path: EPIS_PATHS.PICKUP, method: 'POST', note: 'ready to ship: what puts a consigned parcel on a collection run' },
    { op: 'LABEL', path: EPIS_PATHS.LABEL, method: 'GET', note: 'AWB PDF or ZPL, behind a five-minute URL' },
    { op: 'TRACK', path: EPIS_PATHS.TRACK, method: 'GET', note: 'status timeline by tracking number' },
    { op: 'CANCEL', path: EPIS_PATHS.CANCEL, method: 'POST', note: 'cancel before it moves' },
    { op: 'RETURN', path: EPIS_PATHS.RETURN, method: 'POST', note: 'after a failed delivery: reattempt or return to sender' },
  ];
  // Paths written by earlier versions of this script. They never worked, so
  // correcting one is not overwriting an operator's decision.
  const PLACEHOLDERS = new Set([
    '/logistics/order/create', '/logistics/order/trace', '/logistics/order/cancel',
    '/logistics/order/label', '/logistics/pickup/create',
  ]);
  for (const env of ['SANDBOX', 'PRODUCTION'] as const) {
    for (const o of ops) {
      const existing = await prisma.courierEndpoint.findUnique({
        where: { courierId_environment_operation: { courierId: courier.id, environment: env, operation: o.op as never } },
        select: { id: true, path: true, headers: true },
      });
      if (!existing) {
        await prisma.courierEndpoint.create({
          data: { courierId: courier.id, environment: env, operation: o.op as never, baseUrl: BASE[env], path: o.path, method: o.method, authScheme: 'LAZOP_SIGNATURE', timeoutMs: 20000, headers: o.op === 'TRACK' ? (WEBHOOK_HEADERS as never) : undefined },
        });
        console.log(`  + ${env} ${o.op} → ${o.path}  (${o.note})`);
      } else if (PLACEHOLDERS.has(existing.path)) {
        await prisma.courierEndpoint.update({
          where: { id: existing.id },
          data: { path: o.path, method: o.method, baseUrl: BASE[env], timeoutMs: 20000, ...(o.op === 'TRACK' ? { headers: WEBHOOK_HEADERS as never } : {}) },
        });
        console.log(`  ~ ${env} ${o.op}: placeholder ${existing.path} → ${o.path}`);
      } else if (o.op === 'TRACK' && !(existing.headers as Record<string, unknown> | null)?.webhook) {
        // The push signature is a fact about Daraz's protocol, not a choice —
        // adding it to an endpoint an operator has otherwise edited is safe.
        await prisma.courierEndpoint.update({ where: { id: existing.id }, data: { headers: WEBHOOK_HEADERS as never } });
        console.log(`  ~ ${env} TRACK: webhook signature configured`);
      }
    }
  }

  if (code) {
    for (const env of ['SANDBOX', 'PRODUCTION'] as const) {
      await prisma.courierCredential.upsert({
        where: { courierId_environment: { courierId: courier.id, environment: env } },
        update: { accountIdEnc: code, rotatedAt: new Date() },
        create: { courierId: courier.id, environment: env, accountIdEnc: code, label: 'DEX merchant integration code' },
      });
    }
  }

  const plan = await prisma.pricingPlan.findFirst({ where: { companyId: 1, isDefault: true } });
  if (plan) {
    await prisma.rateCard.upsert({
      where: { courierId_planId_version: { courierId: courier.id, planId: plan.id, version: 1 } },
      update: {},
      create: { companyId: 1, courierId: courier.id, planId: plan.id, version: 1, name: 'Daraz Express — Standard v1', currency: 'LKR', status: 'DRAFT', effectiveFrom: new Date() },
    });
  }

  const cred = await prisma.courierCredential.findUnique({ where: { courierId_environment: { courierId: courier.id, environment } }, select: { apiKeyEnc: true, apiSecretEnc: true, accountIdEnc: true } });
  const missing = [
    !cred?.apiKeyEnc && 'app key',
    !cred?.apiSecretEnc && 'app secret',
    !cred?.accountIdEnc && 'integration code (external seller id)',
  ].filter(Boolean);

  console.log(`\nDEX carrier #${courier.id} ready on the EPIS API (${environment}).`);
  if (missing.length) {
    console.log(`Still needed before a parcel can be booked over the wire: ${missing.join(', ')}.`);
    console.log(`Add them on /admin/carriers/${courier.id} → API. Until then bookings go to the manual queue, which is the intended fallback.`);
  } else {
    console.log('Credentials are in place. Test the connection on the carrier page, then switch the carrier to PRODUCTION.');
  }
  console.log('Then: fill the rate matrix and publish the rate card, or DEX is excluded from every quote for having no price.');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
