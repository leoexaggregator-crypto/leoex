import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { SELLER_REMITTANCE } from './collections.js';
import { CUSTOMER_CHARGE_TYPES, sumTypes } from '../../common/charges.js';

/**
 * A seller's account statement: every rupee, in order, with a running balance.
 *
 * Every courier company gives a merchant one of these, and it is the thing a
 * shop reconciles against its own till book. The platform had all the facts
 * — a double-entry ledger, approved adjustments, settlements — but no screen
 * that put them in date order and ran a total down the side, so "why is my
 * balance this number" was answered by a breakdown of *types*, which nobody
 * can check against a drawer.
 *
 * Two parts, deliberately kept apart:
 *
 *   realised   — things that have happened: a COD collected on a delivered
 *                parcel, a return fee, a payout, cash handed to us. These are
 *                the ledger's SELLER_PAYABLE legs plus approved adjustments,
 *                and their running total is what the books say we owe.
 *   in flight  — charges riding on parcels not yet delivered. Nothing has
 *                been collected for them, so they are not on the statement
 *                as lines; they are shown as one figure so the closing
 *                balance can be tied, to the rupee, to the balance the app
 *                shows on its home screen.
 *
 * `closing + inFlight === account.balance` is asserted, not assumed. A
 * statement that does not tie to the screen is worse than none.
 */

export interface StatementLine {
  readonly at: Date;
  readonly kind: 'COD_COLLECTED' | 'DELIVERY_CHARGE' | 'PLATFORM_FEE' | 'RETURN_FEE' | 'RETURN_FEE_WAIVED' | 'FREIGHT_UNDELIVERED' | 'PAYOUT' | 'CASH_HANDED_OVER' | 'ADJUSTMENT_CREDIT' | 'ADJUSTMENT_DEBIT' | 'REVERSAL' | 'OTHER';
  readonly label: string;
  /** Tracking number, settlement id or adjustment note — whatever the line is about. */
  readonly ref: string | null;
  /** Positive: we owe the seller more. Negative: the seller owes us more. */
  readonly amountMinor: bigint;
  readonly runningMinor: bigint;
  readonly source: 'LEDGER' | 'ADJUSTMENT';
}

export interface AccountStatement {
  readonly sellerId: number;
  readonly currency: string;
  readonly from: Date | null;
  readonly to: Date;
  readonly openingMinor: bigint;
  readonly lines: readonly StatementLine[];
  readonly closingMinor: bigint;
  /** Charges on parcels still moving — exposure, not debt. */
  readonly inFlightMinor: bigint;
  readonly inFlightParcels: number;
  /** What the app shows. Must equal closing + inFlight. */
  readonly balanceMinor: bigint;
  /** balance − closing − inFlight. Zero when the statement ties; anything else is shown, never hidden. */
  readonly driftMinor: bigint;
  readonly ties: boolean;
  /** The statement runs to now, so it can be tied to the live balance. */
  readonly current: boolean;
  readonly sellerName: string;
  readonly totals: { readonly credits: bigint; readonly debits: bigint };
}

