import type { OutboundLegBilling } from '../ledger/ledger.js';
import { CUSTOMER_CHARGE_TYPES, FREIGHT_TYPES, PLATFORM_EXPENSE_TYPES, sumTypes } from '../../common/charges.js';
import { colomboDayKey } from '../../common/dates.js';
import { outboundOwedBySeller } from './return-policy.js';

/**
 * The order book — every parcel's money on one line, for both sides of the
 * business at once.
 *
 * The other finance screens each answer one question from one side: Revenue
 * sums charge lines by day, Earnings is the shop's profit, the statement is
 * the shop's running balance, Carrier money is what we owe the partners. The
 * owner wanted all of it in one place — for any order, what the customer
 * was charged, what the carrier cost, what the shop earned and what LEOEX
 * kept — and the same thing per shop as a statement they can be handed.
 *
 * The arithmetic follows the settlement and the ledger, not a new rule:
 *
 *   delivered  — charge = every customer-charge line; the carrier gets the
 *                freight; the shop earns SELLER_MARGIN; LEOEX keeps every
 *                PLATFORM line (its margin, COD fee, customer fees) less any
 *                carrier charge it absorbs. The shop's net is what its
 *                statement settles: COD − charge + margin − COD fee − return fee.
 *   came back  — returned, failed, or cancelled after pickup. The shop is
 *                billed what the outbound-leg policy says (never for a
 *                carrier-at-fault return) plus the return fee; the carrier
 *                is still paid its freight. On a counter-paid parcel what is
 *                left of the charge after the policy slice stays in the
 *                shop's drawer, as the earnings report counts it.
 *   on the way — not final. Shown with the figures it will have if delivered,
 *                and kept out of the earned totals.
 *   cancelled  — before pickup: every line reversed, nothing moved.
 */

export type OrderStage = 'DELIVERED' | 'CAME_BACK' | 'ON_THE_WAY' | 'CANCELLED';

export interface OrderBookParcel {
  readonly shipmentId: bigint;
  readonly trackingNumber: string;
  readonly status: string;
  readonly bookedAt: Date;
  readonly deliveredAt: Date | null;
  /** When a parcel that did not arrive was closed. */
  readonly closedAt: Date | null;
  readonly sellerId: number;
  readonly seller: string;
  readonly courier: string | null;
  readonly recipient: string | null;
  readonly city: string | null;
  readonly reference: string | null;
  readonly deliveryPayer: 'SENDER' | 'RECIPIENT';
  /** `orders.codAmountMinor` — the shop's own sale. */
  readonly goodsMinor: bigint;
  readonly codCollectedMinor: bigint;
  /** `shipments.codAmountMinor` — what the rider is to collect (goods, plus the charge when the recipient pays). */
  readonly codExpectedMinor: bigint;
  readonly codStatus: string | null;
  readonly charges: readonly { readonly type: string; readonly amountMinor: bigint; readonly payee: string }[];
  readonly carrierAtFault: boolean;
  /** The live settlement carrying this parcel, if one does. */
  readonly settlement: { readonly id: bigint; readonly status: string; readonly paidAt: Date | null } | null;
}

export interface OrderMoney {
  stage: OrderStage;
  /** What was billed for the delivery (for a parcel that came back: the policy slice). */
  charge: bigint;
  carrierCost: bigint;
  sellerShare: bigint;
  codFee: bigint;
  returnFee: bigint;
  platformProfit: bigint;
  /** What this parcel adds to (+) or takes from (−) the shop's account. */
  sellerNet: bigint;
}

const CLOSED = ['RETURNED', 'FAILED', 'CANCELLED'];

