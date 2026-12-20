import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { buildOrderBook, orderBookCsv, orderMoney, parcelEarnings, sellerOrdersCsv, sellerOrdersHtml, sellerOrdersView, type OrderBookParcel } from './order-book.js';
import { buildStatement, type EligibleShipment } from './settlement-builder.js';
import { customerChargeOf, freightOf } from '../../common/charges.js';
import { outboundOwedBySeller } from './return-policy.js';

/** Freight 265, platform 60, seller 60 → a 385 charge. */
const CHARGES = [
  { type: 'COURIER_COST', amountMinor: 26500n, payee: 'COURIER' },
  { type: 'PLATFORM_MARGIN', amountMinor: 6000n, payee: 'PLATFORM' },
  { type: 'SELLER_MARGIN', amountMinor: 6000n, payee: 'SELLER' },
];
const at = (day: string) => new Date(`${day}T04:30:00Z`);

let seq = 0n;
const parcel = (over: Partial<OrderBookParcel> = {}): OrderBookParcel => {
  seq += 1n;
  return {
    shipmentId: seq, trackingNumber: `LEO-2026-${String(seq).padStart(6, '0')}`, status: 'DELIVERED',
    bookedAt: at('2026-09-01'), deliveredAt: at('2026-09-03'), closedAt: at('2026-09-03'),
    sellerId: 1, seller: 'Avishka Store', courier: 'DEX', recipient: 'Nimal', city: 'Kandy', reference: null,
    deliveryPayer: 'RECIPIENT', goodsMinor: 250000n, codCollectedMinor: 288500n, codExpectedMinor: 288500n, codStatus: 'REMITTED',
    charges: CHARGES, carrierAtFault: false, settlement: null, ...over,
  };
};

describe('order money', () => {
  it('splits a delivered COD parcel between carrier, shop and LEOEX', () => {
    const m = orderMoney(parcel(), 'FREIGHT_ONLY');
    expect(m).toMatchObject({ stage: 'DELIVERED', charge: 38500n, carrierCost: 26500n, sellerShare: 6000n, platformProfit: 6000n });
    // COD 2,885 − charge 385 + commission 60 = goods 2,500 + commission 60.
    expect(m.sellerNet).toBe(256000n);
  });

  it('nets a counter-paid parcel to goods less what the shop took in cash', () => {
    const m = orderMoney(parcel({ deliveryPayer: 'SENDER', codCollectedMinor: 250000n }), 'FREIGHT_ONLY');
    expect(m.sellerNet).toBe(250000n - 38500n + 6000n);
  });

  it('counts the COD fee as LEOEX income and a cost to the shop', () => {
    const m = orderMoney(parcel({ charges: [...CHARGES, { type: 'COD_FEE', amountMinor: 2500n, payee: 'PLATFORM' }] }), 'FREIGHT_ONLY');
    expect(m.platformProfit).toBe(8500n);
    expect(m.sellerNet).toBe(256000n - 2500n);
  });

  it('bills a returned parcel the policy slice plus the return fee', () => {
    const p = parcel({ status: 'RETURNED', deliveredAt: null, codCollectedMinor: 0n, charges: [...CHARGES, { type: 'RETURN_FEE', amountMinor: 30000n, payee: 'PLATFORM' }] });
    const m = orderMoney(p, 'FREIGHT_ONLY');
    expect(m).toMatchObject({ stage: 'CAME_BACK', charge: 26500n, carrierCost: 26500n, sellerShare: 0n, returnFee: 30000n });
    expect(m.sellerNet).toBe(-56500n);
    expect(m.platformProfit).toBe(30000n);
  });

  it('bills nothing on a carrier-at-fault return and LEOEX eats the freight', () => {
    const m = orderMoney(parcel({ status: 'RETURNED', deliveredAt: null, carrierAtFault: true }), 'FULL');
    expect(m.charge).toBe(0n);
    expect(m.sellerNet).toBe(0n);
    expect(m.platformProfit).toBe(-26500n);
  });

  it('leaves the rest of a counter-paid charge in the shop drawer when it comes back', () => {
    const m = orderMoney(parcel({ status: 'FAILED', deliveredAt: null, deliveryPayer: 'SENDER' }), 'FREIGHT_ONLY');
    expect(m.sellerShare).toBe(12000n);
  });

  it('moves nothing on a parcel cancelled before pickup', () => {
    const reversed = [...CHARGES, ...CHARGES.map((c) => ({ ...c, amountMinor: -c.amountMinor }))];
    expect(orderMoney(parcel({ status: 'CANCELLED', deliveredAt: null, charges: reversed }), 'FREIGHT_ONLY'))
      .toMatchObject({ stage: 'CANCELLED', sellerNet: 0n, platformProfit: 0n, carrierCost: 0n });
  });

  it('shows a moving parcel at what it will collect', () => {
    const m = orderMoney(parcel({ status: 'AT_HUB', deliveredAt: null, codCollectedMinor: 0n }), 'FREIGHT_ONLY');
    expect(m.stage).toBe('ON_THE_WAY');
    expect(m.sellerNet).toBe(256000n);
  });
});