/** What a ledger memo means to a shopkeeper. */
function classify(memo: string | null, transactionId: string): { kind: StatementLine['kind']; label: string } {
  const m = (memo ?? '').toLowerCase();
  if (transactionId.startsWith('reverse-')) return { kind: 'REVERSAL', label: memo ?? 'Reversal' };
  if (m.includes('seller share of cod')) return { kind: 'COD_COLLECTED', label: 'COD collected on your parcel' };
  if (m.includes('owes delivery charge shortfall')) return { kind: 'DELIVERY_CHARGE', label: 'Delivery charge (goods below the charge)' };
  if (m.includes('freight owed to carrier (prepaid')) return { kind: 'DELIVERY_CHARGE', label: 'Delivery charge (prepaid parcel)' };
  if (m.includes('platform margin and fees (prepaid')) return { kind: 'PLATFORM_FEE', label: 'Platform fee (prepaid parcel)' };
  if (m.includes('return fee waived')) return { kind: 'RETURN_FEE_WAIVED', label: 'Return fee waived' };
  if (m.includes('return handling fee')) return { kind: 'RETURN_FEE', label: 'Return fee' };
  if (m.includes('undelivered parcel')) return { kind: 'FREIGHT_UNDELIVERED', label: m.includes('margin') ? 'Platform fee on a returned parcel' : 'Freight on a returned parcel' };
  if (m.includes('settlement paid')) return { kind: 'PAYOUT', label: 'Paid to your bank' };
  if (m.includes('cash received from seller')) return { kind: 'CASH_HANDED_OVER', label: 'Cash you handed to us' };
  if (m.includes('adjustment credited')) return { kind: 'ADJUSTMENT_CREDIT', label: memo! };
  if (m.includes('adjustment charged')) return { kind: 'ADJUSTMENT_DEBIT', label: memo! };
  return { kind: 'OTHER', label: memo ?? transactionId };
}

