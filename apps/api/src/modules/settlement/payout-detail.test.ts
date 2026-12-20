import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { buildStatement, type EligibleShipment, type SettlementConfig } from './settlement-builder.js';
import { payoutDetail } from './payout-detail.js';

const rs = (n: string) => money(BigInt(n.replace('.', '')), 'LKR');
const NOW = new Date('2026-09-07T04:30:00Z');

const config: SettlementConfig = {
  sellerId: 3, cycle: 'WEEKLY',
  periodFrom: new Date('2026-08-30T18:30:00Z'),
  periodTo: new Date('2026-09-06T18:30:00Z'),
  currency: 'LKR', holdDays: 2, carryForwardIn: rs('0.00'), now: NOW,
};

const parcel = (over: Partial<EligibleShipment> = {}): EligibleShipment => ({
  shipmentId: 1n,
  trackingNumber: 'LEO-2026-000001',
  deliveredAt: new Date('2026-09-02T06:00:00Z'),
  codCollected: rs('0.00'),
  codRemitted: true,
  codRemittedAt: new Date('2026-09-03T06:00:00Z'),
  sellerMargin: rs('0.00'),
  deliveryChargeOwedBySeller: rs('0.00'),
  codFee: rs('0.00'),
  returnFee: rs('0.00'),
  isDisputed: false,
  ...over,
});

/** A COD parcel: goods 1500 + delivery 480 collected at the door, 90 of it the seller's. */
const codParcel = (tn: string, over: Partial<EligibleShipment> = {}) => parcel({
  shipmentId: BigInt(tn.slice(-3)),
  trackingNumber: tn,
  codCollected: rs('1980.00'),
  sellerMargin: rs('90.00'),
  deliveryChargeOwedBySeller: rs('480.00'),
  ...over,
});

describe('a payout, arranged per parcel', () => {
  it('puts one row per parcel with the money broken out', () => {
    const st = buildStatement([codParcel('LEO-2026-000101')], [], config);
    const d = payoutDetail(st);

    expect(d.parcels).toHaveLength(1);
    expect(d.parcels[0]).toMatchObject({
      tracking_number: 'LEO-2026-000101',
      cod_collected_minor: rs('1980.00').minor.toString(),
      seller_margin_minor: rs('90.00').minor.toString(),
      delivery_charge_minor: rs('480.00').minor.toString(),
    });
    // 1980 + 90 − 480.
    expect(d.parcels[0].net_minor).toBe(rs('1590.00').minor.toString());
  });

  it('adds up to exactly the statement it is detailing', () => {
    const st = buildStatement(
      [codParcel('LEO-2026-000101'), codParcel('LEO-2026-000102'), codParcel('LEO-2026-000103')],
      [], config,
    );
    const d = payoutDetail(st);

    const fromParcels = d.parcels.reduce((a, p) => a + BigInt(p.net_minor), 0n);
    expect(fromParcels).toBe(BigInt(d.totals.net_minor));
    // The point of deriving it from the statement rather than re-querying: a
    // detail view can never disagree with the total it explains.
    expect(d.totals.gross_minor).toBe(st.gross.minor.toString());
    expect(d.totals.deductions_minor).toBe(st.deductions.minor.toString());
  });

  it('leads with the parcels that explain most of the payout', () => {
    const st = buildStatement([
      codParcel('LEO-2026-000101', { codCollected: rs('500.00') }),
      codParcel('LEO-2026-000102', { codCollected: rs('9000.00') }),
      codParcel('LEO-2026-000103', { codCollected: rs('2000.00') }),
    ], [], config);
    expect(payoutDetail(st).parcels.map((p) => p.tracking_number))
      .toEqual(['LEO-2026-000102', 'LEO-2026-000103', 'LEO-2026-000101']);
  });

  it('keeps the sale and the delivery charge apart in what the rider handed in', () => {
    // The rider took Rs 1,980 in one handful: Rs 1,500 of it is the shop's
    // sale and Rs 480 is the delivery. Showing the total as "COD" and then
    // deducting the charge reads as if delivery came out of the sale.
    const st = buildStatement([codParcel('LEO-2026-000101')], [], config);
    const d = payoutDetail(st, new Map(), new Map([['LEO-2026-000101', rs('1500.00').minor]]));
    expect(d.parcels[0].goods_minor).toBe(rs('1500.00').minor.toString());
    expect(d.parcels[0].delivery_at_door_minor).toBe(rs('480.00').minor.toString());
    // …and they still add back up to what was collected.
    expect(BigInt(d.parcels[0].goods_minor) + BigInt(d.parcels[0].delivery_at_door_minor))
      .toBe(BigInt(d.parcels[0].cod_collected_minor));
  });

  it('shows nothing collected at the door when the sender already paid', () => {
    // Sender-paid: the rider takes the sale only, so the whole collection is
    // goods and the delivery half is zero.
    const st = buildStatement([codParcel('LEO-2026-000102', { codCollected: rs('1500.00') })], [], config);
    const d = payoutDetail(st, new Map(), new Map([['LEO-2026-000102', rs('1500.00').minor]]));
    expect(d.parcels[0].goods_minor).toBe(rs('1500.00').minor.toString());
    expect(d.parcels[0].delivery_at_door_minor).toBe('0');
  });

  it('shows the delivery date when it is known', () => {
    const delivered = new Date('2026-09-02T06:00:00Z');
    const st = buildStatement([codParcel('LEO-2026-000101', { deliveredAt: delivered })], [], config);
    const d = payoutDetail(st, new Map([['LEO-2026-000101', delivered]]));
    expect(d.parcels[0].delivered_at).toEqual(delivered);
  });

  it('keeps adjustments apart from parcels — they belong to no parcel', () => {
    const st = buildStatement([codParcel('LEO-2026-000101')], [{
      id: 1, amount: rs('480.00'), direction: 'CREDIT',
      reasonCode: 'SELLER_REMITTANCE', note: 'Cash received from you — Cash · RCP-0042', approvedBy: 9,
    }], config);
    const d = payoutDetail(st);

    expect(d.parcels).toHaveLength(1);
    expect(d.adjustments).toEqual([{
      type: 'ADJUSTMENT_CREDIT',
      description: 'Cash received from you — Cash · RCP-0042',
      amount_minor: rs('480.00').minor.toString(),
    }]);
  });
});

