/**
 * Loads every Sri Lanka delivery location (2,219 towns / post-office areas
 * across all 25 districts, with postcode and coordinates) into `cities`.
 *
 * Source: data/lk-cities.json — derived from the public
 * madurapa/sri-lanka-provinces-districts-cities dataset (Sri Lanka Post
 * postcode list), de-duplicated on (district, name).
 *
 * Idempotent: existing rows keep their id (addresses reference it) and only
 * gain a postcode / coordinates / platform zone where those were empty; an
 * admin's own zone choice is never overwritten. Every city is then attached
 * to the matching courier zone (Z1–Z4) of every carrier that has those
 * zones, so it can be quoted straight away — a city with no carrier zone is
 * one nobody can ship to.
 *
 *   node --env-file=<api .env> --import tsx prisma/seed-cities-lk.ts
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';

try { process.loadEnvFile(new URL('../.env', import.meta.url).pathname); } catch { /* already in the environment */ }
const prisma = new PrismaClient();

/** District → carrier zone code (Z1–Z4), the same map as seed.ts. */
const ZONE_BY_DISTRICT: Record<string, string> = {
  Colombo: 'Z1', Gampaha: 'Z1', Kalutara: 'Z1',
  Kandy: 'Z2', Matale: 'Z2', Kurunegala: 'Z2', Kegalle: 'Z2', Galle: 'Z2', Puttalam: 'Z2',
  Matara: 'Z3', Hambantota: 'Z3', Ratnapura: 'Z3', Badulla: 'Z3',
  'Nuwara Eliya': 'Z3', Anuradhapura: 'Z3', Polonnaruwa: 'Z3', Monaragala: 'Z3',
  Jaffna: 'Z4', Kilinochchi: 'Z4', Mannar: 'Z4', Vavuniya: 'Z4', Mullaitivu: 'Z4',
  Batticaloa: 'Z4', Ampara: 'Z4', Trincomalee: 'Z4',
};

/**
 * District → *platform* pricing zone code. A separate map because the platform
 * zones are not the carrier's Z1–Z4: looking a city up by the carrier code left
 * every seeded city with no pricing zone, and therefore unquotable. Colombo
 * defaults to Greater Colombo — the CMB (Colombo 1–15) rows are the exception
 * and are set by hand, so an existing choice is never overwritten below.
 */
const PLATFORM_ZONE_BY_DISTRICT: Record<string, string> = {
  Colombo: 'GCMB', Gampaha: 'GAM',
  Jaffna: 'NE', Kilinochchi: 'NE', Mannar: 'NE', Vavuniya: 'NE', Mullaitivu: 'NE',
  Batticaloa: 'NE', Ampara: 'NE', Trincomalee: 'NE',
};
/** Everywhere else is Outstation. */
const OUTSTATION = 'OUT';

interface Row { district: string; name: string; postcode: string | null; lat: number | null; lng: number | null }

async function main(): Promise<void> {
  const rows = JSON.parse(readFileSync(new URL('./data/lk-cities.json', import.meta.url), 'utf8')) as Row[];
  const country = await prisma.country.findUnique({ where: { iso2: 'LK' } });
  if (!country) throw new Error('Sri Lanka is not seeded — run the main seed first');
  const zones = await prisma.zone.findMany({ where: { companyId: 1, countryId: country.id } });
  const zoneId = (district: string) =>
    zones.find((z) => z.code === (PLATFORM_ZONE_BY_DISTRICT[district] ?? OUTSTATION))?.id ?? null;

  let created = 0; let updated = 0;
  for (const r of rows) {
    const existing = await prisma.city.findUnique({ where: { countryId_district_name: { countryId: country.id, district: r.district, name: r.name } } });
    if (existing) {
      await prisma.city.update({
        where: { id: existing.id },
        data: {
          postalPrefix: existing.postalPrefix ?? r.postcode ?? undefined,
          latitude: existing.latitude ?? r.lat ?? undefined,
          longitude: existing.longitude ?? r.lng ?? undefined,
          zoneId: existing.zoneId ?? zoneId(r.district) ?? undefined,
        },
      });
      updated += 1;
    } else {
      await prisma.city.create({
        data: { countryId: country.id, district: r.district, name: r.name, postalPrefix: r.postcode, latitude: r.lat, longitude: r.lng, zoneId: zoneId(r.district), isActive: true },
      });
      created += 1;
    }
  }
  console.log(`  cities: ${created} created, ${updated} already present (postcode/coords/zone filled where empty)`);

  // Carrier zones: every carrier that mirrors the platform zones gets every
  // city of those districts, so quotes work for all of them at once.
  const courierZones = await prisma.courierZone.findMany({ where: { countryId: country.id, code: { in: ['Z1', 'Z2', 'Z3', 'Z4'] } }, include: { courier: { select: { name: true } } } });
  const cities = await prisma.city.findMany({ where: { countryId: country.id }, select: { id: true, district: true } });
  let links = 0;
  for (const cz of courierZones) {
    const districts = Object.entries(ZONE_BY_DISTRICT).filter(([, code]) => code === cz.code).map(([d]) => d);
    const ids = cities.filter((c) => c.district && districts.includes(c.district)).map((c) => c.id);
    const have = new Set((await prisma.courierZoneCity.findMany({ where: { courierZoneId: cz.id }, select: { cityId: true } })).map((x) => x.cityId));
    const missing = ids.filter((id) => !have.has(id));
    if (missing.length) await prisma.courierZoneCity.createMany({ data: missing.map((cityId) => ({ courierZoneId: cz.id, cityId })), skipDuplicates: true });
    links += missing.length;
    console.log(`  ${cz.courier.name} ${cz.code}: +${missing.length} cities (${ids.length} total)`);
  }
  console.log(`  carrier-zone links added: ${links}`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