export function orderMoney(p: OrderBookParcel, billing: OutboundLegBilling): OrderMoney {
  const line = (t: string) => sumTypes(p.charges, [t]);
  const charge = sumTypes(p.charges, CUSTOMER_CHARGE_TYPES);
  const freight = sumTypes(p.charges, FREIGHT_TYPES);
  const absorbed = sumTypes(p.charges, PLATFORM_EXPENSE_TYPES);
  const returnFee = line('RETURN_FEE');
  const codFee = line('COD_FEE');

  const finishedElsewhere = !p.deliveredAt && CLOSED.includes(p.status);
  if (!finishedElsewhere) {
    // Delivered, or still moving — a moving parcel is shown as it will be.
    const platform = p.charges.filter((c) => c.payee === 'PLATFORM').reduce((a, c) => a + c.amountMinor, 0n);
    const margin = line('SELLER_MARGIN');
    return {
      stage: p.deliveredAt ? 'DELIVERED' : 'ON_THE_WAY',
      charge, carrierCost: freight + absorbed, sellerShare: margin, codFee, returnFee,
      platformProfit: platform - absorbed,
      sellerNet: (p.deliveredAt ? p.codCollectedMinor : p.codExpectedMinor) - charge + margin - codFee - returnFee,
    };
  }
  // Cancelled before pickup: every line was reversed.
  if (charge === 0n && returnFee === 0n && freight === 0n && absorbed === 0n) {
    return { stage: 'CANCELLED', charge: 0n, carrierCost: 0n, sellerShare: 0n, codFee: 0n, returnFee: 0n, platformProfit: 0n, sellerNet: 0n };
  }
  const owed = outboundOwedBySeller(p.carrierAtFault ? 'NONE' : billing, freight, charge, line('SELLER_MARGIN'));
  const counter = p.deliveryPayer === 'SENDER';
  return {
    stage: 'CAME_BACK',
    charge: owed, carrierCost: freight + absorbed,
    sellerShare: counter && charge > owed ? charge - owed : 0n,
    codFee: 0n, returnFee,
    platformProfit: owed + returnFee - freight - absorbed,
    sellerNet: -owed - returnFee,
  };
}

export interface OrderBookRow {
  shipment_id: string;
  tracking_number: string;
  reference: string | null;
  booked_on: string;
  /** Delivery day, or the day a parcel that came back was closed. */
  finished_on: string | null;
  stage: OrderStage;
  status: string;
  seller_id: number;
  seller: string;
  courier: string | null;
  recipient: string | null;
  city: string | null;
  payer: 'SENDER' | 'RECIPIENT';
  goods_minor: string;
  cod_collected_minor: string;
  cod_status: string | null;
  charge_minor: string;
  carrier_cost_minor: string;
  seller_share_minor: string;
  cod_fee_minor: string;
  return_fee_minor: string;
  platform_profit_minor: string;
  seller_net_minor: string;
  settlement: { id: string; status: string; paid_on: string | null } | null;
}

export interface OrderBookTotals {
  parcels: number;
  delivered: number;
  came_back: number;
  on_the_way: number;
  cancelled: number;
  goods_minor: string;
  cod_collected_minor: string;
  charge_minor: string;
  carrier_cost_minor: string;
  seller_share_minor: string;
  cod_fee_minor: string;
  return_fee_minor: string;
  platform_profit_minor: string;
  seller_net_minor: string;
  /** Seller net on finished parcels that no statement has paid out yet. */
  unsettled_minor: string;
}

interface Acc {
  parcels: number; delivered: number; cameBack: number; onTheWay: number; cancelled: number;
  goods: bigint; cod: bigint; charge: bigint; carrier: bigint; seller: bigint; codFee: bigint; returnFee: bigint; profit: bigint; net: bigint; unsettled: bigint;
}
const empty = (): Acc => ({ parcels: 0, delivered: 0, cameBack: 0, onTheWay: 0, cancelled: 0, goods: 0n, cod: 0n, charge: 0n, carrier: 0n, seller: 0n, codFee: 0n, returnFee: 0n, profit: 0n, net: 0n, unsettled: 0n });
const shape = (a: Acc): OrderBookTotals => ({
  parcels: a.parcels, delivered: a.delivered, came_back: a.cameBack, on_the_way: a.onTheWay, cancelled: a.cancelled,
  goods_minor: a.goods.toString(), cod_collected_minor: a.cod.toString(), charge_minor: a.charge.toString(),
  carrier_cost_minor: a.carrier.toString(), seller_share_minor: a.seller.toString(), cod_fee_minor: a.codFee.toString(),
  return_fee_minor: a.returnFee.toString(), platform_profit_minor: a.profit.toString(), seller_net_minor: a.net.toString(),
  unsettled_minor: a.unsettled.toString(),
});

