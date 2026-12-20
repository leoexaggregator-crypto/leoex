import { describe, expect, it } from 'vitest';
import { fromDecimalString, money, toDecimalString } from '@avc/money';
import {
  buildStatement, isEligible, reconcile, summarise,
  type AdjustmentInput, type EligibleShipment, type OpenCodTransaction,
  type RemittanceLine, type SettlementConfig,
} from './settlement-builder.js';

const LKR = 'LKR';
const rs = (v: string) => fromDecimalString(v, LKR);
const zero = money(0n, LKR);
const NOW = new Date('2026-08-27T00:00:00Z');

const config: SettlementConfig = {
  sellerId: 14, cycle: 'WEEKLY',
  periodFrom: new Date('2026-08-17T00:00:00Z'),
  periodTo: new Date('2026-08-24T00:00:00Z'),
  currency: LKR, holdDays: 2, carryForwardIn: zero, now: NOW,
};

function shipment(o: Partial<EligibleShipment> & { trackingNumber: string }): EligibleShipment {
  return {
    shipmentId: 1,
    deliveredAt: new Date('2026-08-20T10:00:00Z'),
    codCollected: rs('12475.00'),
    codRemitted: true,
    codRemittedAt: new Date('2026-08-21T10:00:00Z'),
    sellerMargin: rs('50.00'),
    deliveryChargeOwedBySeller: zero,
    codFee: rs('120.00'),
    returnFee: zero,
    isDisputed: false,
    ...o,
  };
}

describe('settlement eligibility — the control that protects working capital', () => {
  it('excludes a delivered shipment whose COD the carrier has not remitted', () => {
    const result = isEligible(
      shipment({ trackingNumber: 'AVC-2026-000458', codRemitted: false, codRemittedAt: null }),
      config,
    );
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/not remitted/);
  });

  it('excludes a shipment still inside the hold period', () => {
    const result = isEligible(
      shipment({ trackingNumber: 'X', codRemittedAt: new Date('2026-08-26T12:00:00Z') }),
      config,
    );
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/Held until/);
  });

  it('includes it once the hold has elapsed', () => {
    expect(isEligible(shipment({ trackingNumber: 'X' }), config).eligible).toBe(true);
  });

  it('excludes a shipment another settlement already carries — it is paid once', () => {
    const s = shipment({ trackingNumber: 'LX-DUP', codRemitted: true, codRemittedAt: new Date('2026-08-20T00:00:00Z'), settledInSettlementId: 41n });
    const result = isEligible(s, config);
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/settlement #41/);
    const statement = buildStatement([s], [], config);
    expect(statement.shipmentCount).toBe(0);
    expect(statement.net.minor).toBe(0n);
    expect(statement.excluded).toEqual([{ trackingNumber: 'LX-DUP', reason: 'Already included in settlement #41' }]);
  });

  it('excludes a disputed COD entirely', () => {
    const result = isEligible(shipment({ trackingNumber: 'X', isDisputed: true }), config);
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/dispute/);
  });

  it('excludes an undelivered shipment', () => {
    expect(isEligible(shipment({ trackingNumber: 'X', deliveredAt: null }), config).eligible).toBe(false);
  });

  it('settles a prepaid shipment without waiting on any remittance', () => {
    const prepaid = shipment({
      trackingNumber: 'X', codCollected: zero, codRemitted: false, codRemittedAt: null,
      codFee: zero, sellerMargin: rs('50.00'),
    });
    expect(isEligible(prepaid, config).eligible).toBe(true);
  });
});

