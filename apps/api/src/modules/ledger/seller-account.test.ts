import { describe, expect, it } from 'vitest';
import { money, zero } from '@avc/money';
import { checkCredit, emptyAccount, sellerAccount, type SellerAccountInput } from './seller-account.js';

const rs = (n: string) => money(BigInt(n.replace('.', '')), 'LKR');
const z = zero('LKR');

const input = (over: Partial<SellerAccountInput> = {}): SellerAccountInput => ({
  currency: 'LKR',
  creditLimit: z,
  deliveryCharges: z,
  sellerMargin: z,
  serviceFees: z,
  codCollected: z,
  adjustments: z,
  ...over,
});

describe('a shortfall carried from the last statement', () => {
  it('is a debt on the account, not only a line on the statement', () => {
    // The parcels behind it are on a settlement and out of the open set, so
    // the balance would otherwise read zero while the seller genuinely owes.
    const a = sellerAccount(input({ carryForward: rs('-390.00') }));
    expect(a.balance.minor).toBe(rs('-390.00').minor);
    expect(a.outstanding.minor).toBe(rs('390.00').minor);
    expect(a.breakdown.carryForward.minor).toBe(rs('-390.00').minor);
  });

  it('counts against the credit limit like any other debt', () => {
    const a = sellerAccount(input({ creditLimit: rs('500.00'), carryForward: rs('-450.00') }));
    expect(checkCredit(a, rs('80.00')).ok).toBe(false);
  });

  it('is absent by default, so nothing changes for a seller who never ran short', () => {
    expect(sellerAccount(input()).breakdown.carryForward.minor).toBe(0n);
  });
});

describe('seller account position', () => {
  it('is zero for a seller who has never shipped', () => {
    const a = emptyAccount('LKR', rs('10000.00'));
    expect(a.balance.minor).toBe(0n);
    expect(a.outstanding.minor).toBe(0n);
    expect(a.blocked).toBe(false);
  });

  it('shows a debt when charges are not yet covered by cash', () => {
    // Booked, not delivered: the charge is incurred and nothing has come in.
    const a = sellerAccount(input({ deliveryCharges: rs('480.00'), sellerMargin: rs('90.00') }));
    expect(a.balance.minor).toBe(rs('-390.00').minor);
    expect(a.outstanding.minor).toBe(rs('390.00').minor);
  });

  it('flips in the seller’s favour once the cash is collected', () => {
    // A COD-inclusive parcel: goods 1500 + delivery 480 collected at the door.
    const a = sellerAccount(input({
      deliveryCharges: rs('480.00'), sellerMargin: rs('90.00'), codCollected: rs('1980.00'),
    }));
    expect(a.balance.minor).toBe(rs('1590.00').minor);
    expect(a.outstanding.minor).toBe(0n);
  });

  it('counts COD and return fees against the seller', () => {
    const a = sellerAccount(input({ deliveryCharges: rs('480.00'), serviceFees: rs('22.50') }));
    expect(a.outstanding.minor).toBe(rs('502.50').minor);
  });

  it('lets a credit adjustment pay the debt down and a debit deepen it', () => {
    const owed = input({ deliveryCharges: rs('1000.00') });
    expect(sellerAccount({ ...owed, adjustments: rs('400.00') }).outstanding.minor).toBe(rs('600.00').minor);
    expect(sellerAccount({ ...owed, adjustments: rs('-250.00') }).outstanding.minor).toBe(rs('1250.00').minor);
  });

  it('reports no limit rather than a limit of zero', () => {
    // Zero is what every seller had before the column existed. Treating it as
    // "may owe nothing" would have blocked all of them on deploy.
    const a = sellerAccount(input({ deliveryCharges: rs('9999.00'), creditLimit: z }));
    expect(a.available).toBeNull();
    expect(a.blocked).toBe(false);
  });

  it('reports the headroom left, and never a negative one', () => {
    expect(sellerAccount(input({ deliveryCharges: rs('400.00'), creditLimit: rs('1000.00') })).available!.minor)
      .toBe(rs('600.00').minor);
    expect(sellerAccount(input({ deliveryCharges: rs('5000.00'), creditLimit: rs('1000.00') })).available!.minor)
      .toBe(0n);
  });

  it('is blocked exactly when the limit is used up', () => {
    expect(sellerAccount(input({ deliveryCharges: rs('999.99'), creditLimit: rs('1000.00') })).blocked).toBe(false);
    expect(sellerAccount(input({ deliveryCharges: rs('1000.00'), creditLimit: rs('1000.00') })).blocked).toBe(true);
    expect(sellerAccount(input({ deliveryCharges: rs('1000.01'), creditLimit: rs('1000.00') })).blocked).toBe(true);
  });
});

