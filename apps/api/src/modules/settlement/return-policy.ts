import type { OutboundLegBilling } from '../ledger/ledger.js';

/**
 * Who carries the outbound freight on a parcel that went out and came back.
 *
 * The carrier flew the parcel and will bill us for it whether or not it was
 * accepted at the door, so the only real question is which side of our own
 * book absorbs that. One setting, read in two places — the ledger posting on
 * the return and the seller's statement — because if those two ever answered
 * it differently the seller's balance would stop tying to the ledger and
 * nobody could say which number was right.
 *
 *   FULL         — the seller owes the whole delivery charge.
 *   FREIGHT_ONLY — the seller owes what the carrier charged; we take no margin
 *                  on a delivery that did not happen. The default.
 *   NONE         — the platform absorbs it, as for a carrier-at-fault return.
 */
export const OUTBOUND_LEG_BILLING_KEY = 'returns.outboundLegBilling';

export const DEFAULT_OUTBOUND_LEG_BILLING: OutboundLegBilling = 'FREIGHT_ONLY';

/**
 * An unrecognised or missing value falls back to the default rather than to
 * NONE — "nobody pays" is how a carrier's bill quietly leaves the books.
 */
export function parseOutboundLegBilling(value: unknown): OutboundLegBilling {
  const v = String(value ?? '').replace(/"/g, '').trim().toUpperCase();
  return v === 'FULL' || v === 'NONE' ? v : DEFAULT_OUTBOUND_LEG_BILLING;
}

/**
 * The slice of a parcel's charge lines the seller is billed when it never arrived.
 *
 * FULL is the whole charge *less the seller's own margin*: billing a shop for
 * its own share of a delivery that never happened is money it would pay to
 * itself, and the ledger (postUndeliveredLeg) posts only freight + platform.
 */
export function outboundOwedBySeller(
  billing: OutboundLegBilling,
  freightMinor: bigint,
  customerChargeMinor: bigint,
  sellerMarginMinor = 0n,
): bigint {
  switch (billing) {
    case 'FULL': return customerChargeMinor - sellerMarginMinor;
    case 'NONE': return 0n;
    default: return freightMinor;
  }
}

/** Minimal shape of the Prisma client this reader needs. */
export interface SettingReader {
  systemSetting: {
    findUnique(args: { where: { companyId_key: { companyId: number; key: string } }; select: { value: true } }):
      Promise<{ value: unknown } | null>;
  };
}

export async function readOutboundLegBilling(prisma: SettingReader): Promise<OutboundLegBilling> {
  const row = await prisma.systemSetting.findUnique({
    where: { companyId_key: { companyId: 1, key: OUTBOUND_LEG_BILLING_KEY } },
    select: { value: true },
  });
  return parseOutboundLegBilling(row?.value);
}

/** The fields of a RETURN fee rule that decide whether it applies. */
export interface ReturnRuleCandidate {
  readonly sellerId: number | null;
  readonly planId: number | null;
  readonly courierId: number | null;
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
}

/**
 * The RETURN fee rule for one returned parcel.
 *
 * Every pinned dimension must match — seller, plan and carrier. A rule pinned
 * to DEX must never be charged on another carrier's return, which is what
 * happened while the carrier was left out of the match. The most specific
 * rule wins (seller over carrier over plan), then the newest.
 */
export function pickReturnRule<T extends ReturnRuleCandidate>(
  rules: readonly T[], ctx: { sellerId: number; planId: number | null; courierId: number | null; at?: Date },
): T | null {
  const at = (ctx.at ?? new Date()).getTime();
  const score = (f: T) => (f.sellerId != null ? 64 : 0) + (f.courierId != null ? 8 : 0) + (f.planId != null ? 1 : 0);
  return rules
    .filter((f) => f.effectiveFrom.getTime() <= at && (!f.effectiveTo || f.effectiveTo.getTime() > at))
    .filter((f) => (f.sellerId == null || f.sellerId === ctx.sellerId)
      && (f.planId == null || f.planId === ctx.planId)
      && (f.courierId == null || f.courierId === ctx.courierId))
    .sort((a, b) => score(b) - score(a) || b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null;
}