describe('order book', () => {
  const parcels = [
    parcel(),
    parcel({ sellerId: 2, seller: 'Kamal Mobile', deliveryPayer: 'SENDER', codCollectedMinor: 0n, codExpectedMinor: 0n, goodsMinor: 0n }),
    parcel({ status: 'RETURNED', deliveredAt: null, codCollectedMinor: 0n }),
    parcel({ status: 'IN_TRANSIT', deliveredAt: null, codCollectedMinor: 0n, bookedAt: at('2026-09-05') }),
    parcel({ settlement: { id: 7n, status: 'PAID', paidAt: at('2026-09-10') } }),
    parcel({ status: 'CANCELLED', deliveredAt: null, charges: [] }),
  ];
  const book = buildOrderBook({ parcels, billing: 'FREIGHT_ONLY', from: '2026-09-01', to: '2026-09-30', currency: 'LKR' });

  it('keeps parcels on the road out of the earned totals', () => {
    expect(book.earned.parcels).toBe(5);
    expect(book.earned.cancelled).toBe(1);
    expect(book.expected.parcels).toBe(1);
    expect(book.expected.on_the_way).toBe(1);
    expect(book.earned.platform_profit_minor).toBe(String(6000n * 3n));
    expect(book.expected.seller_net_minor).toBe('256000');
  });

  it('counts only unpaid parcels as not settled', () => {
    const net = 256000n + (0n - 38500n + 6000n) + -26500n;
    expect(book.earned.seller_net_minor).toBe(String(net + 256000n));
    expect(book.earned.unsettled_minor).toBe(String(net));
  });

  it('totals by shop and by carrier add back to the whole', () => {
    const sum = (xs: { platform_profit_minor: string }[]) => xs.reduce((a, x) => a + BigInt(x.platform_profit_minor), 0n).toString();
    expect(sum(book.by_seller)).toBe(book.earned.platform_profit_minor);
    expect(sum(book.by_courier)).toBe(book.earned.platform_profit_minor);
    expect(book.by_seller.map((s) => s.seller)).toEqual(['Avishka Store', 'Kamal Mobile']);
  });

  it('agrees with the settlement statement on what the shop is owed', () => {
    const finished = parcels.filter((p) => !['IN_TRANSIT', 'CANCELLED'].includes(p.status) && !p.settlement && p.sellerId === 1);
    const eligible: EligibleShipment[] = finished.map((p) => {
      const delivered = p.deliveredAt != null;
      const line = (t: string) => p.charges.filter((c) => c.type === t).reduce((a, c) => a + c.amountMinor, 0n);
      return {
        shipmentId: p.shipmentId, trackingNumber: p.trackingNumber, deliveredAt: p.deliveredAt, closedAt: p.closedAt,
        codCollected: money(p.codCollectedMinor, 'LKR'), codRemitted: true, codRemittedAt: at('2026-09-03'),
        sellerMargin: money(delivered ? line('SELLER_MARGIN') : 0n, 'LKR'),
        deliveryChargeOwedBySeller: money(delivered ? customerChargeOf(p.charges) : outboundOwedBySeller('FREIGHT_ONLY', freightOf(p.charges), customerChargeOf(p.charges)), 'LKR'),
        codFee: money(delivered ? line('COD_FEE') : 0n, 'LKR'), returnFee: money(line('RETURN_FEE'), 'LKR'),
        isDisputed: false,
      };
    });
    const st = buildStatement(eligible, [], {
      sellerId: 1, cycle: 'WEEKLY', periodFrom: at('2026-09-01'), periodTo: at('2026-09-30'), currency: 'LKR',
      holdDays: 0, carryForwardIn: money(0n, 'LKR'), minimumPayoutMinor: 0n, now: at('2026-10-01'),
    });
    const ours = book.rows.filter((r) => r.seller_id === 1 && !r.settlement && (r.stage === 'DELIVERED' || r.stage === 'CAME_BACK'))
      .reduce((a, r) => a + BigInt(r.seller_net_minor), 0n);
    expect(st.gross.minor - st.deductions.minor).toBe(ours);
  });

  it('never shows the shop what the carrier cost or what LEOEX kept', () => {
    const v = sellerOrdersView(book);
    expect(JSON.stringify(v)).not.toMatch(/platform_profit|carrier_cost|"courier"/);
    expect(sellerOrdersCsv(book)).not.toMatch(/platform_profit|carrier_cost/);
    expect(sellerOrdersHtml(book, { name: 'Avishka Store' })).not.toMatch(/<script|onclick|profit/i);
  });

  it('writes a CSV a spreadsheet will not execute', () => {
    const b = buildOrderBook({ parcels: [parcel({ recipient: '=HYPERLINK("x")', reference: 'a,b' })], billing: 'FREIGHT_ONLY', from: '2026-09-01', to: '2026-09-30', currency: 'LKR' });
    const csv = orderBookCsv(b);
    expect(csv.startsWith('﻿booked_on,')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a,b"');
    expect(csv).toContain(',2560.00,');
  });
});

describe('parcelEarnings — company revenue per parcel', () => {
  it('a delivered parcel earns every platform line', () => {
    expect(parcelEarnings(parcel(), 'FREIGHT_ONLY')).toMatchObject({ revenue: 6000n, expense: 0n, courierCost: 26500n, sellerMargin: 6000n, customerCharge: 38500n });
  });
  it('a parcel still on the road has earned nothing yet — its profit is pending, as in the ledger', () => {
    const e = parcelEarnings(parcel({ status: 'IN_TRANSIT', deliveredAt: null }), 'FREIGHT_ONLY');
    expect(e).toMatchObject({ stage: 'ON_THE_WAY', revenue: 0n, expense: 0n, courierCost: 0n, sellerMargin: 0n, customerCharge: 0n, pending: 6000n });
  });
  it('a returned parcel under FREIGHT_ONLY earns only its return fee — not the margin frozen at booking', () => {
    const p = parcel({ status: 'RETURNED', deliveredAt: null, charges: [...CHARGES,
      { type: 'RETURN_FEE', amountMinor: 30000n, payee: 'PLATFORM' },
      { type: 'COURIER_RETURN_COST', amountMinor: 26500n, payee: 'COURIER' }] });
    const e = parcelEarnings(p, 'FREIGHT_ONLY');
    expect(e.revenue).toBe(30000n);
    expect(e.expense).toBe(26500n);
    expect(e.sellerMargin).toBe(0n);
    expect(e.revenue - e.expense).toBe(orderMoney(p, 'FREIGHT_ONLY').platformProfit);
  });
});
