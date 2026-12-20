import { describe, expect, it } from 'vitest';
import { fromDecimalString, money, toDecimalString } from '@avc/money';
import {
  LedgerError, accountBalances, accountKey, assertBalanced, ledgerSumsToZero,
  carrierPayable, outstandingCod, platformRevenue, postCarrierPayment, postCodCollection,
  postPrepaidDelivery, postRemittance, postReturnFee, postReturnFeeWaiver, postSettlementPayout,
  postUndeliveredLeg, reverse, sellerPayable,
  type LedgerTransaction,
} from './ledger.js';

const LKR = 'LKR';
const rs = (v: string) => fromDecimalString(v, LKR);
const AT = new Date('2026-08-27T10:00:00Z');

// The worked example from the specification.
const collection = () => postCodCollection({
  shipmentId: 8841,
  sellerId: 14,
  courierId: 7,
  codCollected: rs('12475.00'),   // goods 12,000 + delivery 475
  courierCost: rs('350.00'),
  platformMargin: rs('75.00'),
  sellerMargin: rs('50.00'),
  codFee: rs('120.00'),
  postedAt: AT,
});

describe('transaction validity', () => {
  it('rejects a transaction with no legs', () => {
    expect(() => assertBalanced({ transactionId: 't', sourceType: 'X', sourceId: 1, legs: [], postedAt: AT }))
      .toThrow(/no legs/);
  });

  it('rejects a zero-amount leg, which is always a bug', () => {
    expect(() => assertBalanced({
      transactionId: 't', sourceType: 'X', sourceId: 1, postedAt: AT,
      legs: [{ debit: { code: 'PLATFORM_CASH' }, credit: { code: 'PLATFORM_REVENUE' }, amount: money(0n, LKR), memo: 'z' }],
    })).toThrow(/Zero-amount leg/);
  });

  it('rejects a negative leg and says to flip the accounts instead', () => {
    expect(() => assertBalanced({
      transactionId: 't', sourceType: 'X', sourceId: 1, postedAt: AT,
      legs: [{ debit: { code: 'PLATFORM_CASH' }, credit: { code: 'PLATFORM_REVENUE' }, amount: money(-100n, LKR), memo: 'n' }],
    })).toThrow(/reverse the debit and credit/);
  });

  it('rejects a leg that debits and credits the same account', () => {
    expect(() => assertBalanced({
      transactionId: 't', sourceType: 'X', sourceId: 1, postedAt: AT,
      legs: [{
        debit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: 14 },
        credit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: 14 },
        amount: money(100n, LKR), memo: 'self',
      }],
    })).toThrow(/same account/);
  });

  it('allows a transfer between two sellers sub-accounts of the same code', () => {
    expect(() => assertBalanced({
      transactionId: 't', sourceType: 'X', sourceId: 1, postedAt: AT,
      legs: [{
        debit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: 14 },
        credit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: 15 },
        amount: money(100n, LKR), memo: 'transfer',
      }],
    })).not.toThrow();
  });

  it('rejects a transaction that mixes currencies', () => {
    expect(() => assertBalanced({
      transactionId: 't', sourceType: 'X', sourceId: 1, postedAt: AT,
      legs: [
        { debit: { code: 'PLATFORM_CASH' }, credit: { code: 'PLATFORM_REVENUE' }, amount: money(100n, 'LKR'), memo: 'a' },
        { debit: { code: 'PLATFORM_CASH' }, credit: { code: 'PLATFORM_REVENUE' }, amount: money(100n, 'USD'), memo: 'b' },
      ],
    })).toThrow(/mixes currencies/);
  });
});