describe('statement construction', () => {
  it('produces the net payable from the specification example', () => {
    const statement = buildStatement([shipment({ trackingNumber: 'AVC-2026-000458' })], [], config);
    // 12,475 + 50 margin - 120 COD fee = 12,405
    expect(toDecimalString(statement.gross)).toBe('12525.00');
    expect(toDecimalString(statement.deductions)).toBe('120.00');
    expect(toDecimalString(statement.net)).toBe('12405.00');
    expect(statement.shipmentCount).toBe(1);
  });

  it('records why each excluded shipment was left out', () => {
    const statement = buildStatement([
      shipment({ trackingNumber: 'AVC-2026-000458' }),
      shipment({ shipmentId: 2, trackingNumber: 'AVC-2026-000459', codRemitted: false, codRemittedAt: null }),
    ], [], config);
    expect(statement.shipmentCount).toBe(1);
    expect(statement.excluded).toHaveLength(1);
    expect(statement.excluded[0]!.trackingNumber).toBe('AVC-2026-000459');
  });

  it('emits one line per charge, each naming its tracking number', () => {
    const statement = buildStatement([shipment({ trackingNumber: 'AVC-2026-000458' })], [], config);
    const types = statement.lines.map((l) => l.type);
    expect(types).toContain('COD_COLLECTED');
    expect(types).toContain('SELLER_MARGIN');
    expect(types).toContain('COD_FEE');
    for (const line of statement.lines) expect(line.description).toContain('AVC-2026-000458');
  });

  it('deducts a return fee', () => {
    const statement = buildStatement([
      shipment({ trackingNumber: 'X', codCollected: zero, codFee: zero, sellerMargin: zero, returnFee: rs('210.00') }),
    ], [], config);
    expect(toDecimalString(statement.net)).toBe('0.00');
    expect(toDecimalString(statement.carryForwardOut)).toBe('-210.00');
  });

  it('never pays a negative statement — it carries forward instead', () => {
    const statement = buildStatement([
      shipment({ trackingNumber: 'X', codCollected: rs('100.00'), codFee: rs('500.00'), sellerMargin: zero }),
    ], [], config);
    expect(toDecimalString(statement.net)).toBe('0.00');
    expect(toDecimalString(statement.carryForwardOut)).toBe('-400.00');
  });

  it('applies a brought-forward shortfall to the next cycle', () => {
    const statement = buildStatement(
      [shipment({ trackingNumber: 'X' })],
      [],
      { ...config, carryForwardIn: rs('-400.00') },
    );
    expect(toDecimalString(statement.net)).toBe('12005.00');
  });

  it('holds a payout below the minimum rather than paying a trivial amount', () => {
    const statement = buildStatement(
      [shipment({ trackingNumber: 'X', codCollected: rs('100.00'), codFee: zero, sellerMargin: zero })],
      [],
      { ...config, minimumPayoutMinor: 50_000n },
    );
    expect(toDecimalString(statement.net)).toBe('0.00');
    expect(toDecimalString(statement.carryForwardOut)).toBe('100.00');
  });

  it('accumulates many shipments', () => {
    const shipments = Array.from({ length: 20 }, (_, i) => shipment({
      shipmentId: i + 1, trackingNumber: `AVC-2026-${String(i + 1).padStart(6, '0')}`,
    }));
    const statement = buildStatement(shipments, [], config);
    expect(statement.shipmentCount).toBe(20);
    expect(toDecimalString(statement.net)).toBe('248100.00');
  });
});

describe('adjustments require approval', () => {
  const approved: AdjustmentInput = {
    id: 1, amount: rs('500.00'), direction: 'CREDIT', reasonCode: 'GOODWILL',
    note: 'Goodwill credit', approvedBy: 9,
  };
  const unapproved: AdjustmentInput = { ...approved, id: 2, approvedBy: null };

  it('applies an approved credit', () => {
    const statement = buildStatement([shipment({ trackingNumber: 'X' })], [approved], config);
    expect(toDecimalString(statement.adjustments)).toBe('500.00');
    expect(toDecimalString(statement.net)).toBe('12905.00');
  });

  it('ignores an unapproved adjustment entirely — two-person control', () => {
    const statement = buildStatement([shipment({ trackingNumber: 'X' })], [unapproved], config);
    expect(toDecimalString(statement.adjustments)).toBe('0.00');
    expect(toDecimalString(statement.net)).toBe('12405.00');
  });

  it('applies an approved debit as a negative', () => {
    const statement = buildStatement([shipment({ trackingNumber: 'X' })], [
      { ...approved, direction: 'DEBIT' },
    ], config);
    expect(toDecimalString(statement.adjustments)).toBe('-500.00');
    expect(toDecimalString(statement.net)).toBe('11905.00');
  });
});

