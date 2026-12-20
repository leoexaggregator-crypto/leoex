import { describe, expect, it } from 'vitest';
import { parcelMoney, type ParcelMoneyInput } from './parcel-money.js';

const rs = (n: string) => BigInt(n.replace('.', ''));

/** A Rs 520 delivery: Rs 350 to the carrier, Rs 80 platform, Rs 90 the seller's. */
const charge520 = [
  { type: 'COURIER_COST', amountMinor: rs('350.00') },
  { type: 'PLATFORM_MARGIN', amountMinor: rs('80.00') },
  { type: 'SELLER_MARGIN', amountMinor: rs('90.00') },
];

const input = (over: Partial<ParcelMoneyInput> = {}): ParcelMoneyInput => ({
  goodsMinor: rs('1000.00'),
  collectAtDoorMinor: rs('1520.00'),
  deliveryPayer: 'RECIPIENT',
  chargeLines: charge520,
  ...over,
});

describe('the recipient pays the delivery', () => {
  it('keeps the sale and the delivery charge apart, however they arrive', () => {
    // The rider takes Rs 1,520 in one handful. That is a fact about
    // collection, not about what the money is.
    const m = parcelMoney(input());
    expect(m.goodsMinor).toBe(rs('1000.00'));
    expect(m.deliveryChargeMinor).toBe(rs('520.00'));
    expect(m.deliveryAtDoorMinor).toBe(rs('520.00'));
    expect(m.paidAtCounterMinor).toBe(0n);
  });

  it('adds back up to what the rider was told to collect', () => {
    const m = parcelMoney(input());
    expect(m.goodsMinor + m.deliveryAtDoorMinor).toBe(m.collectAtDoorMinor);
  });

  it('reads the delivery at the door from what was actually booked', () => {
    // A parcel priced before a rate change collects what it was booked at,
    // not what the same route would quote today.
    const m = parcelMoney(input({ collectAtDoorMinor: rs('1450.00') }));
    expect(m.deliveryAtDoorMinor).toBe(rs('450.00'));
    // The charge lines are still the charge lines — that is the billing fact.
    expect(m.deliveryChargeMinor).toBe(rs('520.00'));
  });

  it('never reports a negative delivery when the goods alone exceed the collection', () => {
    const m = parcelMoney(input({ goodsMinor: rs('2000.00'), collectAtDoorMinor: rs('1520.00') }));
    expect(m.deliveryAtDoorMinor).toBe(0n);
  });
});

describe('the sender pays at the counter', () => {
  it('leaves the rider collecting the sale only', () => {
    const m = parcelMoney(input({ deliveryPayer: 'SENDER', collectAtDoorMinor: rs('1000.00') }));
    expect(m.goodsMinor).toBe(rs('1000.00'));
    expect(m.deliveryAtDoorMinor).toBe(0n);
    expect(m.collectAtDoorMinor).toBe(rs('1000.00'));
  });

  it('marks the charge as cash already in the shop’s till', () => {
    const m = parcelMoney(input({ deliveryPayer: 'SENDER', collectAtDoorMinor: rs('1000.00') }));
    expect(m.paidAtCounterMinor).toBe(rs('520.00'));
    expect(m.sellerMarginMinor).toBe(rs('90.00'));
    // Of the Rs 520 in the drawer, Rs 90 is theirs and Rs 430 is ours.
    expect(m.paidAtCounterMinor - m.sellerMarginMinor).toBe(rs('430.00'));
  });
});

describe('a parcel with no sale on it', () => {
  it('is a delivery charge and nothing else', () => {
    const m = parcelMoney(input({ goodsMinor: 0n, collectAtDoorMinor: rs('520.00') }));
    expect(m.goodsMinor).toBe(0n);
    expect(m.deliveryAtDoorMinor).toBe(rs('520.00'));
  });
});

describe('a cancelled parcel', () => {
  it('nets to nothing, because its charge lines were reversed', () => {
    const m = parcelMoney(input({
      goodsMinor: 0n, collectAtDoorMinor: 0n,
      chargeLines: [...charge520, ...charge520.map((c) => ({ ...c, amountMinor: -c.amountMinor }))],
    }));
    expect(m.deliveryChargeMinor).toBe(0n);
    expect(m.sellerMarginMinor).toBe(0n);
  });
});
