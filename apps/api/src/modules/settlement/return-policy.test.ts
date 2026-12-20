import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTBOUND_LEG_BILLING, outboundOwedBySeller, parseOutboundLegBilling, pickReturnRule } from './return-policy.js';

describe('who pays for a parcel that came back', () => {
  it('defaults to the seller covering only what the carrier charged', () => {
    expect(DEFAULT_OUTBOUND_LEG_BILLING).toBe('FREIGHT_ONLY');
    expect(parseOutboundLegBilling(undefined)).toBe('FREIGHT_ONLY');
    expect(parseOutboundLegBilling(null)).toBe('FREIGHT_ONLY');
  });

  it('reads the two deliberate settings', () => {
    expect(parseOutboundLegBilling('FULL')).toBe('FULL');
    expect(parseOutboundLegBilling('NONE')).toBe('NONE');
  });

  it('tolerates how the setting is actually stored — quoted JSON, lower case, padded', () => {
    expect(parseOutboundLegBilling('"FULL"')).toBe('FULL');
    expect(parseOutboundLegBilling(' none ')).toBe('NONE');
    expect(parseOutboundLegBilling('full')).toBe('FULL');
  });

  it('falls back to the default on nonsense rather than to NONE', () => {
    // "Nobody pays" is how a carrier's bill quietly leaves the books, so a
    // typo must not be able to produce it.
    expect(parseOutboundLegBilling('FRIEGHT_ONLY')).toBe('FREIGHT_ONLY');
    expect(parseOutboundLegBilling(42)).toBe('FREIGHT_ONLY');
    expect(parseOutboundLegBilling('')).toBe('FREIGHT_ONLY');
  });

  it('bills the right slice of the parcel', () => {
    const freight = 35_000n;      // 350.00
    const wholeCharge = 47_500n;  // 475.00
    expect(outboundOwedBySeller('FREIGHT_ONLY', freight, wholeCharge)).toBe(freight);
    expect(outboundOwedBySeller('FULL', freight, wholeCharge)).toBe(wholeCharge);
    // The seller is never billed its own margin on a parcel that came back.
    expect(outboundOwedBySeller('FULL', freight, wholeCharge, 5000n)).toBe(wholeCharge - 5000n);
    expect(outboundOwedBySeller('NONE', freight, wholeCharge)).toBe(0n);
  });
});

describe('pickReturnRule — every pinned dimension must match', () => {
  const rule = (id: number, over: Partial<{ sellerId: number | null; planId: number | null; courierId: number | null; effectiveFrom: Date }>) =>
    ({ id, sellerId: null, planId: null, courierId: null, effectiveFrom: new Date('2026-01-01'), effectiveTo: null, ...over });
  const rules = [rule(1, {}), rule(2, { courierId: 2 }), rule(3, { courierId: 1 }), rule(4, { sellerId: 9, courierId: 2 })];

  it('never charges one carrier\'s rule on another carrier\'s return', () => {
    expect(pickReturnRule(rules, { sellerId: 5, planId: 1, courierId: 1 })?.id).toBe(3);
    expect(pickReturnRule(rules, { sellerId: 5, planId: 1, courierId: 2 })?.id).toBe(2);
    expect(pickReturnRule(rules, { sellerId: 5, planId: 1, courierId: 7 })?.id).toBe(1);
  });
  it('a seller rule beats a carrier rule', () => {
    expect(pickReturnRule(rules, { sellerId: 9, planId: 1, courierId: 2 })?.id).toBe(4);
  });
  it('ignores rules not yet in force', () => {
    expect(pickReturnRule([rule(5, { effectiveFrom: new Date('2099-01-01') })], { sellerId: 1, planId: null, courierId: null })).toBeNull();
  });
});
