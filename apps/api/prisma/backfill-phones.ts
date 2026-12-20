/**
 * One shape for every stored phone number.
 *
 * The platform has always accepted a number as typed, so the same person is on
 * file as `0771234567`, `771234567` and `940771234567` depending on who entered
 * them and when. Everything that looks a number up — support dialling from the
 * admin screens, a CSV export, SMS, the WhatsApp bridge, the one-row-per-sender
 * rule — has to compensate, and anything that forgets to silently finds nothing.
 * `canonicalPhone` is now applied on write (see `withCanonicalPhones` in
 * orders.service.ts), so this is the one-off catch-up for the rows written
 * before that.
 *
 * Two tables are keyed on the phone — `recipients` on (companyId, phone) and
 * `customers` on (companyId, sellerId, phone) — so normalising can collide with
 * a row that already holds the canonical form. A collision is the same party
 * twice, and is resolved by merging: orders and addresses move to the survivor,
 * blank fields are filled from the loser, and the loser is deleted. That is a
 * change to business records, so nothing is written without `--apply`.
 *
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/backfill-phones.ts
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/backfill-phones.ts --apply
 *
 * Out of scope, deliberately: `users.phone` (unique on (companyId, phone), and a
 * merge there would mean merging logins, sessions and grants — a different
 * decision) and `sellers.phone`. Audit those before touching them.
 */
import { PrismaClient } from '@prisma/client';
import { canonicalPhone } from '../src/common/phone.js';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

/** Never print a customer's number in full, not even here. */
const mask = (p: string) => (p.replace(/[^\d]/g, '').length >= 7 ? `${p.slice(0, 3)}•••${p.slice(-4)}` : '•••');

interface Plan { table: string; id: string; from: string; to: string; action: 'update' | 'merge'; into?: string }