describe('COD collection — the specification worked example', () => {
  it('pays the seller 11,930.00', () => {
    const txn = collection();
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('11930.00');
  });

  it('owes the carrier its freight', () => {
    const balances = accountBalances([collection()], LKR);
    const carrierPayable = balances.get(accountKey({ code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: 7 }))!;
    expect(toDecimalString(money(-carrierPayable.minor, LKR))).toBe('350.00');
  });

  it('books platform revenue of margin plus COD fee', () => {
    expect(toDecimalString(platformRevenue([collection()], LKR))).toBe('195.00');
  });

  it('holds the whole collected amount as receivable from the carrier', () => {
    expect(toDecimalString(outstandingCod([collection()], 7, LKR))).toBe('12475.00');
  });

  it('balances to zero — every rupee is accounted for', () => {
    expect(ledgerSumsToZero([collection()], LKR)).toBe(true);
  });

  it('does not pay the seller in cash until the carrier remits', () => {
    const balances = accountBalances([collection()], LKR);
    expect(balances.get(accountKey({ code: 'PLATFORM_CASH' }))).toBeUndefined();
  });

  it('books an underwater COD as a debt on the seller instead of refusing the delivery', () => {
    const txn = postCodCollection({
      shipmentId: 1, sellerId: 14, courierId: 7,
      codCollected: rs('100.00'),
      courierCost: rs('350.00'), platformMargin: rs('75.00'),
      sellerMargin: rs('0.00'), codFee: rs('0.00'), postedAt: AT,
    });
    expect(ledgerSumsToZero([txn], LKR)).toBe(true);
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('-325.00');
    expect(toDecimalString(outstandingCod([txn], 7, LKR))).toBe('100.00');
  });

  it('omits the COD fee leg entirely when the plan waives it', () => {
    const txn = postCodCollection({
      shipmentId: 1, sellerId: 14, courierId: 7,
      codCollected: rs('12475.00'), courierCost: rs('350.00'),
      platformMargin: rs('75.00'), sellerMargin: rs('50.00'),
      codFee: rs('0.00'), postedAt: AT,
    });
    expect(txn.legs.some((l) => l.memo.includes('COD handling'))).toBe(false);
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('12050.00');
  });
});

describe('remittance and reconciliation', () => {
  it('clears an exact remittance with no variance', () => {
    const result = postRemittance({
      remittanceId: 1, courierId: 7,
      expected: rs('12475.00'), received: rs('12475.00'), postedAt: AT,
    });
    expect(result.varianceMinor).toBe(0n);
    expect(result.requiresDispute).toBe(false);
    expect(result.transaction.legs).toHaveLength(1);
  });

  it('leaves the carrier receivable at zero after full settlement of the cycle', () => {
    const txns = [collection(), postRemittance({
      remittanceId: 1, courierId: 7,
      expected: rs('12475.00'), received: rs('12475.00'), postedAt: AT,
    }).transaction];
    expect(toDecimalString(outstandingCod(txns, 7, LKR))).toBe('0.00');
    expect(ledgerSumsToZero(txns, LKR)).toBe(true);
  });

  it('parks a shortfall in COD_VARIANCE rather than absorbing it', () => {
    const result = postRemittance({
      remittanceId: 2, courierId: 7,
      expected: rs('12475.00'), received: rs('12000.00'), postedAt: AT,
    });
    expect(toDecimalString(money(result.varianceMinor, LKR))).toBe('475.00');
    const balances = accountBalances([result.transaction], LKR);
    expect(toDecimalString(balances.get(accountKey({ code: 'COD_VARIANCE' }))!)).toBe('475.00');
  });

  it('does not touch seller payable when a carrier short-pays', () => {
    const txns = [collection(), postRemittance({
      remittanceId: 2, courierId: 7,
      expected: rs('12475.00'), received: rs('12000.00'), postedAt: AT,
    }).transaction];
    // The seller is still owed the full amount; the shortfall is the platform's
    // dispute with the carrier, not the seller's problem.
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('11930.00');
  });

  it('raises a dispute beyond tolerance and absorbs within it', () => {
    const small = postRemittance({
      remittanceId: 3, courierId: 7, expected: rs('12475.00'), received: rs('12474.50'),
      postedAt: AT, toleranceMinor: 100n,
    });
    expect(small.requiresDispute).toBe(false);

    const large = postRemittance({
      remittanceId: 4, courierId: 7, expected: rs('12475.00'), received: rs('12000.00'),
      postedAt: AT, toleranceMinor: 100n,
    });
    expect(large.requiresDispute).toBe(true);
  });

  it('handles an overpayment symmetrically', () => {
    const result = postRemittance({
      remittanceId: 5, courierId: 7, expected: rs('12000.00'), received: rs('12475.00'), postedAt: AT,
    });
    expect(result.varianceMinor).toBe(-47_500n);
    expect(ledgerSumsToZero([result.transaction], LKR)).toBe(true);
  });
});

