/**
 * Install-time seed.
 *
 * Everything here is reference data the platform cannot start without:
 * permissions, the six system roles with their default grants, Sri Lankan
 * geography, weight slabs, and one worked pricing plan that reproduces the
 * Rs. 350 / 75 / 50 / 475 example from the architecture specification.
 *
 * Idempotent — safe to re-run on every deploy.
 */
// The Prisma CLI loads .env on its own; a direct `tsx prisma/seed.ts` does not.
// Loading it here means the seed behaves identically however it is invoked.
try {
  process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
} catch {
  // Already exported into the environment, or no file — Prisma reports it.
}

import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, RESTRICTED_PERMISSIONS,
  ROLE_SCOPE, SYSTEM_ROLES,
} from '@avc/shared-types';

const prisma = new PrismaClient();

// Brand-specific values come from the environment rather than being baked in,
// so the same seed installs any deployment. TRACKING_PREFIX in particular is
// permanent per parcel: it is stamped into every tracking number ever issued.
const COMPANY_NAME = process.env.COMPANY_NAME ?? 'LEOEX';
const COMPANY_SLUG = process.env.COMPANY_SLUG ?? 'leoex';
const TRACKING_PREFIX = process.env.TRACKING_PREFIX ?? 'LEO';

/** The 25 administrative districts, with the cities that carry parcel volume. */
const SRI_LANKA: Record<string, string[]> = {
  Colombo: ['Colombo', 'Dehiwala', 'Moratuwa', 'Kotte', 'Maharagama', 'Kolonnawa', 'Homagama', 'Kesbewa'],
  Gampaha: ['Gampaha', 'Negombo', 'Ja-Ela', 'Wattala', 'Kelaniya', 'Minuwangoda', 'Kadawatha', 'Ragama'],
  Kalutara: ['Kalutara', 'Panadura', 'Horana', 'Beruwala', 'Matugama'],
  Kandy: ['Kandy', 'Gampola', 'Peradeniya', 'Katugastota', 'Nawalapitiya'],
  Matale: ['Matale', 'Dambulla', 'Galewela'],
  'Nuwara Eliya': ['Nuwara Eliya', 'Hatton', 'Talawakele'],
  Galle: ['Galle', 'Ambalangoda', 'Hikkaduwa', 'Elpitiya'],
  Matara: ['Matara', 'Weligama', 'Akuressa', 'Dikwella'],
  Hambantota: ['Hambantota', 'Tangalle', 'Tissamaharama', 'Ambalantota'],
  Jaffna: ['Jaffna', 'Chavakachcheri', 'Point Pedro', 'Nallur'],
  Kilinochchi: ['Kilinochchi'],
  Mannar: ['Mannar'],
  Vavuniya: ['Vavuniya'],
  Mullaitivu: ['Mullaitivu'],
  Batticaloa: ['Batticaloa', 'Kattankudy', 'Eravur'],
  Ampara: ['Ampara', 'Kalmunai', 'Akkaraipattu'],
  Trincomalee: ['Trincomalee', 'Kinniya'],
  Kurunegala: ['Kurunegala', 'Kuliyapitiya', 'Narammala', 'Wariyapola'],
  Puttalam: ['Puttalam', 'Chilaw', 'Wennappuwa'],
  Anuradhapura: ['Anuradhapura', 'Kekirawa', 'Medawachchiya'],
  Polonnaruwa: ['Polonnaruwa', 'Hingurakgoda'],
  Badulla: ['Badulla', 'Bandarawela', 'Haputale', 'Welimada'],
  Monaragala: ['Monaragala', 'Wellawaya', 'Bibile'],
  Ratnapura: ['Ratnapura', 'Embilipitiya', 'Balangoda', 'Pelmadulla'],
  Kegalle: ['Kegalle', 'Mawanella', 'Warakapola'],
};

