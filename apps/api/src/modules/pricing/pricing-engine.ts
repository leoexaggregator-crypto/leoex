import {
  add, clamp, max as maxMoney, money, multiply, percentOf, sum, toDecimalString,
  type Money,
} from '@avc/money';
import type { ChargeType, MarginMode, Party } from '@avc/shared-types';
import { computeSpecificity, explainSpecificity, type SpecificityInput } from './specificity.js';

/**
 * The pricing and margin engine.
 *
 * Pure by design: it takes the candidate rules as arguments and returns a
 * fully explained quote. No database, no clock, no configuration lookups —
 * which is what makes it exhaustively testable and makes the rate simulator's
 * output identical to what a real quote would produce.
 */

export interface RateContext {
  readonly sellerId: number;
  readonly branchId?: number | null;
  readonly planId?: number | null;
  /** The carrier behind the service — margin and fee rules may be scoped to it. */
  readonly courierId?: number | null;
  readonly courierServiceId: number;
  readonly zoneId?: number | null;
  readonly countryId?: number | null;
  readonly weightSlabId?: number | null;
  readonly weightGrams: number;
  readonly declaredValueMinor: bigint;
  readonly codAmountMinor: bigint;
  readonly currency: string;
  readonly at: Date;
}

export interface PricingRuleRow extends SpecificityInput {
  readonly id: bigint | number;
  readonly baseMinor: bigint;
  readonly perUnitMinor: bigint;
  readonly unitGrams: number;
  /** Weight the base covers; per-unit beyond it. Null = the slab's upper bound. */
  readonly includedGrams?: number | null;
  /** Price-list sell price for this cell; when set, platform margin = sell − courier cost. */
  readonly sellBaseMinor?: bigint | null;
  readonly sellPerUnitMinor?: bigint | null;
  readonly fuelSurchargeBp: number;
  readonly remoteAreaMinor: bigint;
  readonly currency: string;
  readonly specificity?: number;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date | null;
  readonly isActive: boolean;
  /** Slab bounds, used to size the "additional weight" calculation. */
  readonly slabToGrams?: number | null;
}

export interface MarginRuleRow {
  readonly id: bigint | number;
  readonly party: Party;
  readonly mode: MarginMode;
  readonly flatMinor: bigint;
  readonly percentBp: number;
  readonly minMinor?: bigint | null;
  readonly maxMinor?: bigint | null;
  readonly slabs?: readonly { readonly uptoMinor: bigint; readonly flatMinor: bigint }[] | null;
  readonly currency: string;
  readonly specificity?: number;
  readonly planId?: number | null;
  readonly sellerId?: number | null;
  readonly courierId?: number | null;
  readonly countryId?: number | null;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date | null;
  readonly isActive: boolean;
}

export interface FeeRuleRow {
  readonly id: bigint | number;
  readonly feeType: 'COD' | 'RETURN' | 'PICKUP' | 'INSURANCE' | 'PACKAGING' | 'FUEL' | 'REATTEMPT';
  readonly mode: MarginMode;
  readonly flatMinor: bigint;
  readonly percentBp: number;
  readonly minMinor?: bigint | null;
  readonly maxMinor?: bigint | null;
  readonly currency: string;
  readonly specificity?: number;
  readonly planId?: number | null;
  readonly sellerId?: number | null;
  readonly courierId?: number | null;
  readonly countryId?: number | null;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date | null;
  readonly isActive: boolean;
}

export interface QuoteChargeLine {
  readonly type: ChargeType;
  readonly amount: Money;
  readonly payer: Party;
  readonly payee: Party;
  readonly pricingRuleId: bigint | number | null;
  readonly description: string;
}

export interface Quote {
  readonly courierCost: Money;
  readonly platformMargin: Money;
  readonly sellerMargin: Money;
  readonly fees: Money;
  readonly customerCharge: Money;
  readonly lines: readonly QuoteChargeLine[];
  /** Every decision the engine made, for the simulator and for "why this price?". */
  readonly trace: readonly string[];
}

export class PricingError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'PricingError';
  }
}

// ─── Rule resolution ───────────────────────────────────────────────────────

