import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { colomboDate, colomboDays, colomboRange } from '../../common/dates.js';
import { OrdersService } from '../orders/orders.service.js';
import { SELLER_REMITTANCE } from './collections.js';
import { readOutboundLegBilling } from './return-policy.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { buildEarnings, type Earnings, type EarningsGroup, type EarningsParcel } from './earnings.js';

/** A year and a bit: enough for "this year against last" without loading a seller's whole history per request. */
const MAX_DAYS = 400;

export interface EarningsWindow { from: string; to: string; group: EarningsGroup }

/**
 * Reads the report window. Both ends are Colombo days, inclusive. No dates is
 * the last six months by month; a window of two months or less goes by day
 * unless the caller says otherwise.
 */
/** `maxDays` lets the finance reports reach back over every month on record (Reports → Finance "All months"). */
export function earningsWindow(q: { from?: string; to?: string; group?: string }, maxDays = MAX_DAYS): EarningsWindow {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if ((q.from && !iso.test(q.from)) || (q.to && !iso.test(q.to))) {
    throw new BadRequestException({ code: 'BAD_RANGE', message: 'Dates must be YYYY-MM-DD' });
  }
  const to = q.to ?? colomboDate();
  const from = q.from ?? (() => {
    const d = new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 5, 1); return d.toISOString().slice(0, 10);
  })();
  if (from > to) throw new BadRequestException({ code: 'BAD_RANGE', message: 'The start of the range is after its end' });
  const days = colomboDays(from, to).length;
  if (days > maxDays) throw new BadRequestException({ code: 'RANGE_TOO_LONG', message: `Choose a range of ${maxDays} days or less` });
  const group: EarningsGroup = q.group === 'day' || q.group === 'month' ? q.group : days <= 62 ? 'day' : 'month';
  return { from, to, group };
}

export const PARCEL_SELECT = {
  status: true, deliveredAt: true, lastEventAt: true, updatedAt: true,
  trackingNumber: { select: { number: true } },
  order: { select: { sellerId: true, createdAt: true, deliveryPayer: true, codAmountMinor: true } },
  chargeLines: { select: { type: true, amountMinor: true } },
  codTransaction: { select: { collectedMinor: true } },
  returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 },
} as const;

export type ParcelRow = {
  status: string; deliveredAt: Date | null; lastEventAt: Date | null; updatedAt: Date;
  trackingNumber: { number: string } | null;
  order: { sellerId: number; createdAt: Date; deliveryPayer: string; codAmountMinor: bigint };
  chargeLines: { type: string; amountMinor: bigint }[];
  codTransaction: { collectedMinor: bigint | null } | null;
  returns: { id: bigint }[];
};

export const toParcel = (r: ParcelRow): EarningsParcel => ({
  trackingNumber: r.trackingNumber?.number ?? '',
  status: r.status,
  bookedAt: r.order.createdAt,
  deliveredAt: r.deliveredAt,
  closedAt: r.lastEventAt ?? r.updatedAt,
  deliveryPayer: r.order.deliveryPayer === 'SENDER' ? 'SENDER' : 'RECIPIENT',
  goodsMinor: r.order.codAmountMinor,
  codCollectedMinor: r.codTransaction?.collectedMinor ?? 0n,
  charges: r.chargeLines,
  carrierAtFault: r.returns.length > 0,
});