describe('credit check on one more parcel', () => {
  const limited = sellerAccount(input({ deliveryCharges: rs('800.00'), creditLimit: rs('1000.00') }));

  it('allows a parcel that fits inside the remaining credit', () => {
    expect(checkCredit(limited, rs('200.00')).ok).toBe(true);
  });

  it('refuses the one that goes past it, and says by how much', () => {
    const v = checkCredit(limited, rs('300.00'));
    expect(v.ok).toBe(false);
    expect(v.outstanding.minor).toBe(rs('800.00').minor);
    expect(v.wouldBe.minor).toBe(rs('1100.00').minor);
    expect(v.reason).toBeTruthy();
  });

  it('allows anything when no limit is set', () => {
    const unlimited = sellerAccount(input({ deliveryCharges: rs('999999.00') }));
    expect(checkCredit(unlimited, rs('50000.00')).ok).toBe(true);
  });

  it('counts a recipient-paid parcel against the limit too', () => {
    // The charge is only covered once the parcel is delivered and the cash
    // collected. A failed delivery leaves it owed, so marking every parcel COD
    // must not be a way around the limit.
    const v = checkCredit(limited, rs('250.00'));
    expect(v.ok).toBe(false);
  });

  it('lets a parcel through that lands exactly on the limit', () => {
    expect(checkCredit(limited, rs('200.00')).wouldBe.minor).toBe(rs('1000.00').minor);
    expect(checkCredit(limited, rs('200.00')).ok).toBe(true);
  });
});

describe('cash the shop is holding for us', () => {
  it('is nothing when every parcel is paid at the door', () => {
    const a = sellerAccount(input({ deliveryCharges: rs('480.00'), sellerMargin: rs('90.00') }));
    expect(a.counterCash.collected.minor).toBe(0n);
    expect(a.counterCash.owed.minor).toBe(0n);
  });

  it('splits the counter takings into theirs and ours', () => {
    // Two sender-paid parcels at 480 each, 90 of which is the shop's margin.
    const a = sellerAccount(input({
      deliveryCharges: rs('960.00'), sellerMargin: rs('180.00'),
      senderPaidCharges: rs('960.00'), senderPaidMargin: rs('180.00'),
    }));
    expect(a.counterCash.collected.minor).toBe(rs('960.00').minor);
    expect(a.counterCash.yours.minor).toBe(rs('180.00').minor);
    expect(a.counterCash.owed.minor).toBe(rs('780.00').minor);
  });

  it('counts only the sender-paid slice when the shop does both', () => {
    const a = sellerAccount(input({
      deliveryCharges: rs('1440.00'), sellerMargin: rs('270.00'),
      senderPaidCharges: rs('480.00'), senderPaidMargin: rs('90.00'),
    }));
    expect(a.counterCash.collected.minor).toBe(rs('480.00').minor);
    expect(a.counterCash.owed.minor).toBe(rs('390.00').minor);
  });

  it('explains the outstanding balance on a shop that never took credit', () => {
    // Every parcel paid at the counter, none delivered yet: what they owe us
    // is exactly the platform's share of the cash in their till.
    const a = sellerAccount(input({
      deliveryCharges: rs('960.00'), sellerMargin: rs('180.00'),
      senderPaidCharges: rs('960.00'), senderPaidMargin: rs('180.00'),
    }));
    expect(a.outstanding.minor).toBe(a.counterCash.owed.minor);
  });

  it('never reports a negative amount owed', () => {
    // Reversals on a cancelled parcel can briefly leave margin above charge.
    const a = sellerAccount(input({ senderPaidCharges: rs('100.00'), senderPaidMargin: rs('150.00') }));
    expect(a.counterCash.owed.minor).toBe(0n);
  });
});

describe('what is due now (seller 7, Oct 2026)', () => {
  // Amasha Bookshop: prepaid counter parcels plus COD parcels whose COD is the
  // delivery charge itself. Three COD parcels on the road added Rs 1,342.50 to
  // "Pay LEOEX" although the recipient pays that at the door.
  const shop = input({
    deliveryCharges: rs('22910.00'), sellerMargin: rs('3105.00'),
    codCollected: rs('7040.00'), adjustments: rs('11150.00'),
    inFlight: rs('-1342.50'),
    senderPaidCharges: rs('13560.00'), senderPaidMargin: rs('1905.00'),
    paidIn: rs('11150.00'),
  });

  it('leaves parcels on the road out of what is payable, but not out of the credit position', () => {
    const a = sellerAccount(shop);
    expect(a.balance.minor).toBe(rs('-1615.00').minor);
    expect(a.outstanding.minor).toBe(rs('1615.00').minor);
    expect(a.payableNow.minor).toBe(rs('-272.50').minor);
    expect(a.dueNow.minor).toBe(rs('272.50').minor);
  });

  it('takes cash already handed in off what the till is holding', () => {
    const a = sellerAccount(shop);
    expect(a.counterCash.owed.minor).toBe(rs('11655.00').minor);
    expect(a.counterCash.stillHeld.minor).toBe(rs('505.00').minor);
  });

  it('owes nothing now when only parcels on the road are unpaid', () => {
    const a = sellerAccount(input({ deliveryCharges: rs('520.00'), sellerMargin: rs('72.50'), inFlight: rs('-447.50') }));
    expect(a.outstanding.minor).toBe(rs('447.50').minor);
    expect(a.dueNow.minor).toBe(0n);
  });
});
