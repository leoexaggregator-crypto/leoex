import { describe, expect, it } from 'vitest';
import { fromDecimalString, toDecimalString } from '@avc/money';
import { computeSpecificity, SPECIFICITY_WEIGHTS } from './specificity.js';
import {
  PricingError, additionalUnits, applyRateMode, computeQuote, resolvePricingRule,
  type FeeRuleRow, type MarginRuleRow, type PricingRuleRow, type RateContext, type RuleSet,
} from './pricing-engine.js';

const LKR = 'LKR';
const rs = (v: string) => fromDecimalString(v, LKR).minor;
const NOW = new Date('2026-08-27T00:00:00Z');
const PAST = new Date('2026-01-01T00:00:00Z');

const baseCtx: RateContext = {
  sellerId: 14,
  branchId: 3,
  planId: 1,
  courierServiceId: 7,
  zoneId: 2,
  countryId: 1,
  weightSlabId: 4,
  weightGrams: 1400,
  declaredValueMinor: 0n,
  codAmountMinor: 0n,
  currency: LKR,
  at: NOW,
};

function rule(overrides: Partial<PricingRuleRow> & { id: number }): PricingRuleRow {
  return {
    baseMinor: rs('300.00'),
    perUnitMinor: rs('50.00'),
    unitGrams: 1000,
    fuelSurchargeBp: 0,
    remoteAreaMinor: 0n,
    currency: LKR,
    effectiveFrom: PAST,
    isActive: true,
    slabToGrams: 1000,
    ...overrides,
  };
}

function margin(overrides: Partial<MarginRuleRow> & { id: number; party: 'PLATFORM' | 'SELLER' }): MarginRuleRow {
  return {
    mode: 'FLAT',
    flatMinor: 0n,
    percentBp: 0,
    currency: LKR,
    effectiveFrom: PAST,
    isActive: true,
    ...overrides,
  };
}

function fee(overrides: Partial<FeeRuleRow> & { id: number; feeType: FeeRuleRow['feeType'] }): FeeRuleRow {
  return {
    mode: 'FLAT',
    flatMinor: 0n,
    percentBp: 0,
    currency: LKR,
    effectiveFrom: PAST,
    isActive: true,
    ...overrides,
  };
}

describe('specificity scoring', () => {
  it('scores a plan-only rule lowest and a seller rule highest', () => {
    expect(computeSpecificity({ planId: 1 })).toBe(1);
    expect(computeSpecificity({ sellerId: 14 })).toBe(64);
  });

  it('makes a seller rule beat every combination of lower dimensions', () => {
    const everythingBelowSeller =
      SPECIFICITY_WEIGHTS.branchId + SPECIFICITY_WEIGHTS.courierServiceId +
      SPECIFICITY_WEIGHTS.zoneId + SPECIFICITY_WEIGHTS.countryId +
      SPECIFICITY_WEIGHTS.weightSlabId + SPECIFICITY_WEIGHTS.planId;
    expect(SPECIFICITY_WEIGHTS.sellerId).toBeGreaterThan(everythingBelowSeller);
  });

  it('matches the worked example in the specification', () => {
    // zone + weight slab + service = 8 + 2 + 16 = 26
    expect(computeSpecificity({ zoneId: 2, weightSlabId: 4, courierServiceId: 7 })).toBe(26);
  });
});