const SETTLED = ['APPROVED', 'PROCESSING', 'PAID', 'ADJUSTED'];

export interface OrderBook {
  from: string;
  to: string;
  currency: string;
  timezone: 'Asia/Colombo';
  /** Delivered and came back — money that has actually been earned or lost. */
  earned: OrderBookTotals;
  /** Still moving: what these parcels will bring if they are delivered. */
  expected: OrderBookTotals;
  by_seller: (OrderBookTotals & { seller_id: number; seller: string })[];
  by_courier: (OrderBookTotals & { courier: string })[];
  rows: OrderBookRow[];
}

/**
 * Builds the book for parcels booked in a window. Totals on the finished
 * parcels only; a parcel still on the road has a figure but has not earned it.
 */
export function buildOrderBook(input: {
  parcels: readonly OrderBookParcel[]; billing: OutboundLegBilling; from: string; to: string; currency: string;
}): OrderBook {
  const earned = empty(); const expected = empty();
  const sellers = new Map<number, { name: string; acc: Acc }>();
  const couriers = new Map<string, Acc>();
  const rows: OrderBookRow[] = [];

  for (const p of input.parcels) {
    const m = orderMoney(p, input.billing);
    const finished = m.stage === 'DELIVERED' || m.stage === 'CAME_BACK';
    const settled = p.settlement != null && SETTLED.includes(p.settlement.status);
    const cod = m.stage === 'DELIVERED' ? p.codCollectedMinor : m.stage === 'ON_THE_WAY' ? p.codExpectedMinor : 0n;
    const goods = m.stage === 'CANCELLED' || m.stage === 'CAME_BACK' ? 0n : p.goodsMinor;

    const s = sellers.get(p.sellerId) ?? { name: p.seller, acc: empty() };
    sellers.set(p.sellerId, s);
    const courierKey = p.courier ?? 'Not booked';
    const c = couriers.get(courierKey) ?? empty();
    couriers.set(courierKey, c);

    // Counts cover every parcel; money only the ones that finished, so the
    // headline never mixes earned with hoped-for. A cancelled parcel is
    // closed, not on the way, and carries no money either way.
    for (const a of [m.stage === 'ON_THE_WAY' ? expected : earned, s.acc, c]) {
      a.parcels += 1;
      if (m.stage === 'DELIVERED') a.delivered += 1;
      else if (m.stage === 'CAME_BACK') a.cameBack += 1;
      else if (m.stage === 'ON_THE_WAY') a.onTheWay += 1;
      else a.cancelled += 1;
    }
    for (const a of finished ? [earned, s.acc, c] : [expected]) {
      a.goods += goods; a.cod += cod; a.charge += m.charge; a.carrier += m.carrierCost; a.seller += m.sellerShare;
      a.codFee += m.codFee; a.returnFee += m.returnFee; a.profit += m.platformProfit; a.net += m.sellerNet;
      if (finished && !settled) a.unsettled += m.sellerNet;
    }

    const finishedOn = m.stage === 'DELIVERED' ? p.deliveredAt : m.stage === 'CAME_BACK' || m.stage === 'CANCELLED' ? p.closedAt : null;
    rows.push({
      shipment_id: p.shipmentId.toString(),
      tracking_number: p.trackingNumber, reference: p.reference,
      booked_on: colomboDayKey(p.bookedAt),
      finished_on: finishedOn ? colomboDayKey(finishedOn) : null,
      stage: m.stage, status: p.status,
      seller_id: p.sellerId, seller: p.seller, courier: p.courier, recipient: p.recipient, city: p.city,
      payer: p.deliveryPayer,
      goods_minor: goods.toString(), cod_collected_minor: cod.toString(), cod_status: p.codStatus,
      charge_minor: m.charge.toString(), carrier_cost_minor: m.carrierCost.toString(),
      seller_share_minor: m.sellerShare.toString(), cod_fee_minor: m.codFee.toString(), return_fee_minor: m.returnFee.toString(),
      platform_profit_minor: m.platformProfit.toString(), seller_net_minor: m.sellerNet.toString(),
      settlement: p.settlement ? { id: p.settlement.id.toString(), status: p.settlement.status, paid_on: p.settlement.paidAt ? colomboDayKey(p.settlement.paidAt) : null } : null,
    });
  }

  rows.sort((a, b) => (a.booked_on < b.booked_on ? 1 : a.booked_on > b.booked_on ? -1 : b.tracking_number.localeCompare(a.tracking_number)));
  const byProfit = <T extends OrderBookTotals>(x: T, y: T) => {
    const d = BigInt(y.platform_profit_minor) - BigInt(x.platform_profit_minor);
    return d > 0n ? 1 : d < 0n ? -1 : y.parcels - x.parcels;
  };
  return {
    from: input.from, to: input.to, currency: input.currency, timezone: 'Asia/Colombo',
    earned: shape(earned), expected: shape(expected),
    by_seller: [...sellers.entries()].map(([id, s]) => ({ seller_id: id, seller: s.name, ...shape(s.acc) })).sort(byProfit),
    by_courier: [...couriers.entries()].map(([name, a]) => ({ courier: name, ...shape(a) })).sort(byProfit),
    rows,
  };
}

