import type { OutboundLegBilling } from '../ledger/ledger.js';
import { CUSTOMER_CHARGE_TYPES, FREIGHT_TYPES, sumTypes } from '../../common/charges.js';
import { colomboDayKey, colomboDays } from '../../common/dates.js';
import { outboundOwedBySeller } from './return-policy.js';

/**
 * The seller's earnings — what the shop actually made, period by period.
 *
 * Every other money screen answers a cash question: what is in the till
 * (Money), what moved and when (statement), what the counter did today (day
 * book). None answers the one an owner asks at the end of a month — "how much
 * did I make with LEOEX, and is it going up?" This does.
 *
 * Profit is counted when it is **earned**, which is not when the parcel was
 * booked:
 *
 *   delivered  — keyed on the delivery day. The commission (SELLER_MARGIN) is
 *                earned; the COD fee is a cost; the goods are the shop's sale.
 *   came back  — returned, failed, or cancelled after pickup, keyed on the day
 *                it closed. No commission. The return fee is a cost, and so is
 *                the outbound leg the policy bills — but only when nobody paid
 *                for it: on a counter-paid parcel the sender already handed
 *                the whole charge over, the shop owes only the policy slice
 *                out of it, and what is left stays in their drawer. That
 *                remainder is theirs and is counted, because the balance and
 *                the statement count it too.
 *   in flight  — not earned yet. Shown as "on the way", never in the totals.
 *
 * Adjustments that are not cash (a goodwill credit, a penalty) move profit on
 * their approval day. Cash handed in and payouts received are *not* profit —
 * they are money changing hands on an amount already earned — so they are
 * reported beside it, as cash flow, and never added into it.
 */

export interface EarningsParcel {
  readonly trackingNumber: string;
  readonly status: string;
  readonly bookedAt: Date;
  readonly deliveredAt: Date | null;
  /** When a parcel that did not arrive was closed. Ignored for delivered ones. */
  readonly closedAt: Date | null;
  readonly deliveryPayer: 'SENDER' | 'RECIPIENT';
  /** `orders.codAmountMinor` — the shop's own sale. */
  readonly goodsMinor: bigint;
  readonly codCollectedMinor: bigint;
  readonly charges: readonly { readonly type: string; readonly amountMinor: bigint }[];
  /** A return the carrier caused — never billed to the seller. */
  readonly carrierAtFault?: boolean;
}

export interface EarningsAdjustment {
  readonly at: Date;
  readonly direction: 'CREDIT' | 'DEBIT';
  readonly amountMinor: bigint;
  readonly cash: boolean;
}

export interface EarningsPayout {
  readonly at: Date;
  readonly netMinor: bigint;
}

export type EarningsGroup = 'day' | 'month';

export interface EarningsBucket {
  period: string;
  delivered: number;
  returned: number;
  /** Goods sold on delivered parcels — the shop's own sales. */
  sales_minor: string;
  cod_collected_minor: string;
  /** SELLER_MARGIN on delivered parcels, plus counter charge left over on returns. */
  commission_minor: string;
  cod_fees_minor: string;
  return_costs_minor: string;
  /** Goodwill credits less penalties. */
  adjustments_minor: string;
  /** commission − fees − return costs + adjustments. */
  net_minor: string;
  paid_to_you_minor: string;
  cash_you_handed_minor: string;
}

export interface EarningsRow {
  tracking_number: string;
  date: string;
  outcome: 'DELIVERED' | 'CAME_BACK';
  status: string;
  payer: 'SENDER' | 'RECIPIENT';
  sales_minor: string;
  delivery_charge_minor: string;
  commission_minor: string;
  costs_minor: string;
  net_minor: string;
}