describe('settlement payout', () => {
  it('clears the seller payable when paid', () => {
    const txns: LedgerTransaction[] = [
      collection(),
      postRemittance({ remittanceId: 1, courierId: 7, expected: rs('12475.00'), received: rs('12475.00'), postedAt: AT }).transaction,
      postSettlementPayout({ settlementId: 1, sellerId: 14, net: rs('11930.00'), postedAt: AT }),
    ];
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('0.00');
    expect(ledgerSumsToZero(txns, LKR)).toBe(true);
  });

  it('leaves platform cash equal to revenue less the carrier freight still owed', () => {
    const txns: LedgerTransaction[] = [
      collection(),
      postRemittance({ remittanceId: 1, courierId: 7, expected: rs('12475.00'), received: rs('12475.00'), postedAt: AT }).transaction,
      postSettlementPayout({ settlementId: 1, sellerId: 14, net: rs('11930.00'), postedAt: AT }),
    ];
    const cash = accountBalances(txns, LKR).get(accountKey({ code: 'PLATFORM_CASH' }))!;
    // 12,475 in, 11,930 out to the seller = 545 held; 350 of that is owed to
    // the carrier, leaving 195 of margin and fee.
    expect(toDecimalString(cash)).toBe('545.00');
  });
});

describe('return fee', () => {
  it('debits the seller and credits platform revenue', () => {
    const txns = [collection(), postReturnFee({ shipmentId: 8841, sellerId: 14, fee: rs('210.00'), postedAt: AT })];
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('11720.00');
    expect(toDecimalString(platformRevenue(txns, LKR))).toBe('405.00');
  });
});

describe('corrections are reversals, never edits', () => {
  it('reverses a transaction to exactly zero net effect', () => {
    const original = collection();
    const reversal = reverse(original, new Date('2026-08-28T10:00:00Z'), 'delivery disputed');
    expect(ledgerSumsToZero([original, reversal], LKR)).toBe(true);
    expect(toDecimalString(sellerPayable([original, reversal], 14, LKR))).toBe('0.00');
    expect(toDecimalString(outstandingCod([original, reversal], 7, LKR))).toBe('0.00');
  });

  it('records the reason on every reversed leg', () => {
    const reversal = reverse(collection(), AT, 'delivery disputed');
    for (const leg of reversal.legs) {
      expect(leg.memo).toContain('Reversal:');
      expect(leg.memo).toContain('delivery disputed');
    }
  });

  it('keeps the original transaction id discoverable from the reversal', () => {
    const reversal = reverse(collection(), AT, 'x');
    expect(reversal.transactionId).toBe('reverse-cod-collect-8841');
  });
});

describe('multi-shipment aggregation', () => {
  it('accumulates seller payable across many shipments', () => {
    const txns = [1, 2, 3].map((id) => postCodCollection({
      shipmentId: id, sellerId: 14, courierId: 7,
      codCollected: rs('1000.00'), courierCost: rs('300.00'),
      platformMargin: rs('60.00'), sellerMargin: rs('0.00'),
      codFee: rs('15.00'), postedAt: AT,
    }));
    // 1000 - 300 - 60 - 15 = 625 each
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('1875.00');
    expect(ledgerSumsToZero(txns, LKR)).toBe(true);
  });

  it('keeps two sellers balances independent', () => {
    const txns = [
      postCodCollection({ shipmentId: 1, sellerId: 14, courierId: 7, codCollected: rs('1000.00'), courierCost: rs('300.00'), platformMargin: rs('60.00'), sellerMargin: rs('0.00'), codFee: rs('0.00'), postedAt: AT }),
      postCodCollection({ shipmentId: 2, sellerId: 15, courierId: 7, codCollected: rs('2000.00'), courierCost: rs('400.00'), platformMargin: rs('80.00'), sellerMargin: rs('0.00'), codFee: rs('0.00'), postedAt: AT }),
    ];
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('640.00');
    expect(toDecimalString(sellerPayable(txns, 15, LKR))).toBe('1520.00');
  });

  it('keeps two carriers COD exposure independent — the risk metric that matters', () => {
    const txns = [
      postCodCollection({ shipmentId: 1, sellerId: 14, courierId: 7, codCollected: rs('1000.00'), courierCost: rs('300.00'), platformMargin: rs('60.00'), sellerMargin: rs('0.00'), codFee: rs('0.00'), postedAt: AT }),
      postCodCollection({ shipmentId: 2, sellerId: 14, courierId: 8, codCollected: rs('5000.00'), courierCost: rs('400.00'), platformMargin: rs('80.00'), sellerMargin: rs('0.00'), codFee: rs('0.00'), postedAt: AT }),
    ];
    expect(toDecimalString(outstandingCod(txns, 7, LKR))).toBe('1000.00');
    expect(toDecimalString(outstandingCod(txns, 8, LKR))).toBe('5000.00');
  });
});