/** Town centroids (WGS84) for the map on the tracking page. Keyed by city name; names are unique in the seed. */
const CITY_COORDS: Record<string, [number, number]> = {
  'Colombo': [6.9271, 79.8612],
  'Dehiwala': [6.8510, 79.8650],
  'Moratuwa': [6.7730, 79.8816],
  'Kotte': [6.8905, 79.9015],
  'Maharagama': [6.8480, 79.9265],
  'Kolonnawa': [6.9330, 79.8950],
  'Homagama': [6.8440, 80.0025],
  'Kesbewa': [6.7950, 79.9400],
  'Gampaha': [7.0917, 79.9999],
  'Negombo': [7.2083, 79.8358],
  'Ja-Ela': [7.0744, 79.8919],
  'Wattala': [6.9890, 79.8915],
  'Kelaniya': [6.9553, 79.9220],
  'Minuwangoda': [7.1720, 79.9500],
  'Kadawatha': [7.0000, 79.9500],
  'Ragama': [7.0300, 79.9200],
  'Kalutara': [6.5854, 79.9607],
  'Panadura': [6.7133, 79.9026],
  'Horana': [6.7160, 80.0620],
  'Beruwala': [6.4788, 79.9828],
  'Matugama': [6.5210, 80.1150],
  'Kandy': [7.2906, 80.6337],
  'Gampola': [7.1640, 80.5690],
  'Peradeniya': [7.2590, 80.5970],
  'Katugastota': [7.3220, 80.6220],
  'Nawalapitiya': [7.0540, 80.5330],
  'Matale': [7.4675, 80.6234],
  'Dambulla': [7.8742, 80.6511],
  'Galewela': [7.7580, 80.5670],
  'Nuwara Eliya': [6.9497, 80.7891],
  'Hatton': [6.8916, 80.5953],
  'Talawakele': [6.9370, 80.6590],
  'Galle': [6.0535, 80.2210],
  'Ambalangoda': [6.2355, 80.0538],
  'Hikkaduwa': [6.1395, 80.1063],
  'Elpitiya': [6.2920, 80.1630],
  'Matara': [5.9549, 80.5550],
  'Weligama': [5.9750, 80.4297],
  'Akuressa': [6.1000, 80.4780],
  'Dikwella': [5.9660, 80.6930],
  'Hambantota': [6.1241, 81.1185],
  'Tangalle': [6.0240, 80.7940],
  'Tissamaharama': [6.2800, 81.2880],
  'Ambalantota': [6.1180, 81.0180],
  'Jaffna': [9.6615, 80.0255],
  'Chavakachcheri': [9.6620, 80.1620],
  'Point Pedro': [9.8167, 80.2333],
  'Nallur': [9.6730, 80.0290],
  'Kilinochchi': [9.3803, 80.3770],
  'Mannar': [8.9810, 79.9044],
  'Vavuniya': [8.7514, 80.4971],
  'Mullaitivu': [9.2671, 80.8142],
  'Batticaloa': [7.7310, 81.6747],
  'Kattankudy': [7.6800, 81.7300],
  'Eravur': [7.7800, 81.6100],
  'Ampara': [7.2975, 81.6820],
  'Kalmunai': [7.4167, 81.8167],
  'Akkaraipattu': [7.2167, 81.8500],
  'Trincomalee': [8.5874, 81.2152],
  'Kinniya': [8.4980, 81.1820],
  'Kurunegala': [7.4863, 80.3647],
  'Kuliyapitiya': [7.4690, 80.0430],
  'Narammala': [7.4330, 80.2150],
  'Wariyapola': [7.6170, 80.2500],
  'Puttalam': [8.0362, 79.8283],
  'Chilaw': [7.5758, 79.7953],
  'Wennappuwa': [7.3500, 79.8400],
  'Anuradhapura': [8.3114, 80.4037],
  'Kekirawa': [8.0400, 80.5940],
  'Medawachchiya': [8.5380, 80.4900],
  'Polonnaruwa': [7.9403, 81.0188],
  'Hingurakgoda': [8.0430, 80.9530],
  'Badulla': [6.9934, 81.0550],
  'Bandarawela': [6.8290, 80.9890],
  'Haputale': [6.7680, 80.9590],
  'Welimada': [6.9060, 80.9080],
  'Monaragala': [6.8728, 81.3507],
  'Wellawaya': [6.7360, 81.1030],
  'Bibile': [7.1620, 81.2210],
  'Ratnapura': [6.6828, 80.3992],
  'Embilipitiya': [6.3440, 80.8500],
  'Balangoda': [6.6490, 80.7000],
  'Pelmadulla': [6.6210, 80.5380],
  'Kegalle': [7.2513, 80.3464],
  'Mawanella': [7.2530, 80.4470],
  'Warakapola': [7.2260, 80.1990],
};