describe('rule resolution', () => {
  it('picks the most specific matching rule', () => {
    const rules = [
      rule({ id: 1, planId: 1 }),
      rule({ id: 2, zoneId: 2, weightSlabId: 4 }),
      rule({ id: 3, sellerId: 14, baseMinor: rs('250.00') }),
    ];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(3);
  });

  it('ignores a rule pinned to a different seller', () => {
    const rules = [rule({ id: 1, planId: 1 }), rule({ id: 2, sellerId: 999 })];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(1);
  });

  it('breaks a specificity tie with the most recent effective date', () => {
    const rules = [
      rule({ id: 1, zoneId: 2, effectiveFrom: new Date('2026-01-01') }),
      rule({ id: 2, zoneId: 2, effectiveFrom: new Date('2026-06-01') }),
    ];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(2);
  });

  it('excludes rules that have expired', () => {
    const rules = [
      rule({ id: 1, planId: 1 }),
      rule({ id: 2, sellerId: 14, effectiveTo: new Date('2026-02-01') }),
    ];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(1);
  });

  it('excludes rules not yet effective — a scheduled price rise does not leak early', () => {
    const rules = [
      rule({ id: 1, planId: 1 }),
      rule({ id: 2, sellerId: 14, effectiveFrom: new Date('2026-12-01') }),
    ];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(1);
  });

  it('excludes inactive rules', () => {
    const rules = [rule({ id: 1, planId: 1 }), rule({ id: 2, sellerId: 14, isActive: false })];
    expect(resolvePricingRule(rules, baseCtx).winner.id).toBe(1);
  });

  it('fails loudly rather than defaulting when nothing matches', () => {
    expect(() => resolvePricingRule([rule({ id: 1, sellerId: 999 })], baseCtx))
      .toThrow(PricingError);
    expect(() => resolvePricingRule([], baseCtx)).toThrow(/No pricing rule matches/);
  });
});

describe('rate modes', () => {
  const cost = fromDecimalString('350.00', LKR);

  it('FLAT ignores the base', () => {
    expect(toDecimalString(applyRateMode(cost, { mode: 'FLAT', flatMinor: rs('75.00'), percentBp: 0 }, LKR))).toBe('75.00');
  });

  it('PERCENT applies basis points', () => {
    expect(toDecimalString(applyRateMode(cost, { mode: 'PERCENT', flatMinor: 0n, percentBp: 2000 }, LKR))).toBe('70.00');
  });

  it('HYBRID takes the greater of flat and percent', () => {
    const r = { mode: 'HYBRID' as const, flatMinor: rs('75.00'), percentBp: 2000 };
    expect(toDecimalString(applyRateMode(cost, r, LKR))).toBe('75.00');
    const bigger = fromDecimalString('1000.00', LKR);
    expect(toDecimalString(applyRateMode(bigger, r, LKR))).toBe('200.00');
  });

  it('SLAB looks up the first band the base falls into', () => {
    const r = {
      mode: 'SLAB' as const, flatMinor: 0n, percentBp: 0,
      slabs: [
        { uptoMinor: rs('300.00'), flatMinor: rs('50.00') },
        { uptoMinor: rs('600.00'), flatMinor: rs('90.00') },
      ],
    };
    expect(toDecimalString(applyRateMode(fromDecimalString('250.00', LKR), r, LKR))).toBe('50.00');
    expect(toDecimalString(applyRateMode(fromDecimalString('350.00', LKR), r, LKR))).toBe('90.00');
    expect(toDecimalString(applyRateMode(fromDecimalString('900.00', LKR), r, LKR))).toBe('90.00');
  });

  it('clamps to a floor and a ceiling', () => {
    const r = { mode: 'PERCENT' as const, flatMinor: 0n, percentBp: 2000, minMinor: rs('100.00'), maxMinor: rs('120.00') };
    expect(toDecimalString(applyRateMode(cost, r, LKR))).toBe('100.00');
    expect(toDecimalString(applyRateMode(fromDecimalString('1000.00', LKR), r, LKR))).toBe('120.00');
  });
});

describe('additional weight units', () => {
  it('charges nothing inside the slab', () => {
    expect(additionalUnits(900, 1000, 1000)).toBe(0);
    expect(additionalUnits(1000, 1000, 1000)).toBe(0);
  });

  it('rounds a part unit up — carriers do not prorate', () => {
    expect(additionalUnits(1400, 1000, 1000)).toBe(1);
    expect(additionalUnits(2001, 1000, 1000)).toBe(2);
    expect(additionalUnits(3000, 1000, 1000)).toBe(2);
  });

  it('is inert when the slab has no upper bound', () => {
    expect(additionalUnits(9000, null, 1000)).toBe(0);
  });
});