async function main(): Promise<void> {
  const plans: Plan[] = [];

  // ── Plain columns: no uniqueness, so a normalise in place is all it is ────
  for (const table of ['addresses', 'pickupLocations', 'orderDrafts'] as const) {
    const rows = table === 'addresses'
      ? (await prisma.address.findMany({ where: { contactPhone: { not: null } }, select: { id: true, contactPhone: true } }))
        .map((r) => ({ id: r.id.toString(), phone: r.contactPhone! }))
      : table === 'pickupLocations'
        ? (await prisma.pickupLocation.findMany({ where: { contactPhone: { not: null } }, select: { id: true, contactPhone: true } }))
          .map((r) => ({ id: r.id.toString(), phone: r.contactPhone! }))
        : (await prisma.orderDraft.findMany({ select: { id: true, recipientPhone: true } }))
          .map((r) => ({ id: r.id.toString(), phone: r.recipientPhone }));
    for (const row of rows) {
      const canonical = canonicalPhone(row.phone);
      if (canonical && canonical !== row.phone) plans.push({ table, id: row.id, from: row.phone, to: canonical, action: 'update' });
    }
  }

  // ── Keyed columns: a normalise can collide, and a collision is a merge ────
  const recipients = await prisma.recipient.findMany({ select: { id: true, phone: true, name: true, email: true, userId: true } });
  const byCanonical = new Map<string, typeof recipients>();
  for (const r of recipients) {
    const canonical = canonicalPhone(r.phone);
    if (!canonical) continue;
    byCanonical.set(canonical, [...(byCanonical.get(canonical) ?? []), r]);
  }
  for (const [canonical, group] of byCanonical) {
    const dirty = group.filter((r) => r.phone !== canonical);
    if (dirty.length === 0) continue;
    if (group.length === 1) {
      plans.push({ table: 'recipients', id: group[0]!.id.toString(), from: group[0]!.phone, to: canonical, action: 'update' });
      continue;
    }
    // Survivor: a registered row first (it is attached to a login), then the
    // one already canonical, then the oldest.
    const survivor = group.find((r) => r.userId != null) ?? group.find((r) => r.phone === canonical) ?? group[0]!;
    for (const loser of group.filter((r) => r.id !== survivor.id)) {
      plans.push({ table: 'recipients', id: loser.id.toString(), from: loser.phone, to: canonical, action: 'merge', into: survivor.id.toString() });
    }
    if (survivor.phone !== canonical) {
      plans.push({ table: 'recipients', id: survivor.id.toString(), from: survivor.phone, to: canonical, action: 'update' });
    }
  }

  const customers = await prisma.customer.findMany({ select: { id: true, sellerId: true, phone: true, name: true, email: true, nic: true, addressLine1: true, cityId: true } });
  const bySellerCanonical = new Map<string, typeof customers>();
  for (const c of customers) {
    const canonical = canonicalPhone(c.phone);
    if (!canonical) continue;
    const key = `${c.sellerId}:${canonical}`;
    bySellerCanonical.set(key, [...(bySellerCanonical.get(key) ?? []), c]);
  }
  for (const [key, group] of bySellerCanonical) {
    const canonical = key.split(':')[1]!;
    if (group.every((c) => c.phone === canonical)) continue;
    if (group.length === 1) {
      plans.push({ table: 'customers', id: group[0]!.id.toString(), from: group[0]!.phone, to: canonical, action: 'update' });
      continue;
    }
    const survivor = group.find((c) => c.phone === canonical) ?? group[0]!;
    for (const loser of group.filter((c) => c.id !== survivor.id)) {
      plans.push({ table: 'customers', id: loser.id.toString(), from: loser.phone, to: canonical, action: 'merge', into: survivor.id.toString() });
    }
    if (survivor.phone !== canonical) {
      plans.push({ table: 'customers', id: survivor.id.toString(), from: survivor.phone, to: canonical, action: 'update' });
    }
  }

  console.log(`${APPLY ? 'Applying' : 'Dry run —'} ${plans.length} change(s)\n`);
  for (const p of plans) {
    console.log(p.action === 'merge'
      ? `  merge  ${p.table} #${p.id} (${mask(p.from)}) → #${p.into} (${mask(p.to)})`
      : `  update ${p.table} #${p.id} ${mask(p.from)} → ${mask(p.to)}`);
  }
  if (!APPLY) {
    console.log('\nNothing written. Re-run with --apply to make these changes.');
    return;
  }

  await prisma.$transaction(async (tx) => {
    // Merges first: the survivor's phone is normalised afterwards, so the
    // unique index is never asked to hold two rows with the same number.
    for (const p of plans.filter((x) => x.action === 'merge')) {
      if (p.table === 'recipients') {
        const loserId = BigInt(p.id); const survivorId = BigInt(p.into!);
        const [loser, survivor] = await Promise.all([
          tx.recipient.findUniqueOrThrow({ where: { id: loserId } }),
          tx.recipient.findUniqueOrThrow({ where: { id: survivorId } }),
        ]);
        await tx.order.updateMany({ where: { recipientId: loserId }, data: { recipientId: survivorId } });
        await tx.address.updateMany({ where: { recipientId: loserId }, data: { recipientId: survivorId } });
        await tx.recipient.update({
          where: { id: survivorId },
          data: {
            name: survivor.name ?? loser.name,
            email: survivor.email ?? loser.email,
            blockedAt: survivor.blockedAt ?? loser.blockedAt,
          },
        });
        await tx.recipient.delete({ where: { id: loserId } });
      } else {
        const loserId = BigInt(p.id); const survivorId = BigInt(p.into!);
        const [loser, survivor] = await Promise.all([
          tx.customer.findUniqueOrThrow({ where: { id: loserId } }),
          tx.customer.findUniqueOrThrow({ where: { id: survivorId } }),
        ]);
        await tx.order.updateMany({ where: { customerId: loserId }, data: { customerId: survivorId } });
        await tx.customer.update({
          where: { id: survivorId },
          data: {
            email: survivor.email ?? loser.email,
            nic: survivor.nic ?? loser.nic,
            addressLine1: survivor.addressLine1 ?? loser.addressLine1,
            cityId: survivor.cityId ?? loser.cityId,
            blockedAt: survivor.blockedAt ?? loser.blockedAt,
          },
        });
        await tx.customer.delete({ where: { id: loserId } });
      }
    }
    for (const p of plans.filter((x) => x.action === 'update')) {
      const id = BigInt(p.id);
      if (p.table === 'addresses') await tx.address.update({ where: { id }, data: { contactPhone: p.to } });
      else if (p.table === 'pickupLocations') await tx.pickupLocation.update({ where: { id }, data: { contactPhone: p.to } });
      else if (p.table === 'orderDrafts') await tx.orderDraft.update({ where: { id }, data: { recipientPhone: p.to } });
      else if (p.table === 'recipients') await tx.recipient.update({ where: { id }, data: { phone: p.to } });
      else if (p.table === 'customers') await tx.customer.update({ where: { id }, data: { phone: p.to } });
    }
  });
  console.log('\nDone.');
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => void prisma.$disconnect());