/** Zone bands. Delivery cost in Sri Lanka tracks distance from the western hub. */
const ZONE_BY_DISTRICT: Record<string, string> = {
  Colombo: 'Z1', Gampaha: 'Z1', Kalutara: 'Z1',
  Kandy: 'Z2', Matale: 'Z2', Kurunegala: 'Z2', Kegalle: 'Z2', Galle: 'Z2', Puttalam: 'Z2',
  Matara: 'Z3', Hambantota: 'Z3', Ratnapura: 'Z3', Badulla: 'Z3',
  'Nuwara Eliya': 'Z3', Anuradhapura: 'Z3', Polonnaruwa: 'Z3', Monaragala: 'Z3',
  Jaffna: 'Z4', Kilinochchi: 'Z4', Mannar: 'Z4', Vavuniya: 'Z4', Mullaitivu: 'Z4',
  Batticaloa: 'Z4', Ampara: 'Z4', Trincomalee: 'Z4',
};

const ZONES = [
  { code: 'Z1', name: 'Western — Colombo, Gampaha, Kalutara' },
  { code: 'Z2', name: 'Near provinces' },
  { code: 'Z3', name: 'Outstation' },
  { code: 'Z4', name: 'North and East' },
];

/** Base rate per zone for the 0–1 kg slab, in cents. Z2 is the worked example. */
const ZONE_BASE_MINOR: Record<string, bigint> = {
  Z1: 22_000n, Z2: 30_000n, Z3: 38_000n, Z4: 45_000n,
};

const WEIGHT_SLABS = [
  { fromGrams: 0,     toGrams: 500,   label: 'Up to 500 g', sort: 1 },
  { fromGrams: 501,   toGrams: 1000,  label: '500 g – 1 kg', sort: 2 },
  { fromGrams: 1001,  toGrams: 2000,  label: '1 – 2 kg',     sort: 3 },
  { fromGrams: 2001,  toGrams: 5000,  label: '2 – 5 kg',     sort: 4 },
  { fromGrams: 5001,  toGrams: 10000, label: '5 – 10 kg',    sort: 5 },
  { fromGrams: 10001, toGrams: 30000, label: '10 – 30 kg',   sort: 6 },
];

async function seedCompany() {
  return prisma.company.upsert({
    where: { slug: COMPANY_SLUG },
    update: { name: COMPANY_NAME },
    create: { id: 1, name: COMPANY_NAME, slug: COMPANY_SLUG },
  });
}

async function seedPermissions() {
  for (const slug of PERMISSIONS) {
    const [resource, action] = slug.split('.') as [string, string];
    await prisma.permission.upsert({
      where: { slug },
      update: { isRestricted: (RESTRICTED_PERMISSIONS as readonly string[]).includes(slug) },
      create: {
        slug, resource, action,
        isRestricted: (RESTRICTED_PERMISSIONS as readonly string[]).includes(slug),
      },
    });
  }
  console.log(`  permissions: ${PERMISSIONS.length} (${RESTRICTED_PERMISSIONS.length} restricted)`);
}

async function seedRoles() {
  for (const [slug, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const role = await prisma.role.upsert({
      where: { companyId_slug: { companyId: 1, slug } },
      update: {},
      create: {
        companyId: 1,
        slug,
        name: slug.split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' '),
        isSystem: true,
        scopeType: ROLE_SCOPE[slug as keyof typeof ROLE_SCOPE],
      },
    });

    for (const permissionSlug of permissions) {
      const permission = await prisma.permission.findUnique({ where: { slug: permissionSlug } });
      if (!permission) continue;
      // Belt and braces: never write a restricted permission onto a non-super
      // role, even if a future edit to the defaults tries to.
      if (permission.isRestricted && slug !== SYSTEM_ROLES.SUPER_ADMIN) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
    }
    console.log(`  role ${slug}: ${permissions.length} permission(s)`);
  }
}

