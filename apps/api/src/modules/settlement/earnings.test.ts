import { describe, expect, it } from 'vitest';
import { buildEarnings, earningsHtml, parcelEarning, type EarningsParcel } from './earnings.js';
import { postSellerAdjustment } from '../ledger/ledger.js';
import { adjustmentPosting } from './collections.js';
import { money } from '@avc/money';

/** Freight 265, platform 60, seller 60 → a 385 charge. */
const CHARGES = [
  { type: 'COURIER_COST', amountMinor: 26500n },
  { type: 'PLATFORM_MARGIN', amountMinor: 6000n },
  { type: 'SELLER_MARGIN', amountMinor: 6000n },
];
const at = (day: string, hhmm = '10:00') => new Date(Date.parse(`${day}T${hhmm}:00Z`) - 5.5 * 3_600_000);

const parcel = (over: Partial<EarningsParcel> = {}): EarningsParcel => ({
  trackingNumber: 'LEO-2026-000001', status: 'DELIVERED',
  bookedAt: at('2026-09-01'), deliveredAt: at('2026-09-03'), closedAt: null,
  deliveryPayer: 'RECIPIENT', goodsMinor: 250000n, codCollectedMinor: 288500n,
  charges: CHARGES, ...over,
});

const base = { inFlight: [], adjustments: [], payouts: [], billing: 'FREIGHT_ONLY' as const, currency: 'LKR' };

describe('seller earnings', () => {
  it('earns the commission on the delivery day, not the booking day', () => {
    const e = buildEarnings({ ...base, parcels: [parcel()], from: '2026-09-02', to: '2026-09-04', group: 'day' });
    expect(e.totals.commission_minor).toBe('6000');
    expect(e.totals.sales_minor).toBe('250000');
    expect(e.series.map((b) => b.period)).toEqual(['2026-09-02', '2026-09-03', '2026-09-04']);
    expect(e.series[1].net_minor).toBe('6000');
  });

  it('buckets on the Colombo day — 01:00 local is not the previous UTC day', () => {
    const e = buildEarnings({ ...base, parcels: [parcel({ deliveredAt: at('2026-09-03', '01:00') })], from: '2026-09-02', to: '2026-09-03', group: 'day' });
    expect(e.series.find((b) => b.period === '2026-09-03')!.delivered).toBe(1);
  });

  it('charges a recipient-pays return the outbound freight and the return fee', () => {
    const p = parcel({ status: 'RETURNED', deliveredAt: null, closedAt: at('2026-09-05'), charges: [...CHARGES, { type: 'RETURN_FEE', amountMinor: 30000n }] });
    const r = parcelEarning(p, 'FREIGHT_ONLY')!;
    expect(r.commission).toBe(0n);
    expect(r.returnCost).toBe(26500n + 30000n);
  });

  it('a counter-paid return keeps what is left of the charge after the policy slice', () => {
    const p = parcel({ status: 'RETURNED', deliveryPayer: 'SENDER', deliveredAt: null, closedAt: at('2026-09-05') });
    const r = parcelEarning(p, 'FREIGHT_ONLY')!;
    expect(r.commission).toBe(38500n - 26500n);
    expect(r.returnCost).toBe(0n);
    // FULL bills the whole charge less the seller's own margin (the ledger
    // never posts that margin), so the shop keeps its share of what it took.
    expect(parcelEarning(p, 'FULL')!.commission).toBe(6000n);
  });

  it('ignores a parcel cancelled before pickup — every line reversed', () => {
    const p = parcel({ status: 'CANCELLED', deliveredAt: null, closedAt: at('2026-09-05'), charges: [...CHARGES, ...CHARGES.map((c) => ({ ...c, amountMinor: -c.amountMinor }))] });
    expect(parcelEarning(p, 'FREIGHT_ONLY')).toBeNull();
  });

  it('keeps cash handed in and payouts out of net earnings', () => {
    const e = buildEarnings({
      ...base, parcels: [parcel()], from: '2026-09-01', to: '2026-09-30', group: 'month',
      adjustments: [
        { at: at('2026-09-10'), direction: 'CREDIT', amountMinor: 50000n, cash: true },
        { at: at('2026-09-11'), direction: 'DEBIT', amountMinor: 1000n, cash: false },
      ],
      payouts: [{ at: at('2026-09-12'), netMinor: 200000n }],
    });
    expect(e.series).toHaveLength(1);
    expect(e.totals.net_minor).toBe(String(6000 - 1000));
    expect(e.totals.cash_you_handed_minor).toBe('50000');
    expect(e.totals.paid_to_you_minor).toBe('200000');
  });

  it('shows in-flight commission as on the way, never in the totals', () => {
    const e = buildEarnings({ ...base, parcels: [], inFlight: [parcel({ status: 'IN_TRANSIT', deliveredAt: null })], from: '2026-09-01', to: '2026-09-30', group: 'month' });
    expect(e.on_the_way).toEqual({ parcels: 1, commission_minor: '6000', sales_minor: '250000' });
    expect(e.totals.commission_minor).toBe('0');
  });

  it('reports the return rate over what finished', () => {
    const e = buildEarnings({
      ...base, from: '2026-09-01', to: '2026-09-30', group: 'month',
      parcels: [parcel(), parcel(), parcel(), parcel({ status: 'FAILED', deliveredAt: null, closedAt: at('2026-09-04') })],
    });
    expect(e.return_rate_pct).toBe(25);
  });

  it('prints without script', () => {
    const e = buildEarnings({ ...base, parcels: [parcel()], from: '2026-09-01', to: '2026-09-30', group: 'month' });
    const html = earningsHtml({ ...e, seller_name: '<Shop>', position: { to_pay_minor: '0', to_collect_minor: '0' } });
    expect(html).not.toMatch(/<script|onclick/i);
    expect(html).toContain('&lt;Shop&gt;');
    expect(html).toContain('Sep 2026');
  });
});

describe('adjustment postings', () => {
  const row = { id: 9n, sellerId: 3, amountMinor: 240450n, currency: 'LKR', direction: 'CREDIT' as const, reasonCode: 'SELLER_REMITTANCE', note: 'Cash', approvedAt: new Date('2026-09-10'), createdAt: new Date('2026-09-10') };

  it('cash handed in debits platform cash and credits the seller', () => {
    const t = adjustmentPosting(row);
    expect(t.transactionId).toBe('adjustment-9');
    expect(t.legs[0].debit.code).toBe('PLATFORM_CASH');
    expect(t.legs[0].credit).toMatchObject({ code: 'SELLER_PAYABLE', ownerId: 3 });
  });

  it('a penalty debits the seller against revenue', () => {
    const t = adjustmentPosting({ ...row, direction: 'DEBIT', reasonCode: 'DAMAGE' });
    expect(t.legs[0].debit).toMatchObject({ code: 'SELLER_PAYABLE' });
    expect(t.legs[0].credit.code).toBe('PLATFORM_REVENUE');
  });

  it('refuses cash as a debit', () => {
    expect(() => postSellerAdjustment({ adjustmentId: 1, sellerId: 1, amount: money(1n, 'LKR'), direction: 'DEBIT', cashReceived: true, postedAt: new Date() })).toThrow();
  });
});