function isEffective(rule: { effectiveFrom: Date; effectiveTo?: Date | null; isActive: boolean }, at: Date): boolean {
  if (!rule.isActive) return false;
  if (rule.effectiveFrom > at) return false;
  if (rule.effectiveTo && rule.effectiveTo <= at) return false;
  return true;
}

/** True when every dimension the rule pins down matches the context. */
function matchesContext(rule: SpecificityInput, ctx: RateContext): boolean {
  const checks: [keyof SpecificityInput, number | null | undefined][] = [
    ['sellerId', ctx.sellerId],
    ['branchId', ctx.branchId],
    ['courierServiceId', ctx.courierServiceId],
    ['zoneId', ctx.zoneId],
    ['countryId', ctx.countryId],
    ['weightSlabId', ctx.weightSlabId],
    ['planId', ctx.planId],
  ];
  return checks.every(([dimension, contextValue]) => {
    const ruleValue = rule[dimension];
    if (ruleValue == null) return true; // wildcard
    return ruleValue === contextValue;
  });
}

function scoreOf(rule: { specificity?: number } & SpecificityInput): number {
  return rule.specificity ?? computeSpecificity(rule);
}

/**
 * Picks the winning rate rule: highest specificity, ties broken by the most
 * recent effectiveFrom. Returns the full candidate list so the simulator can
 * show what was considered and why it lost.
 */
export function resolvePricingRule(
  rules: readonly PricingRuleRow[],
  ctx: RateContext,
): { winner: PricingRuleRow; considered: readonly PricingRuleRow[] } {
  const considered = rules.filter((r) => isEffective(r, ctx.at) && matchesContext(r, ctx));
  if (considered.length === 0) {
    throw new PricingError(
      `No pricing rule matches seller ${ctx.sellerId}, service ${ctx.courierServiceId}, zone ${ctx.zoneId ?? 'any'}`,
      'NO_RATE',
    );
  }
  const winner = [...considered].sort((a, b) => {
    const byScore = scoreOf(b) - scoreOf(a);
    if (byScore !== 0) return byScore;
    return b.effectiveFrom.getTime() - a.effectiveFrom.getTime();
  })[0]!;
  return { winner, considered };
}

/**
 * Margin and fee rules are scoped by seller, carrier, destination country and
 * plan. Every pinned dimension must match; the most specific rule wins, with
 * the same power-of-two weights as rate rules so "this seller" always beats
 * "this carrier to this country" which beats a plan-wide default.
 */
export function scopedScore(r: { specificity?: number; planId?: number | null; sellerId?: number | null; courierId?: number | null; countryId?: number | null }): number {
  return r.specificity ?? (r.sellerId != null ? 64 : 0) + (r.courierId != null ? 16 : 0) + (r.countryId != null ? 4 : 0) + (r.planId != null ? 1 : 0);
}

function resolveScoped<T extends { specificity?: number; planId?: number | null; sellerId?: number | null; courierId?: number | null; countryId?: number | null; effectiveFrom: Date; effectiveTo?: Date | null; isActive: boolean }>(
  rules: readonly T[],
  ctx: RateContext,
): T | null {
  const candidates = rules.filter((r) => {
    if (!isEffective(r, ctx.at)) return false;
    if (r.sellerId != null && r.sellerId !== ctx.sellerId) return false;
    if (r.planId != null && r.planId !== ctx.planId) return false;
    if (r.courierId != null && r.courierId !== ctx.courierId) return false;
    if (r.countryId != null && r.countryId !== ctx.countryId) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const byScore = scopedScore(b) - scopedScore(a);
    if (byScore !== 0) return byScore;
    return b.effectiveFrom.getTime() - a.effectiveFrom.getTime();
  })[0]!;
}

// ─── Amount computation ────────────────────────────────────────────────────

/**
 * Applies a FLAT / PERCENT / HYBRID / SLAB rule to a base amount, then clamps
 * to the configured floor and ceiling.
 *
 * HYBRID is `max(flat, percent)` — the shape that makes "20% but never less
 * than Rs. 75" expressible, which is how margin is actually negotiated.
 */