// ── Output ───────────────────────────────────────────────────────────────

const dec = (minor: string) => {
  const m = BigInt(minor); const neg = m < 0n; const abs = neg ? -m : m;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};
const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // A leading = + - @ makes a spreadsheet evaluate the cell; names and
  // references are typed by sellers, so neutralise them.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csvLines = (header: string[], body: unknown[][]) =>
  // BOM so Excel opens Sinhala/Tamil names as UTF-8.
  '﻿' + [header, ...body].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

const STAGE_LABEL: Record<OrderStage, string> = { DELIVERED: 'Delivered', CAME_BACK: 'Came back', ON_THE_WAY: 'On the way', CANCELLED: 'Cancelled' };
const settlementLabel = (r: OrderBookRow) =>
  r.settlement ? (r.settlement.status === 'PAID' ? `Paid #${r.settlement.id}${r.settlement.paid_on ? ` ${r.settlement.paid_on}` : ''}` : `#${r.settlement.id} ${r.settlement.status.toLowerCase().replace(/_/g, ' ')}`)
    : r.stage === 'DELIVERED' || r.stage === 'CAME_BACK' ? 'Not settled' : '';

/** The whole book, one parcel per line — the platform's view. */
export function orderBookCsv(b: OrderBook): string {
  return csvLines(
    ['booked_on', 'finished_on', 'tracking_number', 'reference', 'seller', 'courier', 'recipient', 'city', 'stage', 'status', 'payer',
      'goods', 'cod_collected', 'delivery_charge', 'carrier_cost', 'seller_share', 'cod_fee', 'return_fee', 'platform_profit', 'seller_net', 'settlement'],
    b.rows.map((r) => [r.booked_on, r.finished_on, r.tracking_number, r.reference, r.seller, r.courier, r.recipient, r.city, STAGE_LABEL[r.stage], r.status, r.payer,
      dec(r.goods_minor), dec(r.cod_collected_minor), dec(r.charge_minor), dec(r.carrier_cost_minor), dec(r.seller_share_minor),
      dec(r.cod_fee_minor), dec(r.return_fee_minor), dec(r.platform_profit_minor), dec(r.seller_net_minor), settlementLabel(r)]),
  );
}

/**
 * One shop's orders — the shop's view. Carrier cost and LEOEX profit are
 * left out on purpose: this is the document handed to the seller.
 */