describe('statement summary', () => {
  it('reads as a statement a seller can check by hand', () => {
    const lines = summarise(buildStatement([shipment({ trackingNumber: 'X' })], [], config));
    expect(lines.join('\n')).toContain('Net payable');
    expect(lines.join('\n')).toContain('Rs. 12405.00');
  });
});

// ─── reconciliation ────────────────────────────────────────────────────────

const open: OpenCodTransaction[] = [
  { id: 1, trackingNumber: 'AVC-2026-000458', awb: 'DHL123456789', expected: rs('12475.00') },
  { id: 2, trackingNumber: 'AVC-2026-000459', awb: 'DHL123456790', expected: rs('3200.00') },
  { id: 3, trackingNumber: 'AVC-2026-000460', awb: null, expected: rs('890.00') },
];

describe('remittance reconciliation', () => {
  it('matches on our tracking number', () => {
    const result = reconcile(
      [{ reference: 'AVC-2026-000458', amount: rs('12475.00'), rawRow: 1 }],
      open, LKR,
    );
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0]!.matchedBy).toBe('TRACKING');
    expect(result.matched[0]!.varianceMinor).toBe(0n);
  });

  it('matches on the carrier AWB when that is what the file carries', () => {
    const result = reconcile(
      [{ reference: 'DHL123456790', amount: rs('3200.00'), rawRow: 1 }],
      open, LKR,
    );
    expect(result.matched[0]!.matchedBy).toBe('AWB');
    expect(result.matched[0]!.transaction.id).toBe(2);
  });

  it('tolerates the formatting carriers actually send', () => {
    for (const reference of ['avc-2026-000458', 'AVC 2026 000458', ' AVC2026000458 ']) {
      const result = reconcile([{ reference, amount: rs('12475.00'), rawRow: 1 }], open, LKR);
      expect(result.matched, reference).toHaveLength(1);
    }
  });

  it('reports a short payment as a positive variance without hiding it', () => {
    const result = reconcile(
      [{ reference: 'AVC-2026-000458', amount: rs('12000.00'), rawRow: 1 }],
      open, LKR,
    );
    expect(toDecimalString(money(result.matched[0]!.varianceMinor, LKR))).toBe('475.00');
    expect(toDecimalString(money(result.totalVarianceMinor, LKR))).toBe('475.00');
  });

  it('surfaces a payment for something we do not recognise', () => {
    const result = reconcile(
      [{ reference: 'UNKNOWN-999', amount: rs('500.00'), rawRow: 1 }],
      open, LKR,
    );
    expect(result.unmatchedLines).toHaveLength(1);
    expect(result.matched).toHaveLength(0);
  });

  it('surfaces collected COD the carrier did not pay for — the money at risk', () => {
    const result = reconcile(
      [{ reference: 'AVC-2026-000458', amount: rs('12475.00'), rawRow: 1 }],
      open, LKR,
    );
    expect(result.unmatchedTransactions.map((t) => t.id)).toEqual([2, 3]);
  });

  it('does not let one remittance line consume the same transaction twice', () => {
    const result = reconcile([
      { reference: 'AVC-2026-000458', amount: rs('12475.00'), rawRow: 1 },
      { reference: 'DHL123456789', amount: rs('12475.00'), rawRow: 2 },
    ], open, LKR);
    expect(result.matched).toHaveLength(1);
    expect(result.unmatchedLines).toHaveLength(1);
  });

  it('totals a full file correctly', () => {
    const lines: RemittanceLine[] = [
      { reference: 'AVC-2026-000458', amount: rs('12475.00'), rawRow: 1 },
      { reference: 'DHL123456790', amount: rs('3200.00'), rawRow: 2 },
      { reference: 'AVC-2026-000460', amount: rs('890.00'), rawRow: 3 },
    ];
    const result = reconcile(lines, open, LKR);
    expect(result.matched).toHaveLength(3);
    expect(toDecimalString(result.totalReceived)).toBe('16565.00');
    expect(toDecimalString(result.totalExpected)).toBe('16565.00');
    expect(result.totalVarianceMinor).toBe(0n);
    expect(result.unmatchedTransactions).toHaveLength(0);
  });
});