export function applyRateMode(
  base: Money,
  rule: {
    mode: MarginMode;
    flatMinor: bigint;
    percentBp: number;
    minMinor?: bigint | null;
    maxMinor?: bigint | null;
    slabs?: readonly { uptoMinor: bigint; flatMinor: bigint }[] | null;
  },
  currency: string,
): Money {
  const flat = money(rule.flatMinor, currency);
  let result: Money;

  switch (rule.mode) {
    case 'FLAT':
      result = flat;
      break;
    case 'PERCENT':
      result = percentOf(base, rule.percentBp);
      break;
    case 'HYBRID':
      result = maxMoney(flat, percentOf(base, rule.percentBp));
      break;
    case 'SLAB': {
      const slabs = [...(rule.slabs ?? [])].sort((a, b) =>
        a.uptoMinor < b.uptoMinor ? -1 : a.uptoMinor > b.uptoMinor ? 1 : 0,
      );
      const hit = slabs.find((s) => base.minor <= s.uptoMinor);
      result = money(hit ? hit.flatMinor : (slabs[slabs.length - 1]?.flatMinor ?? 0n), currency);
      break;
    }
  }

  return clamp(
    result,
    rule.minMinor != null ? money(rule.minMinor, currency) : null,
    rule.maxMinor != null ? money(rule.maxMinor, currency) : null,
  );
}

/** Additional weight units beyond the matched slab, rounded up. */
export function additionalUnits(weightGrams: number, slabToGrams: number | null | undefined, unitGrams: number): number {
  if (slabToGrams == null || unitGrams <= 0) return 0;
  const excess = weightGrams - slabToGrams;
  if (excess <= 0) return 0;
  return Math.ceil(excess / unitGrams);
}

// ─── The engine ────────────────────────────────────────────────────────────

export interface RuleSet {
  readonly pricingRules: readonly PricingRuleRow[];
  readonly marginRules: readonly MarginRuleRow[];
  readonly feeRules: readonly FeeRuleRow[];
  /** Plan ceiling on the seller's own uplift. */
  readonly maxSellerMarginMinor?: bigint | null;
  /** Guard: a quote whose platform margin falls below this is refused. */
  readonly minPlatformMarginMinor?: bigint | null;
  /** Share of a price-list spread (sell − courier cost) paid to the seller, in basis points. */
  readonly spreadSellerShareBp?: number | null;
  readonly taxBp?: number;
}