describe('prepaid delivery, fees, returns — the postings the audit added', () => {
  it('a prepaid parcel debits the seller for freight plus platform margin and fees, and balances', () => {
    const txn = postPrepaidDelivery({ shipmentId: 9001, sellerId: 14, courierId: 7, courierCost: rs('300.00'), platformMargin: rs('90.00'), platformFees: rs('25.00'), postedAt: AT });
    expect(ledgerSumsToZero([txn], LKR)).toBe(true);
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('-415.00');
    expect(toDecimalString(platformRevenue([txn], LKR))).toBe('115.00');
    const carrier = accountBalances([txn], LKR).get(accountKey({ code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: 7 }))!;
    expect(toDecimalString(money(-carrier.minor, LKR))).toBe('300.00');
  });
  it('customer fees inside a COD collection are platform revenue, not seller money', () => {
    const txn = postCodCollection({ shipmentId: 9002, sellerId: 14, courierId: 7, codCollected: rs('1500.00'), courierCost: rs('300.00'), platformMargin: rs('90.00'), sellerMargin: rs('90.00'), codFee: rs('15.00'), platformFees: rs('20.00'), postedAt: AT });
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('1075.00');
    expect(toDecimalString(platformRevenue([txn], LKR))).toBe('125.00');
    expect(ledgerSumsToZero([txn], LKR)).toBe(true);
  });
  it('an accepted return charges the seller the fee and books the carrier leg as an expense', () => {
    const txn = postReturnFee({ shipmentId: 9003, sellerId: 14, courierId: 7, fee: rs('300.00'), courierCost: rs('265.00'), postedAt: AT });
    expect(txn.legs).toHaveLength(2);
    expect(toDecimalString(sellerPayable([txn], 14, LKR))).toBe('-300.00');
    expect(toDecimalString(platformRevenue([txn], LKR))).toBe('300.00');
    const expense = accountBalances([txn], LKR).get(accountKey({ code: 'CARRIER_EXPENSE' }))!;
    expect(toDecimalString(expense)).toBe('265.00');
    expect(ledgerSumsToZero([txn], LKR)).toBe(true);
  });
  it('a waived fee is given back to the seller while the carrier charge stands', () => {
    const txns = [
      postReturnFee({ shipmentId: 9004, sellerId: 14, courierId: 7, fee: rs('300.00'), courierCost: rs('265.00'), postedAt: AT }),
      postReturnFeeWaiver({ shipmentId: 9004, sellerId: 14, fee: rs('300.00'), postedAt: AT }),
    ];
    expect(toDecimalString(sellerPayable(txns, 14, LKR))).toBe('0.00');
    expect(toDecimalString(platformRevenue(txns, LKR))).toBe('0.00');
    expect(ledgerSumsToZero(txns, LKR)).toBe(true);
  });
});

// ─── The carrier side ──────────────────────────────────────────────────────

describe('paying a delivery company', () => {
  const owedToCarrier = () => postCodCollection({
    shipmentId: 1, sellerId: 14, courierId: 7,
    codCollected: rs('12475.00'), courierCost: rs('350.00'),
    platformMargin: rs('75.00'), sellerMargin: rs('50.00'), codFee: rs('120.00'), postedAt: AT,
  });

  it('closes the payable when we transfer the money', () => {
    const pay = postCarrierPayment({ paymentId: 1, courierId: 7, amount: rs('350.00'), method: 'BANK_TRANSFER', postedAt: AT });
    expect(toDecimalString(carrierPayable([owedToCarrier(), pay], 7, LKR))).toBe('0.00');
  });

  it('takes the cash out of the platform when we transfer', () => {
    const pay = postCarrierPayment({ paymentId: 1, courierId: 7, amount: rs('350.00'), method: 'BANK_TRANSFER', postedAt: AT });
    const cash = accountBalances([pay], LKR).get(accountKey({ code: 'PLATFORM_CASH' }))!;
    expect(toDecimalString(cash)).toBe('-350.00');
  });

  it('moves no cash when the carrier keeps its freight out of COD it holds', () => {
    const pay = postCarrierPayment({ paymentId: 2, courierId: 7, amount: rs('350.00'), method: 'NETTED_OFF_COD', postedAt: AT });
    const balances = accountBalances([owedToCarrier(), pay], LKR);
    expect(balances.get(accountKey({ code: 'PLATFORM_CASH' }))).toBeUndefined();
    // Their freight comes off what they are holding, not off our bank.
    expect(toDecimalString(outstandingCod([owedToCarrier(), pay], 7, LKR))).toBe('12125.00');
    expect(toDecimalString(carrierPayable([owedToCarrier(), pay], 7, LKR))).toBe('0.00');
  });

  it('books a written-off carrier bill as income, because a liability that vanishes is a gain', () => {
    const pay = postCarrierPayment({ paymentId: 3, courierId: 7, amount: rs('350.00'), method: 'WRITE_OFF', postedAt: AT });
    expect(toDecimalString(platformRevenue([pay], LKR))).toBe('350.00');
  });

  it('balances however it was paid', () => {
    for (const method of ['BANK_TRANSFER', 'CASH', 'CHEQUE', 'NETTED_OFF_COD', 'WRITE_OFF'] as const) {
      const pay = postCarrierPayment({ paymentId: 9, courierId: 7, amount: rs('350.00'), method, postedAt: AT });
      expect(ledgerSumsToZero([owedToCarrier(), pay], LKR)).toBe(true);
    }
  });
});