export interface Earnings {
  from: string;
  to: string;
  group: EarningsGroup;
  currency: string;
  timezone: 'Asia/Colombo';
  totals: EarningsBucket;
  series: EarningsBucket[];
  /** Not earned yet — parcels still on the road. */
  on_the_way: { parcels: number; commission_minor: string; sales_minor: string };
  /** Delivered in the window: average commission a delivered parcel earned. */
  per_parcel_minor: string;
  /** Returned share of everything that finished in the window, 0–100. */
  return_rate_pct: number;
  rows: EarningsRow[];
}

interface Acc {
  delivered: number; returned: number;
  sales: bigint; cod: bigint; commission: bigint; codFees: bigint; returnCosts: bigint; adjustments: bigint;
  paid: bigint; handed: bigint;
}
const empty = (): Acc => ({ delivered: 0, returned: 0, sales: 0n, cod: 0n, commission: 0n, codFees: 0n, returnCosts: 0n, adjustments: 0n, paid: 0n, handed: 0n });

const net = (a: Acc) => a.commission - a.codFees - a.returnCosts + a.adjustments;
const shape = (period: string, a: Acc): EarningsBucket => ({
  period,
  delivered: a.delivered, returned: a.returned,
  sales_minor: a.sales.toString(),
  cod_collected_minor: a.cod.toString(),
  commission_minor: a.commission.toString(),
  cod_fees_minor: a.codFees.toString(),
  return_costs_minor: a.returnCosts.toString(),
  adjustments_minor: a.adjustments.toString(),
  net_minor: net(a).toString(),
  paid_to_you_minor: a.paid.toString(),
  cash_you_handed_minor: a.handed.toString(),
});

const CLOSED = ['RETURNED', 'FAILED', 'CANCELLED'];

/** What one parcel earned or cost, on the day it counts. Null when it has not finished. */
export function parcelEarning(p: EarningsParcel, billing: OutboundLegBilling):
  { at: Date; outcome: 'DELIVERED' | 'CAME_BACK'; sales: bigint; cod: bigint; charge: bigint; commission: bigint; codFee: bigint; returnCost: bigint } | null {
  const charge = sumTypes(p.charges, CUSTOMER_CHARGE_TYPES);
  if (p.deliveredAt) {
    return {
      at: p.deliveredAt, outcome: 'DELIVERED', sales: p.goodsMinor, cod: p.codCollectedMinor, charge,
      commission: sumTypes(p.charges, ['SELLER_MARGIN']),
      codFee: sumTypes(p.charges, ['COD_FEE']),
      returnCost: sumTypes(p.charges, ['RETURN_FEE']),
    };
  }
  if (!CLOSED.includes(p.status) || !p.closedAt) return null;
  const returnFee = sumTypes(p.charges, ['RETURN_FEE']);
  // Cancelled before pickup: every line was reversed, nothing happened.
  if (charge === 0n && returnFee === 0n) return null;
  const owed = outboundOwedBySeller(p.carrierAtFault ? 'NONE' : billing, sumTypes(p.charges, FREIGHT_TYPES), charge, sumTypes(p.charges, ['SELLER_MARGIN']));
  const counter = p.deliveryPayer === 'SENDER';
  return {
    at: p.closedAt, outcome: 'CAME_BACK', sales: 0n, cod: 0n, charge,
    // The sender paid the whole charge at the counter and the shop owes only
    // `owed` out of it; the rest stays in the drawer.
    commission: counter && charge > owed ? charge - owed : 0n,
    codFee: 0n,
    // On a recipient-pays parcel nobody paid the charge, so the policy slice
    // comes out of the shop's pocket. Counter-paid, it came out of the sender's.
    returnCost: returnFee + (counter ? (owed > charge ? owed - charge : 0n) : owed),
  };
}