export function sellerOrdersCsv(b: OrderBook): string {
  return csvLines(
    ['booked_on', 'finished_on', 'tracking_number', 'reference', 'recipient', 'city', 'stage', 'status', 'payer',
      'cod_value', 'cod_collected', 'delivery_charge', 'cod_fee', 'return_fee', 'commission', 'net_to_you', 'settlement'],
    b.rows.map((r) => [r.booked_on, r.finished_on, r.tracking_number, r.reference, r.recipient, r.city, STAGE_LABEL[r.stage], r.status, r.payer,
      dec(r.goods_minor), dec(r.cod_collected_minor), dec(r.charge_minor), dec(r.cod_fee_minor), dec(r.return_fee_minor),
      dec(r.seller_share_minor), dec(r.seller_net_minor), settlementLabel(r)]),
  );
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmt = (minor: string, ccy: string) => {
  const m = BigInt(minor); const neg = m < 0n; const abs = neg ? -m : m;
  return `${neg ? '−' : ''}${ccy} ${(Number(abs) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/**
 * Printable per-order statement for one shop. No script and no inline
 * handlers — the tab inherits the opener's CSP.
 */
export function sellerOrdersHtml(b: OrderBook, seller: { name: string; code?: string | null }): string {
  const c = b.currency; const t = b.earned; const e = b.expected;
  const row = (r: OrderBookRow) => `<tr class="${r.stage === 'ON_THE_WAY' ? 'muted' : ''}">
    <td>${esc(r.booked_on)}</td><td class="mono">${esc(r.tracking_number)}${r.reference ? `<div class="s">${esc(r.reference)}</div>` : ''}</td>
    <td>${esc(r.recipient ?? '')}${r.city ? `<div class="s">${esc(r.city)}</div>` : ''}</td>
    <td>${esc(STAGE_LABEL[r.stage])}${r.finished_on ? `<div class="s">${esc(r.finished_on)}</div>` : ''}</td>
    <td class="num">${r.cod_collected_minor !== '0' ? fmt(r.cod_collected_minor, c) : '—'}</td>
    <td class="num">${fmt(r.charge_minor, c)}</td>
    <td class="num">${r.cod_fee_minor !== '0' || r.return_fee_minor !== '0' ? fmt((BigInt(r.cod_fee_minor) + BigInt(r.return_fee_minor)).toString(), c) : '—'}</td>
    <td class="num">${fmt(r.seller_share_minor, c)}</td>
    <td class="num"><b>${fmt(r.seller_net_minor, c)}</b></td>
    <td>${esc(settlementLabel(r))}</td></tr>`;
  const shown = b.rows.filter((r) => r.stage !== 'CANCELLED');
  const cancelled = b.rows.length - shown.length;
  const fees = (x: OrderBookTotals) => (BigInt(x.cod_fee_minor) + BigInt(x.return_fee_minor)).toString();
  return `<!doctype html><html><head><meta charset="utf-8"><title>Order statement — ${esc(seller.name)}</title>
<style>
body{font:12.5px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:28px;max-width:1100px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#666;margin:0 0 16px}h2{font-size:14px;margin:22px 0 6px}
table{width:100%;border-collapse:collapse;margin-top:8px}th,td{padding:6px 7px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top}
th{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:#555;background:#f8fafc}
tfoot th{font-size:12px;color:#111;text-transform:none;letter-spacing:0}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.mono{font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
.s{color:#777;font-size:11px}.muted td{color:#888}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0;padding:14px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa}
.kpi b{display:block;font-size:10.5px;color:#555;text-transform:uppercase;letter-spacing:.04em;font-weight:600}.kpi span{font-size:16px;font-weight:600}
.note{color:#555;font-size:11.5px;margin-top:14px}@media print{body{margin:10mm}.kpi{break-inside:avoid}tr{break-inside:avoid}}
</style></head><body>
<h1>Order statement</h1>
<p class="sub">${esc(seller.name)}${seller.code ? ` · ${esc(seller.code)}` : ''} · orders booked ${esc(b.from)} to ${esc(b.to)} · Asia/Colombo</p>
<div class="kpi">
  <div><b>Net to you (finished)</b><span>${fmt(t.seller_net_minor, c)}</span></div>
  <div><b>COD collected</b><span>${fmt(t.cod_collected_minor, c)}</span></div>
  <div><b>Your commission</b><span>${fmt(t.seller_share_minor, c)}</span></div>
  <div><b>Not yet paid out</b><span>${fmt(t.unsettled_minor, c)}</span></div>
</div>
<table><thead><tr><th>Booked</th><th>Tracking</th><th>Recipient</th><th>Result</th><th class="num">COD</th><th class="num">Delivery charge</th><th class="num">Fees</th><th class="num">Commission</th><th class="num">Net to you</th><th>Payout</th></tr></thead>
<tbody>${shown.map(row).join('') || '<tr><td colspan="10" style="color:#666">No orders booked in this period.</td></tr>'}</tbody>
<tfoot>
<tr><th colspan="4">Finished — ${t.delivered} delivered, ${t.came_back} came back</th><th class="num">${fmt(t.cod_collected_minor, c)}</th><th class="num">${fmt(t.charge_minor, c)}</th><th class="num">${fmt(fees(t), c)}</th><th class="num">${fmt(t.seller_share_minor, c)}</th><th class="num">${fmt(t.seller_net_minor, c)}</th><th></th></tr>
${e.parcels ? `<tr class="muted"><td colspan="4">Still on the way — ${e.on_the_way} parcels (if delivered)</td><td class="num">${fmt(e.cod_collected_minor, c)}</td><td class="num">${fmt(e.charge_minor, c)}</td><td class="num">${fmt(fees(e), c)}</td><td class="num">${fmt(e.seller_share_minor, c)}</td><td class="num">${fmt(e.seller_net_minor, c)}</td><td></td></tr>` : ''}
</tfoot></table>
${cancelled ? `<p class="note">${cancelled} order${cancelled === 1 ? ' was' : 's were'} cancelled before pickup and moved no money; ${cancelled === 1 ? 'it is' : 'they are'} not listed.</p>` : ''}
<p class="note">Net to you = COD collected − delivery charge − fees + your commission. A negative figure is money you owe LEOEX — usually a delivery charge the sender paid you at the counter. For a parcel that came back, the delivery charge is the part the return policy bills, and fees include the return fee. Parcels still on the way are shown at what they will be if delivered and are not in the finished total. "Payout" shows the settlement that carried the parcel; your account statement shows the running balance after payouts and cash handed in.</p>
</body></html>`;
}

/**
 * The same book as the shop may see it: its own parcels, without what the
 * carrier cost or what LEOEX kept. Used for the seller's own screen and for
 * any copy an admin hands over.
 */
export function sellerOrdersView(b: OrderBook) {
  const strip = <T extends OrderBookTotals>({ carrier_cost_minor: _c, platform_profit_minor: _p, ...rest }: T) => rest;
  return {
    from: b.from, to: b.to, currency: b.currency, timezone: b.timezone,
    earned: strip(b.earned), expected: strip(b.expected),
    rows: b.rows.map(({ carrier_cost_minor: _c, platform_profit_minor: _p, courier: _k, seller: _s, seller_id: _i, ...r }) => r),
  };
}

/** The parcel facts company revenue needs — a subset of an order-book row. */
export type RevenueParcel = Pick<OrderBookParcel, 'status' | 'deliveredAt' | 'charges' | 'carrierAtFault' | 'deliveryPayer'>;

/**
 * What one parcel earned the platform, for company-wide totals.
 *
 * Summing every PLATFORM line overstated parcels that came back: their margin,
 * fees and COD fee are never billed under the return policy and never posted
 * to the ledger. This goes through `orderMoney`, so the Revenue page, the
 * dashboard and carrier profit report the same figure as the order book.
 * `revenue` is before absorbed carrier charges; `expense` is those charges.
 *
 * A parcel still on the road has earned nothing yet — the ledger posts the
 * revenue on delivery, and the order book keeps it out of its earned total —
 * so it counts zero here and its would-be profit is returned as `pending`.
 * Counting it at booking made the dashboard read higher than the books.
 */
export function parcelEarnings(p: RevenueParcel, billing: OutboundLegBilling) {
  const m = orderMoney({
    ...p, shipmentId: 0n, trackingNumber: '', bookedAt: new Date(0), closedAt: null, sellerId: 0, seller: '',
    courier: null, recipient: null, city: null, reference: null, goodsMinor: 0n, codCollectedMinor: 0n,
    codExpectedMinor: 0n, codStatus: null, settlement: null,
  }, billing);
  const expense = sumTypes(p.charges, PLATFORM_EXPENSE_TYPES);
  if (m.stage === 'ON_THE_WAY') {
    return { stage: m.stage, revenue: 0n, expense: 0n, courierCost: 0n, sellerMargin: 0n, customerCharge: 0n, pending: m.platformProfit };
  }
  return {
    stage: m.stage, pending: 0n,
    revenue: m.platformProfit + expense,
    expense,
    courierCost: m.carrierCost - expense,
    sellerMargin: m.stage === 'CAME_BACK' ? 0n : m.sellerShare,
    customerCharge: m.charge,
  };
}

// ── Month by month ──────────────────────────────────────────────────────

/**
 * One month of the book (Colombo booking month), the Monthly Income & COD
 * report on screen. Counts cover every parcel booked; money is earned only
 * on finished parcels (delivered or came back); a parcel still on the road
 * shows what it is expected to bring, kept apart.
 */
export interface FinanceMonth {
  month: string;
  parcels: number; delivered: number; came_back: number; on_the_way: number; cancelled: number;
  charge_minor: string; carrier_cost_minor: string; seller_share_minor: string;
  cod_fee_minor: string; return_fee_minor: string; platform_profit_minor: string;
  cod_collected_minor: string; goods_minor: string; seller_net_minor: string;
  /** Finished parcels where the receiver paid at the door. */
  cod_parcels: number;
  expected_charge_minor: string; expected_profit_minor: string; expected_cod_minor: string;
}

export function financeByMonth(rows: readonly OrderBookRow[], firstMonth: string, thisMonth: string): FinanceMonth[] {
  type M = { parcels: number; delivered: number; cameBack: number; onTheWay: number; cancelled: number; codParcels: number;
    charge: bigint; carrier: bigint; seller: bigint; codFee: bigint; returnFee: bigint; profit: bigint; cod: bigint; goods: bigint; net: bigint;
    eCharge: bigint; eProfit: bigint; eCod: bigint };
  const blank = (): M => ({ parcels: 0, delivered: 0, cameBack: 0, onTheWay: 0, cancelled: 0, codParcels: 0,
    charge: 0n, carrier: 0n, seller: 0n, codFee: 0n, returnFee: 0n, profit: 0n, cod: 0n, goods: 0n, net: 0n, eCharge: 0n, eProfit: 0n, eCod: 0n });
  const by = new Map<string, M>();
  for (const r of rows) {
    const key = r.booked_on.slice(0, 7);
    const m = by.get(key) ?? blank();
    by.set(key, m);
    m.parcels += 1;
    if (r.stage === 'CANCELLED') { m.cancelled += 1; continue; }
    if (r.stage === 'ON_THE_WAY') {
      m.onTheWay += 1;
      m.eCharge += BigInt(r.charge_minor); m.eProfit += BigInt(r.platform_profit_minor); m.eCod += BigInt(r.cod_collected_minor);
      continue;
    }
    if (r.stage === 'DELIVERED') m.delivered += 1; else m.cameBack += 1;
    if (r.payer === 'RECIPIENT') m.codParcels += 1;
    m.charge += BigInt(r.charge_minor); m.carrier += BigInt(r.carrier_cost_minor); m.seller += BigInt(r.seller_share_minor);
    m.codFee += BigInt(r.cod_fee_minor); m.returnFee += BigInt(r.return_fee_minor); m.profit += BigInt(r.platform_profit_minor);
    m.cod += BigInt(r.cod_collected_minor); m.goods += BigInt(r.goods_minor); m.net += BigInt(r.seller_net_minor);
  }
  const out: FinanceMonth[] = [];
  let [y, mo] = firstMonth.split('-').map(Number) as [number, number];
  for (;;) {
    const key = `${y}-${String(mo).padStart(2, '0')}`;
    if (key > thisMonth) break;
    const m = by.get(key) ?? blank();
    out.push({
      month: key, parcels: m.parcels, delivered: m.delivered, came_back: m.cameBack, on_the_way: m.onTheWay, cancelled: m.cancelled,
      charge_minor: m.charge.toString(), carrier_cost_minor: m.carrier.toString(), seller_share_minor: m.seller.toString(),
      cod_fee_minor: m.codFee.toString(), return_fee_minor: m.returnFee.toString(), platform_profit_minor: m.profit.toString(),
      cod_collected_minor: m.cod.toString(), goods_minor: m.goods.toString(), seller_net_minor: m.net.toString(),
      cod_parcels: m.codParcels,
      expected_charge_minor: m.eCharge.toString(), expected_profit_minor: m.eProfit.toString(), expected_cod_minor: m.eCod.toString(),
    });
    mo += 1; if (mo > 12) { mo = 1; y += 1; }
  }
  return out;
}