describe('a remittance the carrier has already taken its freight out of', () => {
  // They collected 10,000, kept 350 of freight, and sent 9,650.
  const netted = () => postRemittance({
    remittanceId: 5, courierId: 7,
    expected: rs('10000.00'), received: rs('9650.00'),
    freightNettedMinor: rs('350.00').minor, postedAt: AT, toleranceMinor: 100n,
  });

  it('is not a shortfall — the money went where it was owed', () => {
    expect(netted().varianceMinor).toBe(0n);
    expect(netted().requiresDispute).toBe(false);
  });

  it('would otherwise have imported as a 350.00 dispute against them', () => {
    const without = postRemittance({
      remittanceId: 5, courierId: 7,
      expected: rs('10000.00'), received: rs('9650.00'), postedAt: AT, toleranceMinor: 100n,
    });
    expect(toDecimalString(money(without.varianceMinor, LKR))).toBe('350.00');
    expect(without.requiresDispute).toBe(true);
  });

  it('clears the freight off their payable rather than our bank', () => {
    const balances = accountBalances([netted().transaction], LKR);
    const payable = balances.get(accountKey({ code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: 7 }))!;
    // Debit-positive: a debit on a liability reduces it.
    expect(toDecimalString(payable)).toBe('350.00');
    expect(toDecimalString(balances.get(accountKey({ code: 'PLATFORM_CASH' }))!)).toBe('9650.00');
  });

  it('still raises a dispute for a gap the freight does not explain', () => {
    const short = postRemittance({
      remittanceId: 6, courierId: 7,
      expected: rs('10000.00'), received: rs('9000.00'),
      freightNettedMinor: rs('350.00').minor, postedAt: AT, toleranceMinor: 100n,
    });
    expect(toDecimalString(money(short.varianceMinor, LKR))).toBe('650.00');
    expect(short.requiresDispute).toBe(true);
  });
});

describe('a parcel that went out and came back', () => {
  const leg = (billing: 'FULL' | 'FREIGHT_ONLY' | 'NONE') => postUndeliveredLeg({
    shipmentId: 77, sellerId: 14, courierId: 7,
    courierCost: rs('350.00'), platformMargin: rs('75.00'), platformFees: rs('25.00'),
    billing, postedAt: AT,
  });

  it('owes the carrier its freight whoever absorbs it', () => {
    for (const billing of ['FULL', 'FREIGHT_ONLY', 'NONE'] as const) {
      expect(toDecimalString(carrierPayable([leg(billing)], 7, LKR))).toBe('350.00');
    }
  });

  it('bills the seller freight only, by default', () => {
    // Negative: the seller owes us.
    expect(toDecimalString(sellerPayable([leg('FREIGHT_ONLY')], 14, LKR))).toBe('-350.00');
    expect(toDecimalString(platformRevenue([leg('FREIGHT_ONLY')], LKR))).toBe('0.00');
  });

  it('bills the whole delivery charge when the policy says the seller carries it', () => {
    expect(toDecimalString(sellerPayable([leg('FULL')], 14, LKR))).toBe('-450.00');
    expect(toDecimalString(platformRevenue([leg('FULL')], LKR))).toBe('100.00');
  });

  it('charges the seller nothing when we absorb it, and books it as our expense', () => {
    expect(toDecimalString(sellerPayable([leg('NONE')], 14, LKR))).toBe('0.00');
    const expense = accountBalances([leg('NONE')], LKR).get(accountKey({ code: 'CARRIER_EXPENSE' }))!;
    expect(toDecimalString(expense)).toBe('350.00');
  });

  it('balances in every mode', () => {
    for (const billing of ['FULL', 'FREIGHT_ONLY', 'NONE'] as const) {
      expect(ledgerSumsToZero([leg(billing)], LKR)).toBe(true);
    }
  });
});