describe('the parcels that were left out', () => {
  it('counts them by reason, which is the readable shape', () => {
    const st = buildStatement([
      codParcel('LEO-2026-000101'),
      // Delivered, but the carrier has not paid us for it.
      codParcel('LEO-2026-000102', { codRemitted: false, codRemittedAt: null }),
      codParcel('LEO-2026-000103', { codRemitted: false, codRemittedAt: null }),
      // Never delivered.
      codParcel('LEO-2026-000104', { deliveredAt: null }),
    ], [], config);
    const d = payoutDetail(st);

    expect(d.totals.parcels).toBe(1);
    expect(d.held_summary).toEqual([
      { reason: 'Carrier has not remitted this COD yet', count: 2 },
      { reason: 'Still in transit', count: 1 },
    ]);
    expect(d.held).toHaveLength(3);
  });

  it('is empty when everything qualified', () => {
    const d = payoutDetail(buildStatement([codParcel('LEO-2026-000101')], [], config));
    expect(d.held).toEqual([]);
    expect(d.held_summary).toEqual([]);
  });
});

describe('a payout that pays nothing', () => {
  it('still explains itself, and names what carries forward', () => {
    // A week of returns: fees charged, no cash collected.
    const st = buildStatement(
      [parcel({ trackingNumber: 'LEO-2026-000201', returnFee: rs('300.00'), deliveredAt: new Date('2026-09-02T06:00:00Z') })],
      [], config,
    );
    const d = payoutDetail(st);

    expect(d.totals.net_minor).toBe('0');
    expect(d.totals.carry_forward_out_minor).toBe(rs('-300.00').minor.toString());
    expect(d.parcels[0].return_fee_minor).toBe(rs('300.00').minor.toString());
    expect(d.parcels[0].net_minor).toBe(rs('-300.00').minor.toString());
  });
});
