/**
 * Loads the LEOEX domestic tariff: five delivery regions, 1-kg weight slabs,
 * the Daraz Express (DEX) cost table and the LEOEX selling price table.
 *
 *   Region            DEX base 1 kg   DEX +kg   Sell base 1 kg   Sell +kg   Return: DEX 265 / seller 300
 *   Colombo 1–15         300            60          480            150
 *   Greater Colombo      325            60          480            150
 *   Gampaha              350            60          480            150
 *   Outstation           375            60          520            150
 *   North & East         400            60          580            150
 *
 * Zones: the four seeded platform zones are re-cut in place (ids kept so
 * nothing referencing them breaks) and a fifth is added. Every city is
 * re-assigned: Colombo 1–15 = postcodes 00100–01599 (+ "Colombo"), the rest
 * of Colombo district = Greater Colombo, Gampaha district = Gampaha, the
 * eight northern/eastern districts = North & East, everything else
 * (Kalutara included) = Outstation.
 *
 * Slabs: 0–500 g and 500 g–1 kg (both at the 1 kg base), then one slab per kg
 * to 10 kg, then 10–30 kg priced as the 10 kg base + per-kg inside the slab.
 *
 * Idempotent — safe to re-run; rate cells are overwritten with the table
 * above, and any older cells on the two cards are deactivated (kept for
 * history, never deleted).
 *
 *   node --env-file=<api .env> --import tsx prisma/seed-dex-rates.ts
 */
import { PrismaClient } from '@prisma/client';
import { computeSpecificity } from '../src/modules/pricing/specificity.js';

try { process.loadEnvFile(new URL('../.env', import.meta.url).pathname); } catch { /* already in the environment */ }
const prisma = new PrismaClient();

const ZONES = [
  { id: 1, code: 'CMB', name: 'Colombo 1–15', cost: 30000n, sell: 48000n },
  { id: 2, code: 'GCMB', name: 'Greater Colombo', cost: 32500n, sell: 48000n },
  { id: 3, code: 'GAM', name: 'Gampaha', cost: 35000n, sell: 48000n },
  { id: 4, code: 'OUT', name: 'Outstation', cost: 37500n, sell: 52000n },
  { id: 5, code: 'NE', name: 'North & East', cost: 40000n, sell: 58000n },
] as const;
const COST_PER_KG = 6000n; const SELL_PER_KG = 15000n;
const RETURN_FEE = 30000n; const RETURN_COURIER_COST = 26500n;
const NORTH_EAST = ['Jaffna', 'Kilinochchi', 'Mannar', 'Vavuniya', 'Mullaitivu', 'Batticaloa', 'Ampara', 'Trincomalee'];

const SLABS = [
  { fromGrams: 0, toGrams: 500, label: 'Up to 500 g' },
  { fromGrams: 501, toGrams: 1000, label: '500 g – 1 kg' },
  ...Array.from({ length: 9 }, (_, i) => ({ fromGrams: (i + 1) * 1000 + 1, toGrams: (i + 2) * 1000, label: `${i + 1} – ${i + 2} kg` })),
  { fromGrams: 10001, toGrams: 30000, label: '10 – 30 kg' },
];
/** Whole kilograms the base of a slab covers (1 kg minimum; a 10–30 kg slab is priced at 10 kg + per-kg). */
const kgIncluded = (s: { fromGrams: number; toGrams: number }) => (s.toGrams - s.fromGrams + 1 > 1000 ? Math.max(1, Math.floor((s.fromGrams - 1) / 1000)) : Math.max(1, Math.ceil(s.toGrams / 1000)));

function zoneOf(city: { district: string | null; name: string; postalPrefix: string | null }): (typeof ZONES)[number]['code'] {
  if (city.district === 'Colombo') {
    const pc = city.postalPrefix ?? '';
    if (city.name === 'Colombo' || (/^\d{5}$/.test(pc) && pc >= '00100' && pc <= '01599')) return 'CMB';
    return 'GCMB';
  }
  if (city.district === 'Gampaha') return 'GAM';
  if (city.district && NORTH_EAST.includes(city.district)) return 'NE';
  return 'OUT';
}

