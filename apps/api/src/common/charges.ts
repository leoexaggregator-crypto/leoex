import type { Prisma } from '@prisma/client';

/**
 * Which charge lines mean what. One place, so the settlement, the ledger and
 * every report agree on the arithmetic:
 *
 *   customer charge  = freight (pass-through to the carrier) + platform margin
 *                      + seller margin + customer fees
 *   platform revenue = every line whose payee is PLATFORM
 *   carrier cost     = every line whose payee is COURIER
 *   platform expense = carrier charges no customer line covers (return legs)
 */
export const FREIGHT_TYPES = ['COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE', 'OVERSIZE_FEE'] as const;
export const CUSTOMER_FEE_TYPES = ['PICKUP_FEE', 'INSURANCE_FEE', 'PACKAGING_FEE', 'REATTEMPT_FEE', 'TAX', 'DISCOUNT'] as const;
/** Everything that makes up the delivery charge the customer (or, prepaid, the seller) pays. */
export const CUSTOMER_CHARGE_TYPES = [...FREIGHT_TYPES, 'PLATFORM_MARGIN', 'SELLER_MARGIN', ...CUSTOMER_FEE_TYPES] as const;
/** Carrier charges the platform absorbs — they reduce profit rather than pass through. */
export const PLATFORM_EXPENSE_TYPES = ['COURIER_RETURN_COST'] as const;

export interface LineLike { readonly type: string; readonly amountMinor: bigint; readonly payer?: string; readonly payee?: string }

/** Sums lines of the given types. Reversals are negative rows, so a plain sum is already the net. */
export const sumTypes = (lines: readonly LineLike[], types: readonly string[]): bigint =>
  lines.filter((l) => types.includes(l.type)).reduce((acc, l) => acc + l.amountMinor, 0n);

export const customerChargeOf = (lines: readonly LineLike[]): bigint => sumTypes(lines, CUSTOMER_CHARGE_TYPES);
export const freightOf = (lines: readonly LineLike[]): bigint => sumTypes(lines, FREIGHT_TYPES);
export const customerFeesOf = (lines: readonly LineLike[]): bigint => sumTypes(lines, CUSTOMER_FEE_TYPES);

/**
 * Reverses every open charge on a shipment (a parcel cancelled before the
 * carrier ever touched it). charge_lines are frozen by trigger, so this
 * writes compensating negative rows rather than deleting anything, and it is
 * idempotent: a line already reversed is skipped.
 */
/**
 * Undoes a `reverseChargeLines` — for a cancelled parcel brought back to life.
 *
 * Nothing is deleted: the lines the latest reversal cancelled are written
 * again as fresh lines, so every report nets back to the original quote and a
 * later cancel can reverse them in turn. A no-op while any charge is still
 * standing, so it cannot double-bill a parcel that was never reversed.
 */
export async function reinstateChargeLines(
  tx: Prisma.TransactionClient, shipmentId: bigint, reason: string,
): Promise<number> {
  const lines = await tx.chargeLine.findMany({ where: { shipmentId }, orderBy: { id: 'asc' } });
  const reversals = lines.filter((l) => l.isReversal && l.reversesId != null);
  const reversedIds = new Set(reversals.map((l) => l.reversesId!.toString()));
  const standing = lines.filter((l) => !l.isReversal && l.amountMinor !== 0n && !reversedIds.has(l.id.toString()));
  if (standing.length > 0 || reversals.length === 0) return 0;
  // The most recent reversal batch: every reversal written after the last
  // ordinary line. Ids, not clocks — a cancel, reopen and cancel inside a few
  // seconds must still reinstate only the newest set.
  const maxReversal = reversals.reduce((a, l) => (l.id > a ? l.id : a), 0n);
  const lastOrdinary = lines.filter((l) => !l.isReversal && l.id < maxReversal).reduce((a, l) => (l.id > a ? l.id : a), 0n);
  const batch = new Set(reversals.filter((l) => l.id > lastOrdinary).map((l) => l.reversesId!.toString()));
  const originals = lines.filter((l) => batch.has(l.id.toString()));
  if (originals.length === 0) return 0;
  await tx.chargeLine.createMany({
    data: originals.map((l) => ({
      shipmentId, type: l.type, amountMinor: l.amountMinor, currency: l.currency,
      payer: l.payer, payee: l.payee, pricingRuleId: l.pricingRuleId,
      description: `${reason} — ${l.description ?? l.type.toLowerCase()}`,
    })),
  });
  return originals.length;
}

export async function reverseChargeLines(
  tx: Prisma.TransactionClient, shipmentId: bigint, reason: string,
): Promise<number> {
  const lines = await tx.chargeLine.findMany({ where: { shipmentId } });
  const reversed = new Set(lines.filter((l) => l.isReversal && l.reversesId != null).map((l) => l.reversesId!.toString()));
  const open = lines.filter((l) => !l.isReversal && l.amountMinor !== 0n && !reversed.has(l.id.toString()));
  if (open.length === 0) return 0;
  await tx.chargeLine.createMany({
    data: open.map((l) => ({
      shipmentId, type: l.type, amountMinor: -l.amountMinor, currency: l.currency,
      payer: l.payer, payee: l.payee, pricingRuleId: l.pricingRuleId,
      description: `${reason} — reverses ${l.description ?? l.type.toLowerCase()}`,
      isReversal: true, reversesId: l.id,
    })),
  });
  return open.length;
}
