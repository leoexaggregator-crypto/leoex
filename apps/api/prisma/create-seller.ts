/**
 * Creates a seller with a branch, pickup location and an owner login.
 * Used to bootstrap the first real merchant (and to smoke-test the order path).
 *
 *   npx tsx prisma/create-seller.ts "<business>" "<owner>" <email> <phone> [cityName] [--password=<pw>]
 *
 * Without --password a strong random one is generated and printed once.
 */
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../src/modules/identity/password.js';
import { SYSTEM_ROLES } from '@avc/shared-types';

try { process.loadEnvFile(new URL('../.env', import.meta.url).pathname); } catch { /* noop */ }
const prisma = new PrismaClient();

const gen = () => {
  const a = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(randomBytes(20), (b) => a[b % a.length]).join('');
};

async function main(): Promise<void> {
  const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
  const [business, owner, email, phone, cityName = 'Colombo'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const chosen = flags.find((f) => f.startsWith('--password='))?.slice('--password='.length);
  if (!business || !owner || !email || !phone) {
    console.error('Usage: tsx prisma/create-seller.ts "<business>" "<owner>" <email> <phone> [city]');
    process.exit(1);
  }

  const city = await prisma.city.findFirst({ where: { name: cityName, isActive: true } });
  if (!city) { console.error(`City "${cityName}" not found`); process.exit(1); }

  const plan = await prisma.pricingPlan.findFirst({ where: { companyId: 1, isDefault: true } });
  if (!plan) { console.error('No default pricing plan — run the seed'); process.exit(1); }

  const password = chosen || gen();
  if (chosen && chosen.length < 10) console.error('Warning: password is shorter than the 10-character policy the portal enforces on changes.');

  const result = await prisma.$transaction(async (tx) => {
    const seller = await tx.seller.create({
      data: {
        companyId: 1, businessName: business, ownerName: owner,
        phone, email: email.toLowerCase(),
        // Approved immediately: this script is the manual approval.
        status: 'APPROVED', approvedAt: new Date(),
        codMode: 'COD_INCLUSIVE', settlementCycle: 'WEEKLY',
        currency: 'LKR', selectionStrategy: 'MANUAL',
      },
    });

    await tx.sellerPricing.create({
      data: { sellerId: seller.id, planId: plan.id, effectiveFrom: new Date() },
    });

    const address = await tx.address.create({
      data: {
        companyId: 1, line1: `${business} — main office`,
        cityId: city.id, cityName: city.name, district: city.district,
        countryId: city.countryId, contactName: owner, contactPhone: phone,
      },
    });

    const branch = await tx.branch.create({
      data: {
        companyId: 1, sellerId: seller.id, name: `${city.name} Branch`,
        code: 'MAIN', phone, addressId: address.id, isActive: true,
      },
    });

    await tx.pickupLocation.create({
      data: {
        branchId: branch.id, label: 'Main pickup', addressId: address.id,
        contactName: owner, contactPhone: phone, isActive: true,
      },
    });

    const user = await tx.user.create({
      data: {
        companyId: 1, type: 'SELLER_USER', status: 'ACTIVE', name: owner,
        email: email.toLowerCase(), phone, passwordHash: await hashPassword(password),
      },
    });

    const role = await tx.role.findUniqueOrThrow({
      where: { companyId_slug: { companyId: 1, slug: SYSTEM_ROLES.SELLER_OWNER } },
    });

    await tx.userRole.create({
      data: { userId: user.id, roleId: role.id, scopeType: 'SELLER', scopeId: BigInt(seller.id) },
    });
    await tx.branchStaff.create({
      data: { branchId: branch.id, userId: user.id, roleId: role.id, isActive: true },
    });

    return { seller, branch, user };
  });

  console.log(JSON.stringify({
    seller_id: result.seller.id,
    branch_id: result.branch.id,
    user_id: result.user.id.toString(),
    email: email.toLowerCase(),
    password,
    city_id: city.id,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