async function main(): Promise<void> {
  const country = await prisma.country.findUniqueOrThrow({ where: { iso2: 'LK' } });

  // ── Zones ──────────────────────────────────────────────────────────────
  for (const z of ZONES) {
    const byId = await prisma.zone.findUnique({ where: { id: z.id } });
    if (byId) await prisma.zone.update({ where: { id: z.id }, data: { code: z.code, name: z.name, countryId: country.id } });
    else await prisma.zone.upsert({ where: { companyId_countryId_code: { companyId: 1, countryId: country.id, code: z.code } }, update: { name: z.name }, create: { companyId: 1, countryId: country.id, code: z.code, name: z.name } });
  }
  const zones = await prisma.zone.findMany({ where: { companyId: 1, countryId: country.id } });
  const zoneId = (code: string) => zones.find((z) => z.code === code)!.id;

  const cities = await prisma.city.findMany({ where: { countryId: country.id }, select: { id: true, name: true, district: true, postalPrefix: true } });
  const counts: Record<string, number> = {};
  for (const c of cities) {
    const code = zoneOf(c); counts[code] = (counts[code] ?? 0) + 1;
    await prisma.city.update({ where: { id: c.id }, data: { zoneId: zoneId(code) } });
  }
  console.log('  zones:', ZONES.map((z) => `${z.code} ${counts[z.code] ?? 0}`).join(' · '));

  // ── Weight slabs ───────────────────────────────────────────────────────
  // The old 2–5 kg and 5–10 kg slabs are narrowed in place (ids kept) and the
  // missing 1-kg steps created.
  const existing = await prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: { sort: 'asc' } });
  const narrow: Record<string, { fromGrams: number; toGrams: number }> = { '2001-5000': { fromGrams: 2001, toGrams: 3000 }, '5001-10000': { fromGrams: 5001, toGrams: 6000 } };
  for (const s of existing) {
    const n = narrow[`${s.fromGrams}-${s.toGrams}`];
    if (n) await prisma.weightSlab.update({ where: { id: s.id }, data: { ...n, label: SLABS.find((x) => x.fromGrams === n.fromGrams)!.label } });
  }
  for (const [i, s] of SLABS.entries()) {
    await prisma.weightSlab.upsert({
      where: { companyId_fromGrams_toGrams: { companyId: 1, fromGrams: s.fromGrams, toGrams: s.toGrams } },
      update: { label: s.label, sort: i + 1 },
      create: { companyId: 1, fromGrams: s.fromGrams, toGrams: s.toGrams, label: s.label, sort: i + 1 },
    });
  }
  const slabs = await prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: { sort: 'asc' } });
  console.log(`  weight slabs: ${slabs.map((s) => s.label).join(', ')}`);

  // ── Revenue share: half of (sell − DEX cost) goes to the seller ────────
  const shared = await prisma.pricingPlan.updateMany({ where: { companyId: 1 }, data: { spreadSellerShareBp: 5000 } });
  console.log(`  revenue share: 50% of the spread to the seller on ${shared.count} plan(s)`);

  // ── Return fee ─────────────────────────────────────────────────────────
  const ret = await prisma.feeRule.findFirst({ where: { companyId: 1, feeType: 'RETURN', planId: null, sellerId: null, courierId: null, isActive: true } });
  if (ret) await prisma.feeRule.update({ where: { id: ret.id }, data: { mode: 'FLAT', flatMinor: RETURN_FEE, percentBp: 0, courierCostMinor: RETURN_COURIER_COST } });
  else await prisma.feeRule.create({ data: { companyId: 1, feeType: 'RETURN', mode: 'FLAT', flatMinor: RETURN_FEE, percentBp: 0, courierCostMinor: RETURN_COURIER_COST, specificity: 0, isActive: true } });
  console.log(`  return fee: seller pays Rs. ${Number(RETURN_FEE) / 100}, carrier charges us Rs. ${Number(RETURN_COURIER_COST) / 100}`);

  // ── Rate cards ─────────────────────────────────────────────────────────
  const couriers = await prisma.courier.findMany({ where: { companyId: 1, archivedAt: null, slug: { in: ['daraz-express', 'local-express'] } } });
  for (const courier of couriers) {
    // One card per carrier for every plan (planId null): the price list is the same for everyone.
    const name = `${courier.name} — 2026 tariff`;
    const open = await prisma.rateCard.findMany({ where: { courierId: courier.id, status: { not: 'ARCHIVED' } }, orderBy: { version: 'desc' } });
    // Prefer the card that already carries this tariff, then a published one, then any draft.
    let card = open.find((c) => c.name === name) ?? open.find((c) => c.status === 'PUBLISHED') ?? open[0] ?? null;
    if (card) card = await prisma.rateCard.update({ where: { id: card.id }, data: { name, planId: null, status: 'PUBLISHED', effectiveFrom: new Date(), publishedAt: new Date() } });
    else card = await prisma.rateCard.create({ data: { companyId: 1, courierId: courier.id, planId: null, version: 1, name, currency: 'LKR', status: 'PUBLISHED', effectiveFrom: new Date(), publishedAt: new Date() } });
    // Every other open card of this carrier is archived with its rules retired,
    // so an old plan-pinned card cannot outrank the tariff by specificity.
    for (const other of open.filter((c) => c.id !== card!.id)) {
      await prisma.pricingRule.updateMany({ where: { rateCardId: other.id, isActive: true }, data: { isActive: false, effectiveTo: new Date() } });
      await prisma.rateCard.update({ where: { id: other.id }, data: { status: 'ARCHIVED', effectiveTo: new Date() } });
      console.log(`  ${courier.name}: archived older card #${other.id} "${other.name}"`);
    }
    // Anything else on the card (older grid cells, seller-pinned rules) is retired, never deleted.
    const retired = await prisma.pricingRule.updateMany({ where: { rateCardId: card.id, isActive: true }, data: { isActive: false, effectiveTo: new Date() } });
    let cells = 0;
    for (const z of ZONES) {
      for (const s of slabs) {
        const kg = BigInt(kgIncluded(s));
        const wide = s.toGrams - s.fromGrams + 1 > 1000;
        await prisma.pricingRule.create({
          data: {
            companyId: 1, rateCardId: card.id, planId: null, sellerId: null, branchId: null, courierServiceId: null, countryId: null,
            zoneId: zoneId(z.code), weightSlabId: s.id,
            baseMinor: z.cost + COST_PER_KG * (kg - 1n), perUnitMinor: COST_PER_KG, unitGrams: 1000,
            includedGrams: wide ? Number(kg) * 1000 : null,
            sellBaseMinor: z.sell + SELL_PER_KG * (kg - 1n), sellPerUnitMinor: SELL_PER_KG,
            fuelSurchargeBp: 0, remoteAreaMinor: 0n, currency: 'LKR', isActive: true, effectiveFrom: new Date(),
            specificity: computeSpecificity({ sellerId: null, branchId: null, courierServiceId: null, zoneId: zoneId(z.code), countryId: null, weightSlabId: s.id, planId: null }),
          },
        });
        cells += 1;
      }
    }
    console.log(`  ${courier.name}: card #${card.id} "${name}" published — ${cells} cells (${retired.count} older rules retired)`);
  }
  // Other draft cards created by hand are left alone.
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