export function computeQuote(ctx: RateContext, rules: RuleSet): Quote {
  const currency = ctx.currency;
  const trace: string[] = [];
  const lines: QuoteChargeLine[] = [];

  // ── Step 1: courier cost ────────────────────────────────────────────────
  const { winner, considered } = resolvePricingRule(rules.pricingRules, ctx);
  trace.push(
    `Considered ${considered.length} rate rule(s); rule #${winner.id} won with specificity ` +
      `${scoreOf(winner)} [${explainSpecificity(winner).join(', ') || 'no pinned dimensions'}]`,
  );
  if (winner.currency !== currency) {
    throw new PricingError(
      `Rate rule #${winner.id} is priced in ${winner.currency} but the quote is in ${currency}`,
      'CURRENCY_MISMATCH',
    );
  }

  const base = money(winner.baseMinor, currency);
  const units = additionalUnits(ctx.weightGrams, winner.includedGrams ?? winner.slabToGrams, winner.unitGrams);
  const additional = multiply(money(winner.perUnitMinor, currency), units);
  const fuel = percentOf(add(base, additional), winner.fuelSurchargeBp);
  const remote = money(winner.remoteAreaMinor, currency);
  const courierCost = sum([base, additional, fuel, remote], currency);

  lines.push({ type: 'COURIER_COST', amount: base, payer: 'PLATFORM', payee: 'COURIER', pricingRuleId: winner.id, description: 'Base rate' });
  trace.push(`Base rate ${toDecimalString(base)}`);
  if (units > 0) {
    lines.push({ type: 'COURIER_COST', amount: additional, payer: 'PLATFORM', payee: 'COURIER', pricingRuleId: winner.id, description: `${units} additional weight unit(s)` });
    trace.push(`Additional weight: ${units} unit(s) x ${toDecimalString(money(winner.perUnitMinor, currency))} = ${toDecimalString(additional)}`);
  }
  if (fuel.minor > 0n) {
    lines.push({ type: 'FUEL_SURCHARGE', amount: fuel, payer: 'PLATFORM', payee: 'COURIER', pricingRuleId: winner.id, description: `Fuel surcharge ${winner.fuelSurchargeBp / 100}%` });
  }
  if (remote.minor > 0n) {
    lines.push({ type: 'REMOTE_AREA_FEE', amount: remote, payer: 'PLATFORM', payee: 'COURIER', pricingRuleId: winner.id, description: 'Remote area fee' });
  }
  trace.push(`Courier cost = ${toDecimalString(courierCost)}`);

  // ── Step 2: platform margin ─────────────────────────────────────────────
  // A cell that carries a sell price is a price list: what we charge is fixed
  // per zone and weight, and the margin is whatever is left after the carrier.
  // Margin rules only apply to cells priced as cost + formula.
  const platformRule = winner.sellBaseMinor != null ? null : resolveScoped(rules.marginRules.filter((r) => r.party === 'PLATFORM'), ctx);
  let platformMargin = money(0n, currency);
  // Revenue share on a price-list cell: the plan can hand part of the spread
  // to the seller. It is the seller's money from the same customer payment,
  // so it is a SELLER_MARGIN line like their own uplift and settles the same way.
  let sellerShare = money(0n, currency);
  if (winner.sellBaseMinor != null) {
    const sell = add(money(winner.sellBaseMinor, currency), multiply(money(winner.sellPerUnitMinor ?? 0n, currency), units));
    const margin = sell.minor - courierCost.minor;
    const spread = margin > 0n ? margin : 0n;
    const shareBp = BigInt(Math.min(10000, Math.max(0, rules.spreadSellerShareBp ?? 0)));
    const shareMinor = (spread * shareBp) / 10000n;
    sellerShare = money(shareMinor, currency);
    platformMargin = money(spread - shareMinor, currency);
    trace.push(`Sell price from rate card: ${toDecimalString(sell)} (${toDecimalString(money(winner.sellBaseMinor, currency))}${units > 0 ? ` + ${units} x ${toDecimalString(money(winner.sellPerUnitMinor ?? 0n, currency))}` : ''}) → spread ${toDecimalString(money(spread, currency))}${margin < 0n ? ' (sell price is below courier cost — clamped to zero)' : ''}${shareBp > 0n ? `; seller share ${Number(shareBp) / 100}% = ${toDecimalString(sellerShare)}, platform keeps ${toDecimalString(platformMargin)}` : ''}`);
    lines.push({ type: 'PLATFORM_MARGIN', amount: platformMargin, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: winner.id, description: shareBp > 0n ? `Platform share of margin (${100 - Number(shareBp) / 100}%)` : 'Platform margin (rate card sell price)' });
    if (sellerShare.minor > 0n) lines.push({ type: 'SELLER_MARGIN', amount: sellerShare, payer: 'CUSTOMER', payee: 'SELLER', pricingRuleId: winner.id, description: `Seller share of margin (${Number(shareBp) / 100}%)` });
  } else if (platformRule) {
    platformMargin = applyRateMode(courierCost, platformRule, currency);
    trace.push(`Platform margin rule #${platformRule.id} (${platformRule.mode}) = ${toDecimalString(platformMargin)}`);
    lines.push({ type: 'PLATFORM_MARGIN', amount: platformMargin, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: null, description: `Platform margin (${platformRule.mode})` });
  } else {
    trace.push('No platform margin rule matched — margin is zero');
  }

  if (rules.minPlatformMarginMinor != null && platformMargin.minor < rules.minPlatformMarginMinor) {
    // The margin-floor guard. A misconfigured rate card can otherwise sell
    // thousands of deliveries below cost before anyone notices, and because
    // quotes are frozen those shipments must still be honoured.
    throw new PricingError(
      `Platform margin ${toDecimalString(platformMargin)} is below the configured floor ` +
        `${toDecimalString(money(rules.minPlatformMarginMinor, currency))} — quote refused`,
      'MARGIN_FLOOR_BREACH',
    );
  }

  // ── Step 3: seller margin, capped by the plan ───────────────────────────
  const sellerRule = resolveScoped(rules.marginRules.filter((r) => r.party === 'SELLER'), ctx);
  let sellerMargin = sellerRule ? applyRateMode(courierCost, sellerRule, currency) : money(0n, currency);
  if (rules.maxSellerMarginMinor != null && sellerMargin.minor > rules.maxSellerMarginMinor) {
    trace.push(
      `Seller margin ${toDecimalString(sellerMargin)} capped to plan maximum ` +
        `${toDecimalString(money(rules.maxSellerMarginMinor, currency))}`,
    );
    sellerMargin = money(rules.maxSellerMarginMinor, currency);
  }
  if (sellerMargin.minor > 0n) {
    lines.push({ type: 'SELLER_MARGIN', amount: sellerMargin, payer: 'CUSTOMER', payee: 'SELLER', pricingRuleId: null, description: 'Seller margin' });
    trace.push(`Seller margin = ${toDecimalString(sellerMargin)}`);
  }
  // What the seller earns on this parcel: their revenue share plus their own uplift.
  sellerMargin = add(sellerShare, sellerMargin);

  // ── Step 4: fees ────────────────────────────────────────────────────────
  const feeLines: QuoteChargeLine[] = [];

  if (ctx.codAmountMinor > 0n) {
    const codRule = resolveScoped(rules.feeRules.filter((r) => r.feeType === 'COD'), ctx);
    if (codRule) {
      const fee = applyRateMode(money(ctx.codAmountMinor, currency), codRule, currency);
      if (fee.minor > 0n) {
        feeLines.push({ type: 'COD_FEE', amount: fee, payer: 'SELLER', payee: 'PLATFORM', pricingRuleId: null, description: `COD handling (${codRule.mode})` });
        trace.push(`COD fee rule #${codRule.id} on ${toDecimalString(money(ctx.codAmountMinor, currency))} = ${toDecimalString(fee)}`);
      }
    }
  }

  const pickupRule = resolveScoped(rules.feeRules.filter((r) => r.feeType === 'PICKUP'), ctx);
  if (pickupRule) {
    const fee = applyRateMode(courierCost, pickupRule, currency);
    if (fee.minor > 0n) feeLines.push({ type: 'PICKUP_FEE', amount: fee, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: null, description: 'Pickup fee' });
  }

  if (ctx.declaredValueMinor > 0n) {
    const insuranceRule = resolveScoped(rules.feeRules.filter((r) => r.feeType === 'INSURANCE'), ctx);
    if (insuranceRule) {
      const fee = applyRateMode(money(ctx.declaredValueMinor, currency), insuranceRule, currency);
      if (fee.minor > 0n) feeLines.push({ type: 'INSURANCE_FEE', amount: fee, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: null, description: 'Insurance' });
    }
  }

  const packagingRule = resolveScoped(rules.feeRules.filter((r) => r.feeType === 'PACKAGING'), ctx);
  if (packagingRule) {
    const fee = applyRateMode(courierCost, packagingRule, currency);
    if (fee.minor > 0n) feeLines.push({ type: 'PACKAGING_FEE', amount: fee, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: null, description: 'Packaging' });
  }

  lines.push(...feeLines);
  // Only fees the customer pays belong in the delivery charge. A COD handling
  // fee is deducted from the seller's settlement and must not inflate the price
  // quoted at the door.
  const customerFees = sum(feeLines.filter((l) => l.payer === 'CUSTOMER').map((l) => l.amount), currency);
  const allFees = sum(feeLines.map((l) => l.amount), currency);

  // ── Step 5: tax and total ───────────────────────────────────────────────
  const preTax = sum([courierCost, platformMargin, sellerMargin, customerFees], currency);
  const tax = rules.taxBp ? percentOf(preTax, rules.taxBp) : money(0n, currency);
  if (tax.minor > 0n) {
    lines.push({ type: 'TAX', amount: tax, payer: 'CUSTOMER', payee: 'PLATFORM', pricingRuleId: null, description: `Tax ${(rules.taxBp ?? 0) / 100}%` });
    trace.push(`Tax = ${toDecimalString(tax)}`);
  }

  const customerCharge = add(preTax, tax);
  trace.push(`Customer delivery charge = ${toDecimalString(customerCharge)}`);

  return { courierCost, platformMargin, sellerMargin, fees: allFees, customerCharge, lines, trace };
}