@Injectable()
export class EarningsService {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService) {}

  /** Everything the builder needs for a set of sellers, in five queries however many sellers there are. */
  private async load(sellerIds: number[] | null, w: EarningsWindow) {
    const window = colomboRange(w.from, w.to);
    const seller = sellerIds ? { sellerId: { in: sellerIds } } : {};
    const [finished, inFlight, adjustments, payouts, billing] = await Promise.all([
      this.prisma.shipment.findMany({
        where: {
          order: seller,
          OR: [
            { deliveredAt: window },
            // Closed without arriving. `updatedAt` stands in for parcels with
            // no event clock — the builder uses the same fallback.
            { deliveredAt: null, status: { in: ['RETURNED', 'FAILED', 'CANCELLED'] }, OR: [{ lastEventAt: window }, { lastEventAt: null, updatedAt: window }] },
          ],
        },
        select: PARCEL_SELECT,
      }),
      this.prisma.shipment.findMany({
        where: { order: seller, deliveredAt: null, status: { notIn: ['CANCELLED', 'RETURNED', 'FAILED'] } },
        select: PARCEL_SELECT,
      }),
      this.prisma.adjustment.findMany({
        where: { ...seller, approvedBy: { not: null }, OR: [{ approvedAt: window }, { approvedAt: null, createdAt: window }] },
        select: { sellerId: true, approvedAt: true, createdAt: true, direction: true, amountMinor: true, reasonCode: true },
      }),
      this.prisma.settlement.findMany({
        where: { ...seller, status: 'PAID', paidAt: window },
        select: { sellerId: true, paidAt: true, netMinor: true },
      }),
      readOutboundLegBilling(this.prisma),
    ]);
    return { finished: finished as ParcelRow[], inFlight: inFlight as ParcelRow[], adjustments, payouts, billing };
  }

  async forSeller(sellerId: number, w: EarningsWindow): Promise<Earnings & { position: ReturnType<typeof position>; seller_name: string }> {
    const s = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { currency: true, creditLimitMinor: true, businessName: true } });
    const [data, account] = await Promise.all([
      this.load([sellerId], w),
      this.orders.sellerAccount(sellerId, s.currency, s.creditLimitMinor),
    ]);
    const report = buildEarnings({
      ...w, currency: s.currency, billing: data.billing,
      parcels: data.finished.map(toParcel),
      inFlight: data.inFlight.map(toParcel),
      adjustments: data.adjustments.map((a) => ({ at: a.approvedAt ?? a.createdAt, direction: a.direction, amountMinor: a.amountMinor, cash: a.reasonCode === SELLER_REMITTANCE })),
      payouts: data.payouts.map((p) => ({ at: p.paidAt!, netMinor: p.netMinor })),
    });
    return { ...report, seller_name: s.businessName, position: position(account) };
  }

  /**
   * Every seller side by side for the same window — who earns, who costs, and
   * who is holding cash of ours. Totals only; the per-parcel rows stay on the
   * single-seller report.
   */
  async allSellers(w: EarningsWindow) {
    const sellers = await this.prisma.seller.findMany({
      // Test shops are left out of the company-wide comparison (test-sellers.ts).
      where: { ...REAL_SELLER },
      select: { id: true, businessName: true, status: true, currency: true, creditLimitMinor: true },
      orderBy: { businessName: 'asc' }, take: 5000,
    });
    const data = await this.load(null, w);
    const bySeller = <T>(rows: T[], id: (r: T) => number) => {
      const m = new Map<number, T[]>();
      for (const r of rows) { const k = id(r); const list = m.get(k); if (list) list.push(r); else m.set(k, [r]); }
      return m;
    };
    const finished = bySeller(data.finished, (r) => r.order.sellerId);
    const inFlight = bySeller(data.inFlight, (r) => r.order.sellerId);
    const adjustments = bySeller(data.adjustments, (r) => r.sellerId);
    const payouts = bySeller(data.payouts, (r) => r.sellerId);

    const rows = await Promise.all(sellers.map(async (s) => {
      const report = buildEarnings({
        ...w, group: 'month', currency: s.currency, billing: data.billing,
        parcels: (finished.get(s.id) ?? []).map(toParcel),
        inFlight: (inFlight.get(s.id) ?? []).map(toParcel),
        adjustments: (adjustments.get(s.id) ?? []).map((a) => ({ at: a.approvedAt ?? a.createdAt, direction: a.direction, amountMinor: a.amountMinor, cash: a.reasonCode === SELLER_REMITTANCE })),
        payouts: (payouts.get(s.id) ?? []).map((p) => ({ at: p.paidAt!, netMinor: p.netMinor })),
      });
      const account = await this.orders.sellerAccount(s.id, s.currency, s.creditLimitMinor);
      return {
        seller_id: s.id, seller: s.businessName, status: s.status, currency: s.currency,
        ...report.totals, period: undefined,
        on_the_way: report.on_the_way,
        return_rate_pct: report.return_rate_pct,
        position: position(account),
      };
    }));
    // Quiet shops with nothing in the window and nothing owed are noise here.
    const active = rows.filter((r) => r.delivered || r.returned || r.on_the_way.parcels || r.position.balance_minor !== '0');
    active.sort((a, b) => (BigInt(b.net_minor) > BigInt(a.net_minor) ? 1 : BigInt(b.net_minor) < BigInt(a.net_minor) ? -1 : a.seller.localeCompare(b.seller)));
    const sum = (pick: (r: (typeof active)[number]) => string) => active.reduce((acc, r) => acc + BigInt(pick(r)), 0n).toString();
    return {
      ...w,
      summary: {
        sellers: active.length,
        delivered: active.reduce((a, r) => a + r.delivered, 0),
        returned: active.reduce((a, r) => a + r.returned, 0),
        sales_minor: sum((r) => r.sales_minor),
        commission_minor: sum((r) => r.commission_minor),
        net_minor: sum((r) => r.net_minor),
        paid_to_sellers_minor: sum((r) => r.paid_to_you_minor),
        cash_handed_in_minor: sum((r) => r.cash_you_handed_minor),
        to_collect_minor: sum((r) => r.position.to_collect_minor),
        to_pay_minor: sum((r) => r.position.to_pay_minor),
      },
      data: active,
    };
  }
}

/**
 * Where the account stands right now, in the two directions money can go.
 * `to_collect` is the platform's cash in the shop's till — what someone has
 * to go and fetch; `to_pay` is what we owe them.
 */
export function position(account: Awaited<ReturnType<OrdersService['sellerAccount']>>) {
  const balance = account.balance.minor;
  const owes = balance < 0n ? -balance : 0n;
  // Never more than they owe overall: COD we are holding for them nets it off
  // at the next settlement, so only the uncovered part needs fetching.
  const till = account.counterCash.owed.minor < owes ? account.counterCash.owed.minor : owes;
  return {
    balance_minor: balance.toString(),
    to_pay_minor: (balance > 0n ? balance : 0n).toString(),
    to_collect_minor: till.toString(),
    // What they owe beyond the till: charges riding on parcels still moving.
    in_transit_minor: (owes - till).toString(),
  };
}