export function buildEarnings(input: {
  parcels: readonly EarningsParcel[];
  inFlight: readonly EarningsParcel[];
  adjustments: readonly EarningsAdjustment[];
  payouts: readonly EarningsPayout[];
  billing: OutboundLegBilling;
  from: string; to: string; group: EarningsGroup; currency: string;
}): Earnings {
  const keyOf = (at: Date) => { const d = colomboDayKey(at); return input.group === 'month' ? d.slice(0, 7) : d; };
  const inRange = (at: Date) => { const d = colomboDayKey(at); return d >= input.from && d <= input.to; };

  // Zero-filled: a month with nothing earned is a fact the owner needs to see,
  // and a chart that skips it reads as steady business.
  const buckets = new Map<string, Acc>();
  for (const d of colomboDays(input.from, input.to)) {
    const k = input.group === 'month' ? d.slice(0, 7) : d;
    if (!buckets.has(k)) buckets.set(k, empty());
  }
  const totals = empty();
  const at = (when: Date) => buckets.get(keyOf(when)) ?? (() => { const a = empty(); buckets.set(keyOf(when), a); return a; })();

  const rows: EarningsRow[] = [];
  for (const p of input.parcels) {
    const e = parcelEarning(p, input.billing);
    if (!e || !inRange(e.at)) continue;
    for (const a of [totals, at(e.at)]) {
      if (e.outcome === 'DELIVERED') a.delivered += 1; else a.returned += 1;
      a.sales += e.sales; a.cod += e.cod; a.commission += e.commission;
      a.codFees += e.codFee; a.returnCosts += e.returnCost;
    }
    rows.push({
      tracking_number: p.trackingNumber, date: colomboDayKey(e.at), outcome: e.outcome, status: p.status,
      payer: p.deliveryPayer,
      sales_minor: e.sales.toString(), delivery_charge_minor: e.charge.toString(),
      commission_minor: e.commission.toString(),
      costs_minor: (e.codFee + e.returnCost).toString(),
      net_minor: (e.commission - e.codFee - e.returnCost).toString(),
    });
  }
  for (const adj of input.adjustments) {
    if (!inRange(adj.at)) continue;
    const signed = adj.direction === 'CREDIT' ? adj.amountMinor : -adj.amountMinor;
    for (const a of [totals, at(adj.at)]) {
      if (adj.cash) a.handed += adj.amountMinor; else a.adjustments += signed;
    }
  }
  for (const pay of input.payouts) {
    if (!inRange(pay.at)) continue;
    for (const a of [totals, at(pay.at)]) a.paid += pay.netMinor;
  }

  const onTheWay = input.inFlight.reduce(
    (acc, p) => ({ parcels: acc.parcels + 1, commission: acc.commission + sumTypes(p.charges, ['SELLER_MARGIN']), sales: acc.sales + p.goodsMinor }),
    { parcels: 0, commission: 0n, sales: 0n },
  );
  const finished = totals.delivered + totals.returned;

  rows.sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : x.tracking_number.localeCompare(y.tracking_number)));
  return {
    from: input.from, to: input.to, group: input.group, currency: input.currency, timezone: 'Asia/Colombo',
    totals: shape('', totals),
    series: [...buckets.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, a]) => shape(k, a)),
    on_the_way: { parcels: onTheWay.parcels, commission_minor: onTheWay.commission.toString(), sales_minor: onTheWay.sales.toString() },
    per_parcel_minor: totals.delivered ? (totals.commission / BigInt(totals.delivered)).toString() : '0',
    return_rate_pct: finished ? Math.round((totals.returned / finished) * 1000) / 10 : 0,
    rows,
  };
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmt = (minor: string | bigint, ccy: string) => {
  const m = BigInt(minor); const neg = m < 0n; const abs = neg ? -m : m;
  return `${neg ? '−' : ''}${ccy} ${(Number(abs) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodLabel = (p: string) => (p.length === 7 ? `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}` : p);

/**
 * Printable earnings report. No script and no inline handlers — these tabs
 * inherit the opener's CSP, and the app prints it through the same bridge as
 * the statement.
 */
export function earningsHtml(e: Earnings & { seller_name: string; position: { to_pay_minor: string; to_collect_minor: string } }): string {
  const c = e.currency; const t = e.totals;
  const rows = e.series.filter((b) => b.delivered || b.returned || b.adjustments_minor !== '0' || b.paid_to_you_minor !== '0' || b.cash_you_handed_minor !== '0')
    .map((b) => `<tr><td>${esc(periodLabel(b.period))}</td><td class="num">${b.delivered}</td><td class="num">${b.returned}</td>
      <td class="num">${fmt(b.sales_minor, c)}</td><td class="num">${fmt(b.commission_minor, c)}</td>
      <td class="num">${fmt(BigInt(b.cod_fees_minor) + BigInt(b.return_costs_minor), c)}</td><td class="num">${fmt(b.adjustments_minor, c)}</td>
      <td class="num"><b>${fmt(b.net_minor, c)}</b></td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Earnings — ${esc(e.seller_name)}</title>