async function seedGeography() {
  const country = await prisma.country.upsert({
    where: { iso2: 'LK' },
    update: { isActive: true },
    create: {
      iso2: 'LK', iso3: 'LKA', name: 'Sri Lanka', currency: 'LKR', dialCode: '+94',
      weightUnit: 'kg', dimensionUnit: 'cm', timezone: 'Asia/Colombo', isActive: true,
    },
  });

  for (const [code, name] of Object.entries(ZONES.reduce<Record<string, string>>((acc, z) => {
    acc[z.code] = z.name; return acc;
  }, {}))) {
    await prisma.zone.upsert({
      where: { companyId_countryId_code: { companyId: 1, countryId: country.id, code } },
      update: { name },
      create: { companyId: 1, countryId: country.id, code, name },
    });
  }

  let cityCount = 0;
  for (const [district, cities] of Object.entries(SRI_LANKA)) {
    for (const name of cities) {
      const [latitude, longitude] = CITY_COORDS[name] ?? [null, null];
      await prisma.city.upsert({
        where: { countryId_district_name: { countryId: country.id, district, name } },
        update: { latitude, longitude },
        create: { countryId: country.id, district, name, isActive: true, latitude, longitude },
      });
      cityCount += 1;
    }
  }
  console.log(`  geography: 1 country, ${ZONES.length} zones, ${Object.keys(SRI_LANKA).length} districts, ${cityCount} cities`);
  return country;
}

async function seedCurrencies() {
  for (const c of [
    { code: 'LKR', symbol: 'Rs.', minorUnit: 2 },
    { code: 'USD', symbol: '$', minorUnit: 2 },
    { code: 'EUR', symbol: '€', minorUnit: 2 },
    { code: 'GBP', symbol: '£', minorUnit: 2 },
    { code: 'AUD', symbol: 'A$', minorUnit: 2 },
    { code: 'INR', symbol: '₹', minorUnit: 2 },
  ]) {
    await prisma.currency.upsert({ where: { code: c.code }, update: {}, create: c });
  }
  console.log('  currencies: 6');
}

async function seedWeightSlabs() {
  for (const slab of WEIGHT_SLABS) {
    await prisma.weightSlab.upsert({
      where: { companyId_fromGrams_toGrams: { companyId: 1, fromGrams: slab.fromGrams, toGrams: slab.toGrams } },
      update: { label: slab.label, sort: slab.sort },
      create: { companyId: 1, ...slab },
    });
  }
  console.log(`  weight slabs: ${WEIGHT_SLABS.length}`);
}