describe('computeQuote — the worked example from the specification', () => {
  const rules: RuleSet = {
    pricingRules: [rule({ id: 412, zoneId: 2, weightSlabId: 4, courierServiceId: 7 })],
    marginRules: [
      margin({ id: 1, party: 'PLATFORM', mode: 'HYBRID', flatMinor: rs('75.00'), percentBp: 2000, planId: 1 }),
      margin({ id: 2, party: 'SELLER', mode: 'FLAT', flatMinor: rs('50.00'), sellerId: 14 }),
    ],
    feeRules: [],
    maxSellerMarginMinor: rs('150.00'),
  };

  it('produces courier 350, platform 75, seller 50, customer 475', () => {
    const q = computeQuote(baseCtx, rules);
    expect(toDecimalString(q.courierCost)).toBe('350.00');
    expect(toDecimalString(q.platformMargin)).toBe('75.00');
    expect(toDecimalString(q.sellerMargin)).toBe('50.00');
    expect(toDecimalString(q.customerCharge)).toBe('475.00');
  });

  it('emits charge lines that reconcile to the customer charge', () => {
    const q = computeQuote(baseCtx, rules);
    const customerFacing = q.lines
      .filter((l) => l.payer === 'CUSTOMER' || l.type === 'COURIER_COST')
      .reduce((acc, l) => acc + l.amount.minor, 0n);
    expect(customerFacing).toBe(q.customerCharge.minor);
  });

  it('records the winning rule on every courier cost line, so any price is explainable', () => {
    const q = computeQuote(baseCtx, rules);
    const costLines = q.lines.filter((l) => l.type === 'COURIER_COST');
    expect(costLines.length).toBeGreaterThan(0);
    for (const line of costLines) expect(line.pricingRuleId).toBe(412);
    expect(q.trace.join('\n')).toMatch(/rule #412 won with specificity 26/);
  });
});

describe('computeQuote — margins, caps and guards', () => {
  const withPlatformMargin = (m: MarginRuleRow[]): RuleSet => ({
    pricingRules: [rule({ id: 1, zoneId: 2 })],
    marginRules: m,
    feeRules: [],
  });

  it('caps the seller margin at the plan ceiling', () => {
    const q = computeQuote(baseCtx, {
      ...withPlatformMargin([margin({ id: 2, party: 'SELLER', mode: 'FLAT', flatMinor: rs('500.00'), sellerId: 14 })]),
      maxSellerMarginMinor: rs('150.00'),
    });
    expect(toDecimalString(q.sellerMargin)).toBe('150.00');
    expect(q.trace.join('\n')).toMatch(/capped to plan maximum/);
  });

  it('lets a seller-specific margin rule beat the plan default', () => {
    const q = computeQuote(baseCtx, withPlatformMargin([
      margin({ id: 1, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('75.00'), planId: 1 }),
      margin({ id: 2, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('40.00'), sellerId: 14 }),
    ]));
    expect(toDecimalString(q.platformMargin)).toBe('40.00');
  });

  it('refuses a quote that breaches the platform margin floor', () => {
    expect(() => computeQuote(baseCtx, {
      ...withPlatformMargin([margin({ id: 1, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('10.00'), planId: 1 })]),
      minPlatformMarginMinor: rs('50.00'),
    })).toThrow(/below the configured floor/);
  });

  it('names the error code so the API can distinguish a misconfiguration from a missing rate', () => {
    try {
      computeQuote(baseCtx, {
        ...withPlatformMargin([margin({ id: 1, party: 'PLATFORM', mode: 'FLAT', flatMinor: 0n, planId: 1 })]),
        minPlatformMarginMinor: rs('50.00'),
      });
      expect.unreachable('should have thrown');
    } catch (e) {
      expect((e as PricingError).code).toBe('MARGIN_FLOOR_BREACH');
    }
  });

  it('refuses to mix currencies rather than converting silently', () => {
    expect(() => computeQuote(baseCtx, {
      pricingRules: [rule({ id: 1, zoneId: 2, currency: 'USD' })],
      marginRules: [], feeRules: [],
    })).toThrow(/priced in USD/);
  });
});

describe('computeQuote — fees', () => {
  const rules = (feeRules: FeeRuleRow[]): RuleSet => ({
    pricingRules: [rule({ id: 1, zoneId: 2 })],
    marginRules: [margin({ id: 1, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('75.00'), planId: 1 })],
    feeRules,
  });

  it('charges a COD fee to the seller, not to the customer', () => {
    const ctx = { ...baseCtx, codAmountMinor: rs('12475.00') };
    const q = computeQuote(ctx, rules([fee({ id: 1, feeType: 'COD', mode: 'PERCENT', percentBp: 100, planId: 1 })]));
    const codLine = q.lines.find((l) => l.type === 'COD_FEE');
    expect(codLine).toBeDefined();
    expect(toDecimalString(codLine!.amount)).toBe('124.75');
    expect(codLine!.payer).toBe('SELLER');
    // The delivery charge quoted at the door must not include it.
    expect(toDecimalString(q.customerCharge)).toBe('425.00');
  });

  it('does not apply a COD fee to a prepaid shipment', () => {
    const q = computeQuote(baseCtx, rules([fee({ id: 1, feeType: 'COD', mode: 'PERCENT', percentBp: 150, planId: 1 })]));
    expect(q.lines.find((l) => l.type === 'COD_FEE')).toBeUndefined();
  });

  it('adds a customer-paid pickup fee to the delivery charge', () => {
    const q = computeQuote(baseCtx, rules([fee({ id: 1, feeType: 'PICKUP', mode: 'FLAT', flatMinor: rs('25.00'), planId: 1 })]));
    expect(toDecimalString(q.customerCharge)).toBe('450.00');
  });

  it('applies a greater-of COD fee via HYBRID mode', () => {
    const ctx = { ...baseCtx, codAmountMinor: rs('500.00') };
    const q = computeQuote(ctx, rules([
      fee({ id: 1, feeType: 'COD', mode: 'HYBRID', flatMinor: rs('50.00'), percentBp: 150, planId: 1 }),
    ]));
    expect(toDecimalString(q.lines.find((l) => l.type === 'COD_FEE')!.amount)).toBe('50.00');
  });
});

describe('computeQuote — weight and surcharges', () => {
  const rules: RuleSet = {
    pricingRules: [rule({ id: 1, zoneId: 2, fuelSurchargeBp: 500 })],
    marginRules: [margin({ id: 1, party: 'PLATFORM', mode: 'PERCENT', percentBp: 2000, planId: 1 })],
    feeRules: [],
  };

  it('charges additional weight and compounds fuel on top of it', () => {
    // base 300 + 1 unit 50 = 350; fuel 5% of 350 = 17.50; courier cost 367.50
    const q = computeQuote(baseCtx, rules);
    expect(toDecimalString(q.courierCost)).toBe('367.50');
    expect(toDecimalString(q.platformMargin)).toBe('73.50');
    expect(toDecimalString(q.customerCharge)).toBe('441.00');
  });

  it('scales with weight', () => {
    const heavy = computeQuote({ ...baseCtx, weightGrams: 5200 }, rules);
    // base 300 + 5 units x 50 = 550; fuel 27.50 -> 577.50
    expect(toDecimalString(heavy.courierCost)).toBe('577.50');
  });

  it('produces a trace an operator can read', () => {
    const q = computeQuote(baseCtx, rules);
    expect(q.trace.some((t) => t.includes('Base rate 300.00'))).toBe(true);
    expect(q.trace.some((t) => /Additional weight: 1 unit\(s\)/.test(t))).toBe(true);
    expect(q.trace.some((t) => t.includes('Customer delivery charge = 441.00'))).toBe(true);
  });
});

describe('computeQuote — tax', () => {
  it('applies tax on the pre-tax customer total', () => {
    const q = computeQuote(baseCtx, {
      pricingRules: [rule({ id: 1, zoneId: 2, perUnitMinor: 0n, slabToGrams: null })],
      marginRules: [margin({ id: 1, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('100.00'), planId: 1 })],
      feeRules: [],
      taxBp: 1500,
    });
    // 300 + 100 = 400; tax 15% = 60; total 460
    expect(toDecimalString(q.customerCharge)).toBe('460.00');
  });
});


describe('margin rules scoped by carrier and destination country', () => {
  const rules = [rule({ id: 1, countryId: 44, weightSlabId: 4, baseMinor: rs('5000.00') })];
  // Weight sits inside the slab so the cost is the base rate alone.
  const intl: RateContext = { ...baseCtx, zoneId: null, countryId: 44, courierId: 9, weightGrams: 1000 };

  it('a carrier-to-country rule beats a carrier rule beats the platform default', () => {
    const margins = [
      margin({ id: 1, party: 'PLATFORM', mode: 'PERCENT', percentBp: 1000 }),                              // default 10%
      margin({ id: 2, party: 'PLATFORM', mode: 'PERCENT', percentBp: 1500, courierId: 9 }),                // this carrier 15%
      margin({ id: 3, party: 'PLATFORM', mode: 'PERCENT', percentBp: 2000, courierId: 9, countryId: 44 }), // this carrier to this country 20%
    ];
    const q = computeQuote(intl, { pricingRules: rules, marginRules: margins, feeRules: [] });
    expect(q.courierCost.minor).toBe(rs('5000.00'));
    expect(q.platformMargin.minor).toBe(rs('1000.00'));
    expect(q.customerCharge.minor).toBe(rs('6000.00'));
    expect(q.trace.join('\n')).toContain('rule #3');
  });

  it('a rule for another carrier or another country never applies', () => {
    const margins = [
      margin({ id: 1, party: 'PLATFORM', mode: 'PERCENT', percentBp: 1000 }),
      margin({ id: 2, party: 'PLATFORM', mode: 'PERCENT', percentBp: 5000, courierId: 8 }),
      margin({ id: 3, party: 'PLATFORM', mode: 'PERCENT', percentBp: 5000, countryId: 45 }),
    ];
    const q = computeQuote(intl, { pricingRules: rules, marginRules: margins, feeRules: [] });
    expect(q.platformMargin.minor).toBe(rs('500.00'));
  });

  it('a hybrid rule gives "20% but never less than Rs. 2,000" on a cheap lane', () => {
    const cheap = [rule({ id: 1, countryId: 44, weightSlabId: 4, baseMinor: rs('3000.00') })];
    const margins = [margin({ id: 1, party: 'PLATFORM', mode: 'HYBRID', percentBp: 2000, flatMinor: rs('2000.00'), courierId: 9 })];
    const q = computeQuote(intl, { pricingRules: cheap, marginRules: margins, feeRules: [] });
    expect(q.platformMargin.minor).toBe(rs('2000.00'));
    expect(q.customerCharge.minor).toBe(rs('5000.00'));
  });

  it('a fee rule pinned to one carrier no longer leaks onto every carrier', () => {
    const fees = [fee({ id: 1, feeType: 'PICKUP', mode: 'FLAT', flatMinor: rs('250.00'), courierId: 8 })];
    const q = computeQuote(intl, { pricingRules: rules, marginRules: [], feeRules: fees });
    expect(q.fees.minor).toBe(0n);
    const q2 = computeQuote({ ...intl, courierId: 8 }, { pricingRules: rules, marginRules: [], feeRules: fees });
    expect(q2.fees.minor).toBe(rs('250.00'));
  });
});

describe('price-list cells (sell price on the rate rule)', () => {
  const rules: RuleSet = {
    pricingRules: [rule({ id: 1, zoneId: 2, weightSlabId: 4, baseMinor: rs('300.00'), perUnitMinor: rs('60.00'), sellBaseMinor: rs('480.00'), sellPerUnitMinor: rs('150.00'), slabToGrams: 1000 })],
    marginRules: [{ id: 9, party: 'PLATFORM', mode: 'FLAT', flatMinor: rs('75.00'), percentBp: 0, currency: LKR, effectiveFrom: PAST, isActive: true } as MarginRuleRow],
    feeRules: [],
  };
  it('charges the sell price and books the difference as platform margin, ignoring margin rules', () => {
    const q = computeQuote({ ...baseCtx, weightGrams: 800 }, rules);
    expect(toDecimalString(q.courierCost)).toBe('300.00');
    expect(toDecimalString(q.platformMargin)).toBe('180.00');
    expect(toDecimalString(q.customerCharge)).toBe('480.00');
  });
  it('adds the sell per-kg alongside the cost per-kg', () => {
    const q = computeQuote({ ...baseCtx, weightGrams: 2400 }, rules); // 2 extra kg
    expect(toDecimalString(q.courierCost)).toBe('420.00');
    expect(toDecimalString(q.customerCharge)).toBe('780.00');
    expect(toDecimalString(q.platformMargin)).toBe('360.00');
  });
  it('never books a negative margin when the sell price is below cost', () => {
    const cheap: RuleSet = { ...rules, pricingRules: [rule({ id: 2, zoneId: 2, weightSlabId: 4, baseMinor: rs('300.00'), sellBaseMinor: rs('250.00'), sellPerUnitMinor: 0n, slabToGrams: 1000 })] };
    const q = computeQuote({ ...baseCtx, weightGrams: 800 }, cheap);
    expect(toDecimalString(q.platformMargin)).toBe('0.00');
    expect(q.trace.some((t) => t.includes('below courier cost'))).toBe(true);
  });
  it('counts per-kg beyond includedGrams inside a wide slab', () => {
    const wide: RuleSet = { ...rules, pricingRules: [rule({ id: 3, zoneId: 2, weightSlabId: 4, baseMinor: rs('840.00'), perUnitMinor: rs('60.00'), includedGrams: 10000, slabToGrams: 30000, sellBaseMinor: rs('1830.00'), sellPerUnitMinor: rs('150.00') })] };
    const q = computeQuote({ ...baseCtx, weightGrams: 12000 }, wide); // 2 kg beyond the 10 kg included
    expect(toDecimalString(q.courierCost)).toBe('960.00');
    expect(toDecimalString(q.customerCharge)).toBe('2130.00');
  });
});

describe('revenue share on price-list cells', () => {
  const rules: RuleSet = {
    pricingRules: [rule({ id: 1, zoneId: 2, weightSlabId: 4, baseMinor: rs('300.00'), perUnitMinor: rs('60.00'), sellBaseMinor: rs('480.00'), sellPerUnitMinor: rs('150.00'), slabToGrams: 1000 })],
    marginRules: [], feeRules: [], spreadSellerShareBp: 5000,
  };
  it('splits the spread between platform and seller, customer still pays the sell price', () => {
    const q = computeQuote({ ...baseCtx, weightGrams: 800 }, rules);
    expect(toDecimalString(q.platformMargin)).toBe('90.00');
    expect(toDecimalString(q.sellerMargin)).toBe('90.00');
    expect(toDecimalString(q.customerCharge)).toBe('480.00');
    expect(q.lines.find((l) => l.type === 'SELLER_MARGIN')?.payee).toBe('SELLER');
  });
  it('adds the seller\'s own uplift on top of the share', () => {
    const withUplift: RuleSet = { ...rules, marginRules: [{ id: 5, party: 'SELLER', mode: 'FLAT', flatMinor: rs('20.00'), percentBp: 0, currency: LKR, effectiveFrom: PAST, isActive: true } as MarginRuleRow] };
    const q = computeQuote({ ...baseCtx, weightGrams: 800 }, withUplift);
    expect(toDecimalString(q.sellerMargin)).toBe('110.00');
    expect(toDecimalString(q.customerCharge)).toBe('500.00');
  });
});