<style>
body{font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:32px;max-width:960px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#666;margin:0 0 18px}h2{font-size:14px;margin:22px 0 6px}
table{width:100%;border-collapse:collapse;margin-top:8px}th,td{padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:left}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#555;background:#f8fafc}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0;padding:14px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa}
.kpi b{display:block;font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.04em;font-weight:600}.kpi span{font-size:16px;font-weight:600}
.note{color:#555;font-size:12px;margin-top:14px}@media print{body{margin:12mm}.kpi{break-inside:avoid}}
</style></head><body>
<h1>Earnings report</h1>
<p class="sub">${esc(e.seller_name)} · ${esc(e.from)} to ${esc(e.to)} · Asia/Colombo</p>
<div class="kpi">
  <div><b>Net earnings</b><span>${fmt(t.net_minor, c)}</span></div>
  <div><b>Commission</b><span>${fmt(t.commission_minor, c)}</span></div>
  <div><b>Sales delivered</b><span>${fmt(t.sales_minor, c)}</span></div>
  <div><b>Delivered / came back</b><span>${t.delivered} / ${t.returned}</span></div>
</div>
<table><thead><tr><th>Period</th><th class="num">Delivered</th><th class="num">Came back</th><th class="num">Sales</th><th class="num">Commission</th><th class="num">Costs</th><th class="num">Adjustments</th><th class="num">Net</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8" style="color:#666">Nothing earned in this period.</td></tr>'}</tbody>
<tfoot><tr><th>Total</th><th class="num">${t.delivered}</th><th class="num">${t.returned}</th><th class="num">${fmt(t.sales_minor, c)}</th><th class="num">${fmt(t.commission_minor, c)}</th><th class="num">${fmt(BigInt(t.cod_fees_minor) + BigInt(t.return_costs_minor), c)}</th><th class="num">${fmt(t.adjustments_minor, c)}</th><th class="num">${fmt(t.net_minor, c)}</th></tr></tfoot></table>
<h2>Money that changed hands in this period</h2>
<table><tbody>
<tr><td>Paid to your bank</td><td class="num">${fmt(t.paid_to_you_minor, c)}</td></tr>
<tr><td>Cash you handed to LEOEX</td><td class="num">${fmt(t.cash_you_handed_minor, c)}</td></tr>
<tr><td>Still on the way (${e.on_the_way.parcels} parcels) — commission not yet earned</td><td class="num">${fmt(e.on_the_way.commission_minor, c)}</td></tr>
<tr><td><b>Right now: LEOEX owes you</b></td><td class="num"><b>${fmt(e.position.to_pay_minor, c)}</b></td></tr>
<tr><td><b>Right now: cash of LEOEX's in your till</b></td><td class="num"><b>${fmt(e.position.to_collect_minor, c)}</b></td></tr>
</tbody></table>
<p class="note">Commission is counted on the day a parcel is delivered. Costs are COD fees and, on parcels that came back, the return fee and the outbound delivery charge nobody paid. Payouts and cash handed over move money you have already earned, so they are listed separately and not added into net earnings.</p>
</body></html>`;
}