async function seedPlans() {
  const plans = [
    { code: 'STANDARD',   name: 'Standard',   isDefault: true,  maxSellerMarginMinor: 15_000n, settlementCycle: 'WEEKLY' as const, spreadSellerShareBp: 5000 },
    { code: 'PREMIUM',    name: 'Premium',    isDefault: false, maxSellerMarginMinor: 30_000n, settlementCycle: 'BIWEEKLY' as const, spreadSellerShareBp: 5000 },
    { code: 'ENTERPRISE', name: 'Enterprise', isDefault: false, maxSellerMarginMinor: null,    settlementCycle: 'DAILY' as const, spreadSellerShareBp: 5000 },
  ];
  const created: Record<string, number> = {};
  for (const plan of plans) {
    const row = await prisma.pricingPlan.upsert({
      where: { companyId_code: { companyId: 1, code: plan.code } },
      update: {},
      create: { companyId: 1, ...plan },
    });
    created[plan.code] = row.id;
  }

  // Margin and fee defaults per plan, matching the specification's plan table.
  const marginDefaults = [
    { code: 'STANDARD',   platform: { mode: 'HYBRID' as const, flatMinor: 7_500n, percentBp: 2000 }, codBp: 150 },
    { code: 'PREMIUM',    platform: { mode: 'HYBRID' as const, flatMinor: 6_000n, percentBp: 1500 }, codBp: 100 },
    { code: 'ENTERPRISE', platform: { mode: 'FLAT' as const,   flatMinor: 5_000n, percentBp: 0 },    codBp: 75 },
  ];

  for (const d of marginDefaults) {
    const planId = created[d.code]!;
    const existing = await prisma.marginRule.findFirst({ where: { planId, party: 'PLATFORM' } });
    if (!existing) {
      await prisma.marginRule.create({
        data: {
          companyId: 1, planId, party: 'PLATFORM', mode: d.platform.mode,
          flatMinor: d.platform.flatMinor, percentBp: d.platform.percentBp,
          currency: 'LKR', specificity: 1,
        },
      });
    }
    const existingFee = await prisma.feeRule.findFirst({ where: { planId, feeType: 'COD' } });
    if (!existingFee) {
      await prisma.feeRule.create({
        data: {
          companyId: 1, planId, feeType: 'COD', mode: 'PERCENT',
          percentBp: d.codBp, currency: 'LKR', specificity: 1,
        },
      });
    }
  }
  console.log(`  pricing plans: ${plans.length} with platform margin and COD fee defaults`);
  return created;
}

/**
 * A manual courier with a full zone-by-weight rate card.
 *
 * Seeding a *manual* carrier rather than an API one is deliberate: it proves
 * the platform is operable on day one without a single carrier integration,
 * which is exactly the launch position.
 */