@Injectable()
export class AccountStatementService {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService) {}

  async build(sellerId: number, range: { from?: Date | null; to?: Date | null } = {}): Promise<AccountStatement> {
    const to = range.to ?? new Date();
    const from = range.from ?? null;

    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { currency: true, creditLimitMinor: true, businessName: true } });
    const payable = await this.prisma.ledgerAccount.findFirst({
      where: { companyId: 1, code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: BigInt(sellerId) },
      select: { id: true },
    });

    const [legs, adjustments, trackingByShipment, account] = await Promise.all([
      payable ? this.prisma.ledgerEntry.findMany({
        where: { OR: [{ debitAccountId: payable.id }, { creditAccountId: payable.id }], postedAt: { lte: to } },
        orderBy: [{ postedAt: 'asc' }, { id: 'asc' }],
      }) : Promise.resolve([]),
      // Approved only: an unapproved adjustment moves no money, and a
      // statement that showed it would be showing money that does not exist.
      this.prisma.adjustment.findMany({
        where: { sellerId, approvedBy: { not: null }, createdAt: { lte: to } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.trackingNumber.findMany({ where: { shipment: { order: { sellerId } } }, select: { shipmentId: true, number: true } })
        .then((rows) => new Map(rows.map((r) => [r.shipmentId?.toString() ?? '', r.number]))),
      this.orders.sellerAccount(sellerId, seller.currency, seller.creditLimitMinor),
    ]);

    type Raw = { at: Date; kind: StatementLine['kind']; label: string; ref: string | null; amountMinor: bigint; source: StatementLine['source'] };
    const raw: Raw[] = [];

    // An approved adjustment is posted to the ledger now (`adjustment-<id>`),
    // so it arrives here twice — once as a leg and once as a row. The leg is
    // the one that counts; the row only supplies the words. Rows approved
    // before postings existed have no leg and are still read from the table.
    const adjustmentById = new Map(adjustments.map((a) => [a.id.toString(), a]));
    const postedAdjustments = new Set<string>();
    const adjustmentLine = (a: (typeof adjustments)[number]) => {
      const cash = a.reasonCode === SELLER_REMITTANCE;
      return {
        kind: (cash ? 'CASH_HANDED_OVER' : a.direction === 'CREDIT' ? 'ADJUSTMENT_CREDIT' : 'ADJUSTMENT_DEBIT') as StatementLine['kind'],
        label: cash ? 'Cash you handed to us' : (a.note ?? a.reasonCode.replace(/_/g, ' ').toLowerCase()),
        ref: cash ? (a.note ?? null) : a.reasonCode,
      };
    };

    for (const e of legs) {
      // A credit on a liability raises what we owe the seller.
      const signed = e.creditAccountId === payable!.id ? e.amountMinor : -e.amountMinor;
      const adj = e.sourceType === 'ADJUSTMENT' ? adjustmentById.get(e.sourceId?.toString() ?? '') : undefined;
      if (e.sourceType === 'ADJUSTMENT' && e.sourceId != null) postedAdjustments.add(e.sourceId.toString());
      if (adj && !e.transactionId.startsWith('reverse-')) {
        raw.push({ at: e.postedAt, ...adjustmentLine(adj), amountMinor: signed, source: 'LEDGER' });
        continue;
      }
      const { kind, label } = classify(e.memo, e.transactionId);
      const ref = e.sourceType === 'SHIPMENT' || e.sourceType === 'RETURN'
        ? (trackingByShipment.get(e.sourceId?.toString() ?? '') ?? null)
        : e.sourceType === 'SETTLEMENT' ? `Statement #${e.sourceId}` : null;
      raw.push({ at: e.postedAt, kind, label, ref, amountMinor: signed, source: 'LEDGER' });
    }
    for (const a of adjustments) {
      if (postedAdjustments.has(a.id.toString())) continue;
      const signed = a.direction === 'CREDIT' ? a.amountMinor : -a.amountMinor;
      raw.push({ at: a.approvedAt ?? a.createdAt, ...adjustmentLine(a), amountMinor: signed, source: 'ADJUSTMENT' });
    }
    raw.sort((x, y) => x.at.getTime() - y.at.getTime());

    // Opening balance = everything before `from`; the window's lines run from there.
    let running = 0n;
    let opening = 0n;
    const lines: StatementLine[] = [];
    let credits = 0n, debits = 0n;
    for (const r of raw) {
      running += r.amountMinor;
      if (from && r.at < from) { opening = running; continue; }
      if (r.amountMinor > 0n) credits += r.amountMinor; else debits += -r.amountMinor;
      lines.push({ ...r, runningMinor: running });
    }
    const closing = running;

    // In flight is computed from the parcels themselves, not derived as
    // "whatever is left over": a derived figure would tie by construction and
    // tell nobody when the books and the screen disagree.
    const inFlightShipments = await this.prisma.shipment.findMany({
      where: {
        order: { sellerId }, deliveredAt: null,
        status: { notIn: ['CANCELLED', 'RETURNED', 'FAILED'] },
        settlementItems: { none: {} },
      },
      select: { chargeLines: { select: { type: true, amountMinor: true } } },
    });
    const inFlight = inFlightShipments.reduce(
      (acc, sh) => acc
        - sumTypes(sh.chargeLines, CUSTOMER_CHARGE_TYPES)
        - sumTypes(sh.chargeLines, ['COD_FEE', 'RETURN_FEE'])
        + sumTypes(sh.chargeLines, ['SELLER_MARGIN']),
      0n,
    );
    const balance = account.balance.minor;
    // The balance and in-flight figures are as of now, so the tie can only be
    // asserted on a statement that runs to now. One that stops in the past
    // closes where it closes; calling that "drift" told the shop to ring
    // finance about a perfectly good statement.
    const current = to.getTime() >= Date.now() - 60_000;
    const drift = current ? balance - closing - inFlight : 0n;

    return {
      sellerId, sellerName: seller.businessName, currency: seller.currency, from, to,
      openingMinor: opening, lines, closingMinor: closing,
      inFlightMinor: inFlight, inFlightParcels: inFlightShipments.length,
      balanceMinor: balance, driftMinor: drift, ties: drift === 0n, current,
      totals: { credits, debits },
    };
  }
}

/** Wire shape shared by the seller and admin endpoints. */
export function statementView(s: AccountStatement) {
  return {
    currency: s.currency,
    from: s.from, to: s.to,
    opening_minor: s.openingMinor.toString(),
    closing_minor: s.closingMinor.toString(),
    in_flight_minor: s.inFlightMinor.toString(),
    in_flight_parcels: s.inFlightParcels,
    balance_minor: s.balanceMinor.toString(),
    drift_minor: s.driftMinor.toString(),
    ties: s.ties,
    current: s.current,
    seller_name: s.sellerName,
    totals: { credits_minor: s.totals.credits.toString(), debits_minor: s.totals.debits.toString() },
    lines: s.lines.map((l) => ({
      at: l.at, kind: l.kind, label: l.label, ref: l.ref,
      amount_minor: l.amountMinor.toString(), running_minor: l.runningMinor.toString(), source: l.source,
    })),
  };
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmt = (minor: bigint, ccy: string) => {
  const neg = minor < 0n; const abs = neg ? -minor : minor;
  const s = (Number(abs) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${neg ? '−' : ''}${ccy} ${s}`;
};
const day = (d: Date | null) => d ? d.toISOString().slice(0, 10) : '';

/**
 * Printable statement. No script, no inline handlers: these tabs inherit the
 * opener's CSP and a stray onclick renders as nothing at all.
 */
export function statementHtml(s: AccountStatement): string {
  const c = s.currency;
  const rows = s.lines.map((l) => `<tr>
    <td>${day(l.at)}</td><td>${esc(l.label)}</td><td class="mono">${esc(l.ref)}</td>
    <td class="num">${l.amountMinor > 0n ? fmt(l.amountMinor, c) : ''}</td>
    <td class="num">${l.amountMinor < 0n ? fmt(-l.amountMinor, c) : ''}</td>
    <td class="num ${l.runningMinor < 0n ? 'neg' : ''}">${fmt(l.runningMinor, c)}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Account statement — ${esc(s.sellerName)}</title>
<style>
body{font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:32px;max-width:960px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#666;margin:0 0 18px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#555;background:#f8fafc}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.mono{font-family:ui-monospace,monospace;font-size:12px}.neg{color:#b91c1c}
.tie{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:18px 0;padding:14px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa}
.tie b{display:block;font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.04em;font-weight:600}.tie span{font-size:16px;font-weight:600}
.ok{color:#047857}.bad{color:#b91c1c}.note{color:#555;font-size:12px;margin-top:14px}
@media print{body{margin:12mm}.tie{break-inside:avoid}}
</style></head><body>
<h1>Account statement</h1>
<p class="sub">${esc(s.sellerName)} · ${s.from ? day(s.from) + ' to ' : 'up to '}${day(s.to)} · Positive = LEOEX owes you, negative = you owe LEOEX</p>
<div class="tie">
  <div><b>Opening balance</b><span>${fmt(s.openingMinor, c)}</span></div>
  <div><b>Closing (realised)</b><span>${fmt(s.closingMinor, c)}</span></div>
  <div><b>In flight (${s.inFlightParcels} parcels)</b><span>${fmt(s.inFlightMinor, c)}</span></div>
  <div><b>Account balance</b><span class="${s.ties ? 'ok' : 'bad'}">${fmt(s.balanceMinor, c)}</span></div>
</div>
<table><thead><tr><th>Date</th><th>Item</th><th>Reference</th><th class="num">Credit</th><th class="num">Debit</th><th class="num">Balance</th></tr></thead>
<tbody>${rows || '<tr><td colspan="6" style="color:#666">No movements in this period.</td></tr>'}</tbody>
<tfoot><tr><th colspan="3">Totals</th><th class="num">${fmt(s.totals.credits, c)}</th><th class="num">${fmt(s.totals.debits, c)}</th><th class="num">${fmt(s.closingMinor, c)}</th></tr></tfoot></table>
<p class="note">${s.current ? `Closing balance ${fmt(s.closingMinor, c)} + charges on parcels still in flight ${fmt(s.inFlightMinor, c)} = account balance ${fmt(s.balanceMinor, c)}${s.ties ? ' ✓' : ` — does not tie, unexplained ${fmt(s.driftMinor, c)}; please contact LEOEX finance.`}` : `This statement closes on ${day(s.to)}. In-flight charges and the account balance are shown as of today.`}</p>
</body></html>`;
}
