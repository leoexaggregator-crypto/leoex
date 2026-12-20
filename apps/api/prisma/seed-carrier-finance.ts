/**
 * Adds the settings this change set introduced, without dragging the whole
 * seed along.
 *
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/seed-carrier-finance.ts
 *
 * Idempotent, and deliberately does not overwrite a value someone has already
 * chosen — only the description is refreshed, so the explanation on the
 * settings screen stays current while the decision stays theirs.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const SETTINGS = [
  {
    key: 'carriers.dex.externalSellerId',
    value: 'LEOEX',
    valueType: 'string',
    description:
      'Our single shipper account at Daraz Express. LEOEX hands DEX parcels on behalf of many shops, but to DEX it is one shipper with many collection points — so this is one value for the whole platform, agreed with DEX at onboarding, and it must match theirs exactly or every booking is attributed to nobody.',
  },
  {
    key: 'carriers.dex.partnerName',
    value: 'LEOEX',
    valueType: 'string',
    description: 'Our business name, sent to DEX as the drop-shipping origin partner.',
  },
  {
    key: 'carriers.dex.platformName',
    value: 'LEOEX',
    valueType: 'string',
    description:
      'The platform identifier Daraz assigns us. Daraz gives this value — do not invent one; set it to whatever DEX confirms at onboarding.',
  },
  {
    key: 'carriers.dex.solutionCodes',
    value: '',
    valueType: 'string',
    description:
      'Comma-separated Daraz solution codes, required when registering a collection point. Daraz publishes the usable values; ask DEX support. Empty until they tell us.',
  },
  {
    key: 'carriers.dex.crmId',
    value: 'L1000002TR',
    valueType: 'string',
    description:
      'Our customer account number in Daraz Express\'s own CRM, given by DEX. No API call carries it — it is the account on their side that our external seller id must be linked to, and the number their support asks for. Change it only if DEX issues a different one.',
  },
  {
    key: 'returns.outboundLegBilling',
    value: 'FREIGHT_ONLY',
    valueType: 'string',
    description:
      'Who pays the outbound freight on a parcel that came back: FREIGHT_ONLY (seller covers what the carrier charged — the default), FULL (seller owes the whole delivery charge) or NONE (the platform absorbs it). The carrier is owed it either way; this only decides which side of our book carries it. A carrier-at-fault return is never billed to the seller whatever this says.',
  },
];

async function main() {
  for (const s of SETTINGS) {
    const existing = await prisma.systemSetting.findUnique({
      where: { companyId_key: { companyId: 1, key: s.key } },
      select: { value: true },
    });
    await prisma.systemSetting.upsert({
      where: { companyId_key: { companyId: 1, key: s.key } },
      update: { description: s.description, valueType: s.valueType },
      create: { companyId: 1, key: s.key, value: s.value, valueType: s.valueType, description: s.description },
    });
    console.log(existing ? `  = ${s.key} left at ${JSON.stringify(existing.value)}` : `  + ${s.key} = ${s.value}`);
  }

  // A quick statement of where the carrier side of the book currently stands,
  // so running this says something useful rather than nothing.
  const accounts = await prisma.ledgerAccount.findMany({
    where: { companyId: 1, ownerType: 'COURIER', code: 'CARRIER_PAYABLE' },
    select: { id: true, ownerId: true },
  });
  for (const a of accounts) {
    const [dr, cr, courier] = await Promise.all([
      prisma.ledgerEntry.aggregate({ where: { debitAccountId: a.id }, _sum: { amountMinor: true } }),
      prisma.ledgerEntry.aggregate({ where: { creditAccountId: a.id }, _sum: { amountMinor: true } }),
      prisma.courier.findUnique({ where: { id: Number(a.ownerId ?? 0) }, select: { name: true } }),
    ]);
    const owed = (cr._sum.amountMinor ?? 0n) - (dr._sum.amountMinor ?? 0n);
    console.log(`  · owed to ${courier?.name ?? `carrier ${a.ownerId}`}: ${(Number(owed) / 100).toFixed(2)}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