async function seedDemoCourier(countryId: number, planIds: Record<string, number>) {
  const courier = await prisma.courier.upsert({
    where: { companyId_slug: { companyId: 1, slug: 'local-express' } },
    update: {},
    create: {
      companyId: 1, name: `${COMPANY_NAME} Express`, slug: 'local-express',
      integrationType: 'MANUAL', isActive: true, priority: 10, isDefault: true,
      discloseToCustomer: false, environment: 'PRODUCTION',
    },
  });

  const service = await prisma.courierService.upsert({
    where: { courierId_code: { courierId: courier.id, code: 'STD' } },
    update: {},
    create: {
      courierId: courier.id, code: 'STD', name: 'Standard Delivery',
      scope: 'DOMESTIC', transitMinHours: 24, transitMaxHours: 72,
      supportsCod: true, supportsReturn: true, maxWeightGrams: 30_000,
    },
  });

  // Carrier zones mirroring the platform zones.
  for (const z of ZONES) {
    const zone = await prisma.courierZone.upsert({
      where: { courierId_code: { courierId: courier.id, code: z.code } },
      update: {},
      create: { courierId: courier.id, code: z.code, name: z.name, countryId },
    });
    const districts = Object.entries(ZONE_BY_DISTRICT)
      .filter(([, code]) => code === z.code)
      .map(([district]) => district);
    const cities = await prisma.city.findMany({ where: { countryId, district: { in: districts } } });
    for (const city of cities) {
      await prisma.courierZoneCity.upsert({
        where: { courierZoneId_cityId: { courierZoneId: zone.id, cityId: city.id } },
        update: {},
        create: { courierZoneId: zone.id, cityId: city.id },
      });
    }
  }

  // Serviceability: every zone pair is serviceable for a domestic carrier.
  const courierZones = await prisma.courierZone.findMany({ where: { courierId: courier.id } });
  for (const origin of courierZones) {
    for (const dest of courierZones) {
      await prisma.courierServiceability.upsert({
        where: {
          courierServiceId_originZoneId_destZoneId: {
            courierServiceId: service.id, originZoneId: origin.id, destZoneId: dest.id,
          },
        },
        update: {},
        create: {
          courierServiceId: service.id, originZoneId: origin.id, destZoneId: dest.id,
          isServiceable: true, codAllowed: true,
        },
      });
    }
  }

  // Status vocabulary for manual entry, plus a carrier-agnostic fallback set.
  const mappings: { rawCode: string; status: any }[] = [
    { rawCode: 'PU', status: 'PICKED_UP' },
    { rawCode: 'IT', status: 'IN_TRANSIT' },
    { rawCode: 'HUB', status: 'AT_HUB' },
    { rawCode: 'OFD', status: 'OUT_FOR_DELIVERY' },
    { rawCode: 'ATT', status: 'DELIVERY_ATTEMPTED' },
    { rawCode: 'DEL', status: 'DELIVERED' },
    { rawCode: 'RTO', status: 'RETURNING' },
    { rawCode: 'RTD', status: 'RETURNED' },
  ];
  for (const m of mappings) {
    await prisma.courierStatusMap.upsert({
      where: { courierId_rawCode: { courierId: courier.id, rawCode: m.rawCode } },
      update: {},
      create: {
        courierId: courier.id, rawCode: m.rawCode, internalStatus: m.status,
        isTerminal: ['DELIVERED', 'RETURNED'].includes(m.status), priority: 100,
      },
    });
  }

  // Rate card: one rule per (zone, weight slab).
  const rateCard = await prisma.rateCard.upsert({
    where: { courierId_planId_version: { courierId: courier.id, planId: planIds.STANDARD!, version: 1 } },
    update: {},
    create: {
      companyId: 1, courierId: courier.id, planId: planIds.STANDARD!, version: 1,
      name: `${COMPANY_NAME} Express — Standard v1`, currency: 'LKR',
      status: 'PUBLISHED', effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      publishedAt: new Date(),
    },
  });

  const zones = await prisma.zone.findMany({ where: { companyId: 1, countryId } });
  const slabs = await prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: { sort: 'asc' } });
  let ruleCount = 0;

  for (const zone of zones) {
    const base = ZONE_BASE_MINOR[zone.code] ?? 30_000n;
    for (const [index, slab] of slabs.entries()) {
      const existing = await prisma.pricingRule.findFirst({
        where: { rateCardId: rateCard.id, zoneId: zone.id, weightSlabId: slab.id },
      });
      if (existing) continue;
      await prisma.pricingRule.create({
        data: {
          companyId: 1,
          rateCardId: rateCard.id,
          planId: planIds.STANDARD!,
          courierServiceId: service.id,
          zoneId: zone.id,
          weightSlabId: slab.id,
          // Each slab up from the first adds a step to the base.
          baseMinor: base + BigInt(index) * 5_000n,
          perUnitMinor: 5_000n,
          unitGrams: 1000,
          currency: 'LKR',
          // seller(0) + branch(0) + service(16) + zone(8) + country(0) + slab(2) + plan(1)
          specificity: 16 + 8 + 2 + 1,
          effectiveFrom: new Date('2026-01-01T00:00:00Z'),
          isActive: true,
        },
      });
      ruleCount += 1;
    }
  }
  console.log(`  courier: ${COMPANY_NAME} Express (MANUAL), 1 service, ${zones.length} zones, ${mappings.length} status mappings, ${ruleCount} rate rules`);
}