describe('delivery charge on the statement — the audit fix', () => {
  it('a COD-inclusive parcel nets to goods plus the seller margin', () => {
    // Rider collected goods 1,500 + delivery 480; delivery = 300 freight + 90 platform + 90 seller share.
    const st = buildStatement([shipment({ trackingNumber: 'LEO-1', codCollected: rs('1980.00'), sellerMargin: rs('90.00'), deliveryChargeOwedBySeller: rs('480.00'), codFee: rs('22.50') })], [], config);
    expect(toDecimalString(st.net)).toBe('1567.50');
  });
  it('a seller-paid parcel nets to goods less freight and the platform share', () => {
    const st = buildStatement([shipment({ trackingNumber: 'LEO-2', codCollected: rs('1500.00'), sellerMargin: rs('90.00'), deliveryChargeOwedBySeller: rs('480.00'), codFee: zero })], [], config);
    expect(toDecimalString(st.net)).toBe('1110.00');
  });
  it('a prepaid parcel leaves the seller owing the delivery charge less their margin, carried forward', () => {
    const st = buildStatement([shipment({ trackingNumber: 'LEO-3', codCollected: zero, codRemitted: false, codRemittedAt: null, sellerMargin: rs('90.00'), deliveryChargeOwedBySeller: rs('480.00'), codFee: zero })], [], config);
    expect(toDecimalString(st.net)).toBe('0.00');
    expect(toDecimalString(st.carryForwardOut)).toBe('-390.00');
  });
});

describe('a parcel that came back still has to reach a statement', () => {
  // Returned: never delivered, no COD, the seller owes the outbound freight
  // and the return fee.
  const returned = () => shipment({
    trackingNumber: 'AVC-2026-000900',
    deliveredAt: null,
    closedAt: new Date('2026-08-20T10:00:00Z'),
    codCollected: zero, codRemitted: false, codRemittedAt: null,
    sellerMargin: zero, codFee: zero,
    deliveryChargeOwedBySeller: rs('350.00'),
    returnFee: rs('300.00'),
  });

  it('is eligible once it is closed, not only once it is delivered', () => {
    expect(isEligible(returned(), config).eligible).toBe(true);
  });

  it('used to be excluded forever, which is why its return fee was never collected', () => {
    // The old rule: no deliveredAt, no statement, ever.
    const withoutClosedAt = { ...returned(), closedAt: null };
    expect(isEligible(withoutClosedAt, config).eligible).toBe(false);
    expect(isEligible(withoutClosedAt, config).reason).toMatch(/in transit/);
  });

  it('is held back when it only closed after the period ended', () => {
    const late = { ...returned(), closedAt: new Date('2026-08-26T10:00:00Z') };
    expect(isEligible(late, config).eligible).toBe(false);
    expect(isEligible(late, config).reason).toMatch(/Closed after/);
  });

  it('deducts the freight and the return fee, and credits nothing', () => {
    const statement = buildStatement([returned()], [], config);
    expect(toDecimalString(statement.gross)).toBe('0.00');
    expect(toDecimalString(statement.deductions)).toBe('650.00');
    // A statement that cannot pay carries the shortfall forward rather than
    // clawing it back.
    expect(toDecimalString(statement.net)).toBe('0.00');
    expect(toDecimalString(statement.carryForwardOut)).toBe('-650.00');
  });

  it('names the deduction for what it is, so the seller can read the line', () => {
    const statement = buildStatement([returned()], [], config);
    const line = statement.lines.find((l) => l.type === 'DELIVERY_CHARGE')!;
    expect(line.description).toMatch(/Outbound freight \(not delivered\)/);
  });

  it('nets a returned parcel against a delivered one in the same period', () => {
    const delivered = shipment({
      trackingNumber: 'AVC-2026-000901',
      shipmentId: 2,
      deliveryChargeOwedBySeller: rs('475.00'),
    });
    const statement = buildStatement([delivered, returned()], [], config);
    // 12,475 collected + 50 margin − 475 delivery − 120 COD fee − 350 freight − 300 return fee
    expect(toDecimalString(statement.net)).toBe('11280.00');
    expect(statement.shipmentCount).toBe(2);
  });
});