async function seedSettings() {
  const settings: { key: string; value: unknown; valueType: string; isSecret?: boolean; description: string }[] = [
    { key: 'company.name', value: COMPANY_NAME, valueType: 'string', description: 'Displayed on labels, statements and notifications' },
    { key: 'tracking.prefix', value: TRACKING_PREFIX, valueType: 'string', description: 'Leading segment of every tracking number' },
    { key: 'tracking.pad', value: 6, valueType: 'number', description: 'Minimum digits in the sequence segment' },
    { key: 'tracking.checkDigit', value: false, valueType: 'boolean', description: 'Append a mod-11 check digit' },
    { key: 'currency.base', value: 'LKR', valueType: 'string', description: 'Reporting currency' },
    { key: 'timezone', value: 'Asia/Colombo', valueType: 'string', description: 'Platform display timezone' },
    { key: 'tax.bp', value: 0, valueType: 'number', description: 'Tax in basis points applied to the customer charge' },
    { key: 'pricing.minPlatformMarginMinor', value: '2500', valueType: 'string', description: 'Quotes below this margin are refused — the misconfiguration guard' },
    { key: 'quote.ttlSeconds', value: 1800, valueType: 'number', description: 'How long a quoted price stays honourable' },
    { key: 'cod.toleranceMinor', value: '100', valueType: 'string', description: 'Remittance variance absorbed without a dispute' },
    { key: 'cod.exposureLimitMinor', value: '50000000', valueType: 'string', description: 'Per-carrier outstanding COD ceiling before booking is suspended' },
    { key: 'return.feePercentBp', value: 6000, valueType: 'number', description: 'Return fee as a proportion of the outbound charge' },
    { key: 'returns.outboundLegBilling', value: 'FREIGHT_ONLY', valueType: 'string', description: 'Who pays the outbound freight on a parcel that came back: FREIGHT_ONLY (seller covers what the carrier charged — the default), FULL (seller owes the whole delivery charge) or NONE (the platform absorbs it). The carrier is owed it either way; this only decides which side of our book carries it. A carrier-at-fault return is never billed to the seller whatever this says.' },
    { key: 'delivery.maxAttempts', value: 3, valueType: 'number', description: 'Attempts before a shipment becomes a return' },
    { key: 'seller.returnDecisionWindowHours', value: 24, valueType: 'number', description: 'Time a seller has to choose reattempt, correct or return' },
    { key: 'carrier.breaker.failureThreshold', value: 5, valueType: 'number', description: 'Consecutive failures before a carrier is bypassed' },
    { key: 'carrier.breaker.openMs', value: 60000, valueType: 'number', description: 'Cooldown before probing a bypassed carrier' },
    { key: 'maintenance.enabled', value: false, valueType: 'boolean', description: 'Maintenance mode: website, seller portal and both apps show a "we will be back soon" page; only platform staff can sign in and work' },
    { key: 'maintenance.message', value: 'LEOEX is down for scheduled maintenance. We will be back soon — thank you for your patience.', valueType: 'string', description: 'Message shown on the maintenance page' },
    { key: 'maintenance.page', value: 'maintenance', valueType: 'string', description: 'Which page shows while maintenance.enabled is on: maintenance ("We\'ll be back soon") or down ("Server down", sad face + broken-down lorry)' },
    { key: 'apps.customer.update_required', value: false, valueType: 'boolean', description: 'Customer app shows a full-screen "update required" wall with the link while true' },
    { key: 'apps.customer.update_url', value: 'https://leoex.lk/downloads/leoex-customer.apk', valueType: 'string', description: 'Where the customer app "Update now" button goes' },
    { key: 'apps.customer.update_message', value: 'A new version of the LEOEX app is ready. Please update to keep tracking your parcels.', valueType: 'string', description: 'Text on the customer app update wall' },
    { key: 'apps.seller.update_required', value: false, valueType: 'boolean', description: 'Seller app shows a full-screen "update required" wall with the link while true' },
    { key: 'apps.seller.update_url', value: 'https://leoex.lk/downloads/leoex-seller.apk', valueType: 'string', description: 'Where the seller app "Update now" button goes' },
    { key: 'apps.seller.update_message', value: 'A new version of the LEOEX Seller app is ready. Please update to keep booking parcels.', valueType: 'string', description: 'Text on the seller app update wall' },
    { key: 'apps.customer.latest_version', value: '', valueType: 'string', description: 'Override the newest customer app version; empty = newest APK in public/downloads' },
    { key: 'apps.seller.latest_version', value: '', valueType: 'string', description: 'Override the newest seller app version; empty = newest APK in public/downloads' },
    { key: 'apps.staff.update_required', value: false, valueType: 'boolean', description: 'Staff app shows a full-screen "update required" wall with the link while true' },
    { key: 'apps.staff.update_url', value: 'https://leoex.lk/downloads/leoex-staff.apk', valueType: 'string', description: 'Where the staff app "Update now" button goes' },
    { key: 'apps.staff.update_message', value: 'A new version of the LEOEX Staff app is ready. Please update to keep working the queues.', valueType: 'string', description: 'Text on the staff app update wall' },
    { key: 'apps.staff.latest_version', value: '', valueType: 'string', description: 'Override the newest staff app version; empty = newest APK in public/downloads' },
  ];

  for (const s of settings) {
    await prisma.systemSetting.upsert({
      where: { companyId_key: { companyId: 1, key: s.key } },
      update: { description: s.description },
      create: {
        companyId: 1, key: s.key, value: s.value as never,
        valueType: s.valueType, isSecret: s.isSecret ?? false, description: s.description,
      },
    });
  }
  console.log(`  system settings: ${settings.length}`);
}

async function seedLedgerAccounts() {
  const accounts = [
    { code: 'PLATFORM_CASH', type: 'ASSET' as const },
    { code: 'PLATFORM_REVENUE', type: 'INCOME' as const },
    { code: 'COD_VARIANCE', type: 'EXPENSE' as const },
  ];
  for (const a of accounts) {
    const existing = await prisma.ledgerAccount.findFirst({
      where: { companyId: 1, code: a.code, ownerType: null, ownerId: null, currency: 'LKR' },
    });
    if (!existing) {
      await prisma.ledgerAccount.create({
        data: { companyId: 1, code: a.code, type: a.type, currency: 'LKR' },
      });
    }
  }
  console.log(`  ledger accounts: ${accounts.length} platform-level (seller and carrier sub-accounts are created on demand)`);
}

async function seedNotificationRules() {
  const matrix: { event: string; audience: string; channel: any }[] = [
    { event: 'order.created', audience: 'CUSTOMER', channel: 'SMS' },
    { event: 'order.created', audience: 'CUSTOMER', channel: 'PUSH' },
    { event: 'shipment.picked_up', audience: 'CUSTOMER', channel: 'SMS' },
    { event: 'shipment.picked_up', audience: 'SELLER', channel: 'PUSH' },
    { event: 'shipment.in_transit', audience: 'CUSTOMER', channel: 'PUSH' },
    { event: 'shipment.out_for_delivery', audience: 'CUSTOMER', channel: 'SMS' },
    { event: 'shipment.out_for_delivery', audience: 'SELLER', channel: 'PUSH' },
    { event: 'shipment.delivery_attempted', audience: 'CUSTOMER', channel: 'SMS' },
    { event: 'shipment.delivery_attempted', audience: 'SELLER', channel: 'PUSH' },
    { event: 'shipment.delivered', audience: 'CUSTOMER', channel: 'SMS' },
    { event: 'shipment.delivered', audience: 'SELLER', channel: 'PUSH' },
    { event: 'shipment.failed', audience: 'SELLER', channel: 'EMAIL' },
    { event: 'return.initiated', audience: 'SELLER', channel: 'PUSH' },
    { event: 'cod.remitted', audience: 'SELLER', channel: 'PUSH' },
    { event: 'settlement.paid', audience: 'SELLER', channel: 'EMAIL' },
    { event: 'seller.approved', audience: 'SELLER', channel: 'SMS' },
    { event: 'courier.api_down', audience: 'ADMIN', channel: 'EMAIL' },
    { event: 'cod.exposure_breach', audience: 'ADMIN', channel: 'EMAIL' },
  ];
  for (const r of matrix) {
    await prisma.notificationRule.upsert({
      where: { companyId_event_audience_channel: { companyId: 1, event: r.event, audience: r.audience, channel: r.channel } },
      update: {},
      create: { companyId: 1, ...r, isEnabled: true, throttleSeconds: r.channel === 'PUSH' ? 300 : 0 },
    });
  }
  console.log(`  notification rules: ${matrix.length}`);
}

async function main() {
  console.log(`Seeding ${COMPANY_NAME}…\n`);
  await seedCompany();
  await seedPermissions();
  await seedRoles();
  await seedCurrencies();
  const country = await seedGeography();
  await seedWeightSlabs();
  const planIds = await seedPlans();
  await seedDemoCourier(country.id, planIds);
  await seedLedgerAccounts();
  await seedSettings();
  await seedNotificationRules();
  console.log('\nSeed complete.');
  console.log('Next: create the first Super Admin with `npm -w @avc/api run create:admin`.');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
