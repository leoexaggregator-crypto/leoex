import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { downloadCsv, downloadText, toCsv } from '../../components/csv';
import { downloadZip, type ZipEntry } from '../../components/zip';
import { downloadXlsx, colName, type XCell, type XSheet, type XStyle } from '../../components/xlsx';
import { useResource } from '../../components/DataPage';
import { colomboToday } from '../../components/ExportRange';
import { Icon } from '../../components/icons';
import { Page } from '../../components/Shell';
import { openPrintable } from '../../components/printable';
import { useToast } from '../../components/Toast';
import { ErrorNote, Spinner, Stat } from '../../components/ui';
import { SellerOrdersStatement } from './FinanceOverview';

/**
 * Reports → Finance: parcels and money month by month, the "Monthly Income &
 * COD" spreadsheet on one screen. Same arithmetic as Finance → Overview (the
 * order book): months by booking date in Sri Lanka time, money earned only on
 * finished parcels, test shops left out.
 */

interface FinanceMonth {
  month: string;
  parcels: number; delivered: number; came_back: number; on_the_way: number; cancelled: number;
  charge_minor: string; carrier_cost_minor: string; seller_share_minor: string;
  cod_fee_minor: string; return_fee_minor: string; platform_profit_minor: string;
  cod_collected_minor: string; goods_minor: string; seller_net_minor: string;
  cod_parcels: number;
  expected_charge_minor: string; expected_profit_minor: string; expected_cod_minor: string;
}

interface ShopTotals {
  seller_id: number; seller: string;
  parcels: number; delivered: number; came_back: number; on_the_way: number; cancelled: number;
  charge_minor: string; carrier_cost_minor: string; seller_share_minor: string; platform_profit_minor: string;
  cod_collected_minor: string; seller_net_minor: string;
}

/** Where a shop stands today, after payments — `finance/shop-balances`. */
interface ShopBalance {
  seller_id: number;
  /** Negative: the shop owes LEOEX. Positive: LEOEX owes the shop. */
  payable_now_minor: string;
  on_the_way_minor: string; on_the_way_parcels: number;
  pending_slips: number; pending_slips_minor: string;
  /** Top-ups the shop has paid in (approved "Pay LEOEX" slips). */
  paid_in_count: number; paid_in_minor: string;
  ties: boolean;
}

type Key = keyof FinanceMonth;
type Row =
  | { section: string }
  | { label: string; key: Key; hint?: string; money?: boolean; strong?: boolean; sub?: boolean }
  | { label: string; calc: (m: FinanceMonth) => string; hint?: string };

/** Rupees without the symbol: "-21,677.13", the way a spreadsheet cell shows it. */
const rs = (minor: string | number | bigint) => money(String(minor), '').replace(/^(-?)\s+/, '$1');
// Tolerant of a missing/empty value so a field an older API has not sent yet
// (e.g. before a restart) can never crash the page.
const big = (v: string | null | undefined) => BigInt(v || '0');

/** Gross profit (before courier cost): delivery charges + COD/return fees - seller commission, in minor units. */
const grossProfitMinor = (m: FinanceMonth) =>
  big(m.charge_minor) + big(m.cod_fee_minor) + big(m.return_fee_minor) - big(m.seller_share_minor);
/** The same, as a spreadsheet-style cell without the currency symbol. */
const grossProfit = (m: FinanceMonth) => rs(grossProfitMinor(m));

/** Profit per delivered parcel, in minor units, rounded to the cent. */
const perDelivered = (m: FinanceMonth) =>
  m.delivered > 0 ? rs((big(m.platform_profit_minor) * 2n + BigInt(m.delivered)) / (2n * BigInt(m.delivered))) : '—';

const ROWS: Row[] = [
  { section: 'Parcels' },
  { label: 'Parcels booked', key: 'parcels', hint: 'Every parcel booked by a real shop, cancelled included', strong: true },
  { label: 'Delivered', key: 'delivered' },
  { label: 'Came back (returned / failed)', key: 'came_back' },
  { label: 'Still on the road', key: 'on_the_way', hint: 'Not finished — its money is not counted yet' },
  { label: 'Cancelled', key: 'cancelled', hint: 'No money moved' },
  { section: 'Income — finished parcels only (Rs)' },
  { label: 'Delivery charges billed', key: 'charge_minor', money: true, hint: 'What customers or shops were charged for delivery' },
  { label: 'COD fee charged', key: 'cod_fee_minor', money: true, hint: 'Fee on cash-on-delivery parcels' },
  { label: 'Return fees', key: 'return_fee_minor', money: true },
  { label: 'Seller share of the margin', key: 'seller_share_minor', money: true, hint: 'Commission given to the shops' },
  { label: 'Gross profit (before courier cost)', calc: grossProfit, strong: true, hint: 'Delivery charges and fees minus seller commission — courier cost is not taken off here' },
  { label: 'Courier cost', key: 'carrier_cost_minor', money: true, hint: 'What the delivery companies are paid — shown separately, not inside the gross profit' },
  { label: 'LEOEX profit (after courier)', key: 'platform_profit_minor', money: true, strong: true, hint: 'What LEOEX kept — gross profit less courier cost (and any cost LEOEX absorbed on a parcel)' },
  { label: 'Profit per delivered parcel', calc: perDelivered },
  { section: 'COD — cash on delivery (Rs)' },
  { label: 'COD collected by riders', key: 'cod_collected_minor', money: true, hint: 'Cash collected at the door' },
  { label: 'of which goods value', key: 'goods_minor', money: true, sub: true, hint: "The shops' own sale amount" },
  { label: 'COD parcels (customer pays)', key: 'cod_parcels', hint: 'Finished parcels where the receiver paid' },
  { label: 'Net to shops after charges', key: 'seller_net_minor', money: true, hint: 'Minus = shops owe LEOEX' },
  { section: 'Still on the road — expected, not earned yet (Rs)' },
  { label: 'Expected delivery charges', key: 'expected_charge_minor', money: true },
  { label: 'Expected LEOEX profit', key: 'expected_profit_minor', money: true, hint: 'Counted when delivered' },
  { label: 'Expected COD to collect', key: 'expected_cod_minor', money: true },
];

const monthName = (key: string, month: 'short' | 'long' = 'long') =>
  `${new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-GB', { month, timeZone: 'UTC' })} ${key.slice(0, 4)}`;

function lastDay(key: string): string {
  const [y, m] = key.split('-').map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
  const today = colomboToday();
  return last < today ? last : today;
}

/** Every month added up; "per delivered" is worked out again from the sums. */
function totalOf(months: FinanceMonth[]): FinanceMonth {
  const t: Record<string, string | number> = { month: 'total' };
  for (const m of months) {
    for (const [k, v] of Object.entries(m)) {
      if (k === 'month') continue;
      if (typeof v === 'number') t[k] = ((t[k] as number) ?? 0) + v;
      else t[k] = (BigInt((t[k] as string) ?? '0') + BigInt(v)).toString();
    }
  }
  return t as unknown as FinanceMonth;
}

/** `?month=all` — every month on the page at once. */
const ALL = 'all';

/** A shop name made safe for a file name. */
const fileSafe = (v: string) => v.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'shop';

function cell(r: Exclude<Row, { section: string }>, m: FinanceMonth): string {
  if ('calc' in r) return r.calc(m);
  const v = m[r.key];
  return r.money ? rs(v as string) : String(v);
}

/** "Owes LEOEX Rs 1,200.00" / "LEOEX pays Rs 500.00" / "Settled", with slips still waiting. */
function BalanceNow({ b, loading }: { b: ShopBalance | undefined; loading: boolean }) {
  if (!b) return <span className="hint">{loading ? '…' : '—'}</span>;
  const v = big(b.payable_now_minor);
  const slip = b.pending_slips > 0 ? <small className="hint">slip Rs {rs(b.pending_slips_minor)} waiting</small> : null;
  const road = big(b.on_the_way_minor) !== 0n ? `Parcels still on the road (${b.on_the_way_parcels}) are not in it yet: ${rs(b.on_the_way_minor)}` : 'Nothing on the road';
  return (
    <span className="bal" title={road}>
      {v < 0n ? <><small>Owes LEOEX</small><b className="owe">Rs {rs(-v)}</b></>
        : v > 0n ? <><small>LEOEX pays</small><b className="pay">Rs {rs(v)}</b></>
          : <b className="hint">Settled</b>}
      {slip}
      {b.ties ? null : <small className="owe">check statement</small>}
    </span>
  );
}

interface CashPosition {
  cod_in_minor: string; merchant_in_minor: string; other_in_minor: string;
  merchant_out_minor: string; courier_out_minor: string; other_out_minor: string;
  courier_owed_minor: string;
  courier_owes_us_minor?: string;
  courier_lines?: { id: number; name: string; net_of_freight: boolean; charges_minor: string; cod_kept_minor: string; owed_minor: string }[];
  cash_in_hand_minor: string;
  shops_owe_minor?: string; shops_owe_count?: number;
  shops_owed_minor?: string; shops_owed_count?: number;
}


/** Rupees as a number, for a spreadsheet cell. */
const R = (minor: string | bigint | null | undefined) => Number(typeof minor === 'bigint' ? minor : big(minor)) / 100;

export interface WorkbookInput {
  months: FinanceMonth[];
  from: string; to: string;
  cash: CashPosition | null;
  period: { from: string; to: string; label: string } | null;
  shops: ShopTotals[] | null;
  balances: ShopBalance[] | null;
  generatedAt: string;
}

/**
 * The whole Finance page as one styled Excel workbook: Summary (key figures
 * and the cash-in-hand box), Monthly (the income & COD table) and Shops (the
 * shops table with today's balance). Same numbers as the screen; totals are
 * live SUM formulas so the sheet can be checked in Excel.
 */
export function financeWorkbook(inp: WorkbookInput): XSheet[] {
  const { months } = inp;
  const total = totalOf(months);
  const first = months[0]?.month, last = months[months.length - 1]?.month;
  const span = first && last ? `${monthName(first, 'short')} – ${monthName(last, 'short')}` : '';
  const meta = `Downloaded ${inp.generatedAt} (Sri Lanka time) · months ${span} · money counts finished parcels only · test shops left out`;
  const sheets: XSheet[] = [];

  // ── Summary ────────────────────────────────────────────────────────────
  {
    const rows: XCell[][] = [];
    const merges: string[] = [];
    const heights: Record<number, number> = {};
    const add = (r: XCell[], h?: number) => { rows.push(r); if (h) heights[rows.length - 1] = h; return rows.length; };
    const wide = (r: number) => merges.push(`A${r}:D${r}`);
    const pad = (s: XCell) => [s, { v: '', s: 'title' as const }, { v: '', s: 'title' as const }, { v: '', s: 'title' as const }];
    wide(add(pad({ v: 'LEOEX — Finance report', s: 'title' }), 34));
    wide(add([{ v: 'Profit, sales, COD and cash in hand', s: 'subtitle' }, { v: '', s: 'subtitle' }, { v: '', s: 'subtitle' }, { v: '', s: 'subtitle' }], 20));
    wide(add([{ v: meta, s: 'meta' }]));
    add([]);
    wide(add([{ v: 'Key figures', s: 'section' }, { v: '', s: 'section' }, { v: '', s: 'section' }, { v: '', s: 'section' }], 20));
    const finished = total.delivered + total.came_back;
    const kpi = (label: string, v: XCell, note: string) => { const r = add([{ v: label, s: 'kpiLabel' }, v, { v: note, s: 'kpiNote' }, { v: '', s: 'kpiNote' }], 30); merges.push(`C${r}:D${r}`); };
    kpi('Gross profit, all months', { v: R(grossProfitMinor(total)), s: 'kpiValue' }, 'Delivery charges and fees minus seller commission, before courier cost');
    kpi('LEOEX profit after courier', { v: R(total.platform_profit_minor), s: 'kpiValue' }, `${perDelivered(total)} per delivered parcel`);
    kpi('COD collected', { v: R(total.cod_collected_minor), s: 'kpiValue' }, `${total.cod_parcels} parcels paid at the door`);
    kpi('Parcels delivered', { v: `${total.delivered} of ${total.parcels}`, s: 'kpiValue' },
      finished > 0 ? `${Math.round((total.delivered / finished) * 100)}% of finished · ${total.on_the_way} on the road` : `${total.on_the_way} on the road`);
    add([]);

    const c = inp.cash;
    if (c) {
      wide(add([{ v: 'Cash in hand — money LEOEX is actually holding today', s: 'section' }, { v: '', s: 'section' }, { v: '', s: 'section' }, { v: '', s: 'section' }], 20));
      add([{ v: 'Item', s: 'head' }, { v: 'Rs', s: 'headNum' }, { v: 'Detail', s: 'head' }, { v: '', s: 'head' }]);
      merges.push(`C${rows.length}:D${rows.length}`);
      if (big(c.shops_owe_minor) !== 0n) add([{ v: `Not paid · merchants who owe LEOEX (${c.shops_owe_count ?? 0} shops)`, s: 'warnText' }, { v: -R(c.shops_owe_minor), s: 'warnMoney' }, { v: 'No top-up yet — the courier is already paid', s: 'warnText' }, { v: '', s: 'warnText' }]);
      if (big(c.shops_owed_minor) !== 0n) add([{ v: `Not paid yet · LEOEX owes merchants (${c.shops_owed_count ?? 0} shops)`, s: 'warnText' }, { v: -R(c.shops_owed_minor), s: 'warnMoney' }, { v: 'Payouts still due', s: 'warnText' }, { v: '', s: 'warnText' }]);
      const counted: number[] = [];
      const line = (label: string, minor: string | bigint | undefined, sign: 1 | -1, detail = '') => {
        if (big(typeof minor === 'bigint' ? minor.toString() : minor) === 0n) return;
        counted.push(add([{ v: label, s: 'text' }, { v: sign * R(minor), s: sign > 0 ? 'good' : 'bad' }, { v: detail, s: 'hint' }, { v: '', s: 'hint' }]));
      };
      line('Received · top-ups & cash from merchants', c.merchant_in_minor, 1);
      line('Received · other money in', c.other_in_minor, 1);
      line('Paid out · paid to merchants (payouts)', c.merchant_out_minor, -1);
      line('Still to pay · delivery company (courier)', c.courier_owed_minor, -1);
      for (const l of (c.courier_lines ?? []).filter((x) => big(x.owed_minor) !== 0n)) {
        const owe = big(l.owed_minor);
        add([{ v: `${l.name}`, s: 'textSub' }, { v: -R(owe), s: 'money' },
          { v: `Open bill ${rs(l.charges_minor)}${l.net_of_freight && big(l.cod_kept_minor) !== 0n ? ` − COD they still hold ${rs(l.cod_kept_minor)}` : ''} = ${owe < 0n ? 'they owe us' : 'we owe'} ${rs(owe < 0n ? -owe : owe)}`, s: 'hint' }, { v: '', s: 'hint' }]);
      }
      line('Still to come · from delivery company', c.courier_owes_us_minor, 1);
      line('Paid out · paid to couriers', c.courier_out_minor, -1);
      line('Paid out · other money out', c.other_out_minor, -1);
      const inHand = big(c.merchant_in_minor) + big(c.other_in_minor) - big(c.merchant_out_minor) - big(c.courier_out_minor) - big(c.other_out_minor) - big(c.courier_owed_minor) + big(c.courier_owes_us_minor);
      const cashRow = add([{ v: 'Cash in hand', s: 'totalText' }, { v: R(inHand), s: 'totalMoney', f: counted.length ? counted.map((r) => `B${r}`).join('+') : undefined }, { v: '', s: 'totalText' }, { v: '', s: 'totalText' }], 22);
      if (big(c.shops_owe_minor) !== 0n) {
        const np = add([{ v: 'Not paid · merchants who owe LEOEX', s: 'text' }, { v: -R(c.shops_owe_minor), s: 'bad' }, { v: '', s: 'hint' }, { v: '', s: 'hint' }]);
        add([{ v: 'Cash in hand (final)', s: 'finalText' }, { v: R(inHand - big(c.shops_owe_minor)), s: 'finalMoney', f: `B${cashRow}+B${np}` }, { v: '', s: 'finalText' }, { v: '', s: 'finalText' }], 26);
      }
      const n = add([{ v: 'Merchant top-ups − merchant payouts − what is still owed to the delivery companies. DEX keeps its delivery charge out of the COD it collects, so that COD is counted as already paying DEX — only the difference is still owed. COD is otherwise left out: it is the merchants\' money passing through.', s: 'hint' }], 44);
      wide(n);
    }
    sheets.push({ name: 'Summary', rows, merges, heights, widths: [52, 20, 62, 22], tab: 'FFC9A227' });
  }

  // ── Monthly ────────────────────────────────────────────────────────────
  {
    const n = months.length;
    const lastCol = colName(n + 2);
    const rows: XCell[][] = [];
    const merges: string[] = [`A1:${lastCol}1`, `A2:${lastCol}2`];
    rows.push([{ v: 'Monthly income & COD', s: 'title' }, ...Array.from({ length: n + 2 }, () => ({ v: '', s: 'title' as const }))]);
    rows.push([{ v: meta, s: 'meta' }]);
    rows.push([]);
    const thisMonth = colomboToday().slice(0, 7);
    rows.push([{ v: 'Measure', s: 'head' }, ...months.map((m) => ({ v: `${monthName(m.month, 'short')}${m.month === thisMonth ? ' (so far)' : ''}`, s: 'headNum' as const })), { v: 'Total', s: 'headNum' }, { v: 'What it means', s: 'head' }]);
    for (const r of ROWS) {
      const at = rows.length + 1;
      if ('section' in r) {
        rows.push([{ v: r.section, s: 'section' }, ...Array.from({ length: n + 2 }, () => ({ v: '', s: 'section' as const }))]);
        merges.push(`A${at}:${lastCol}${at}`);
        continue;
      }
      const strong = 'strong' in r && r.strong;
      const isMoney = 'calc' in r || ('money' in r && r.money);
      const profit = 'key' in r && r.key === 'platform_profit_minor';
      const style: XStyle = profit ? 'good' : isMoney ? (strong ? 'moneyB' : 'money') : (strong ? 'intB' : 'int');
      const val = (m: FinanceMonth): number | string => {
        if ('calc' in r) {
          if (r.calc === perDelivered) return m.delivered > 0 ? R(m.platform_profit_minor) / m.delivered : '—';
          return R(grossProfitMinor(m));
        }
        const v = m[r.key];
        return 'money' in r && r.money ? R(v as string) : Number(v);
      };
      const perDel = 'calc' in r && r.calc === perDelivered;
      const totVal = val(total);
      rows.push([
        { v: r.label, s: 'sub' in r && r.sub ? 'textSub' : strong ? 'textB' : 'text' },
        ...months.map((m): XCell => ({ v: val(m), s: style })),
        perDel ? { v: totVal, s: 'totalMoney' } : { v: totVal, s: isMoney ? 'totalMoney' : 'totalInt', f: n ? `SUM(B${at}:${colName(n)}${at})` : undefined },
        { v: r.hint ?? '', s: 'hint' },
      ]);
    }
    sheets.push({ name: 'Monthly', rows, merges, widths: [38, ...months.map(() => 17), 17, 84], freeze: { rows: 4, cols: 1 }, heights: { 0: 30 }, tab: 'FF111111', landscape: true });
  }

  // ── Shops ──────────────────────────────────────────────────────────────
  if (inp.period && inp.shops) {
    const bal = new Map((inp.balances ?? []).map((b) => [b.seller_id, b]));
    const head = ['Shop', 'ID', 'Paid in (top-ups, all time)', 'Balance now (Rs) — minus = shop owes LEOEX', 'Where it stands today', 'Slip waiting', 'Parcels', 'Delivered', 'Came back', 'On the road', 'Cancelled', 'Charges', 'Courier cost', 'Seller share', 'LEOEX profit', 'COD collected', 'Net to shop'];
    const lastCol = colName(head.length - 1);
    const rows: XCell[][] = [];
    const merges = [`A1:${lastCol}1`, `A2:${lastCol}2`, `A3:${lastCol}3`];
    rows.push([{ v: `Shops — ${inp.period.label}`, s: 'title' }, ...head.slice(1).map(() => ({ v: '', s: 'title' as const }))]);
    rows.push([{ v: `${inp.period.from} to ${inp.period.to} · highest LEOEX profit first · "Balance now" is today after every payment, not only this period`, s: 'meta' }]);
    let owe = 0n, owed = 0n, paidIn = 0n;
    for (const b of inp.balances ?? []) { const v = big(b.payable_now_minor); if (v < 0n) owe -= v; else owed += v; paidIn += big(b.paid_in_minor); }
    rows.push([{ v: `Today: shops owe LEOEX Rs ${rs(owe)} · LEOEX owes shops Rs ${rs(owed)} · top-ups paid in Rs ${rs(paidIn)}`, s: 'warnText' }, ...head.slice(1).map(() => ({ v: '', s: 'warnText' as const }))]);
    rows.push([]);
    rows.push(head.map((h, i) => ({ v: h, s: i <= 1 || i === 4 ? 'head' as const : 'headNum' as const })));
    const headRow = rows.length;
    for (const s of inp.shops) {
      const b = bal.get(s.seller_id);
      const now = b ? big(b.payable_now_minor) : null;
      rows.push([
        { v: s.seller, s: 'textB' }, { v: s.seller_id, s: 'int' },
        { v: b ? R(b.paid_in_minor) : '', s: 'money' },
        { v: now == null ? '' : R(now), s: now != null && now < 0n ? 'bad' : now != null && now > 0n ? 'good' : 'money' },
        { v: now == null ? '' : now < 0n ? 'Shop owes LEOEX' : now > 0n ? 'LEOEX pays shop' : 'Settled', s: 'text' },
        { v: b && big(b.pending_slips_minor) !== 0n ? R(b.pending_slips_minor) : '', s: 'money' },
        { v: s.parcels, s: 'int' }, { v: s.delivered, s: 'int' }, { v: s.came_back, s: 'int' }, { v: s.on_the_way, s: 'int' }, { v: s.cancelled, s: 'int' },
        { v: R(s.charge_minor), s: 'money' }, { v: R(s.carrier_cost_minor), s: 'money' }, { v: R(s.seller_share_minor), s: 'money' },
        { v: R(s.platform_profit_minor), s: 'good' }, { v: R(s.cod_collected_minor), s: 'money' }, { v: R(s.seller_net_minor), s: 'money' },
      ]);
    }
    const end = rows.length;
    if (end > headRow) {
      const sum = (i: number, isMoney: boolean): XCell => {
        const col = colName(i);
        let v = 0;
        for (let r = headRow; r < end; r++) { const c = rows[r]![i] as { v: number | string }; if (typeof c?.v === 'number') v += c.v; }
        return { v: Math.round(v * 100) / 100, s: isMoney ? 'totalMoney' : 'totalInt', f: `SUBTOTAL(9,${col}${headRow + 1}:${col}${end})` };
      };
      rows.push([{ v: `Total (${end - headRow} shops)`, s: 'totalText' }, { v: '', s: 'totalText' }, sum(2, true), sum(3, true), { v: '', s: 'totalText' }, sum(5, true),
        sum(6, false), sum(7, false), sum(8, false), sum(9, false), sum(10, false), sum(11, true), sum(12, true), sum(13, true), sum(14, true), sum(15, true), sum(16, true)]);
    }
    sheets.push({
      name: 'Shops', rows, merges, heights: { 0: 30, [headRow - 1]: 42 },
      widths: [34, 7, 14, 18, 17, 12, 9, 10, 10, 10, 10, 13, 13, 13, 13, 14, 13],
      freeze: { rows: headRow, cols: 1 }, autoFilter: `A${headRow}:${lastCol}${Math.max(end, headRow)}`, tab: 'FFC62828', landscape: true,
    });
  }
  return sheets;
}

export function FinanceReport() {
  const { data, error } = useResource<{ from: string; to: string; months: FinanceMonth[]; truncated: boolean }>('/v1/admin/finance/monthly');
  const cash = useResource<CashPosition>('/v1/admin/finance/cash-position');
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const { me } = useAuth();
  const superAdmin = Boolean(me?.roles.includes('super_admin'));
  const months = data?.months ?? [];
  const withParcels = months.filter((m) => m.parcels > 0);
  const wanted = params.get('month');
  const selected = wanted === ALL && months.length > 0 ? ALL
    : wanted && months.some((m) => m.month === wanted) ? wanted
      : withParcels[withParcels.length - 1]?.month ?? null;
  const pick = (key: string) => { const n = new URLSearchParams(params); n.set('month', key); setParams(n, { replace: true }); };
  // The days the shops table and the statements cover: one month, or every month on the page.
  const period = !selected || !data ? null
    : selected === ALL ? { from: data.from, to: data.to,
      label: months.length > 1 ? `all months (${monthName(months[0]!.month, 'short')} – ${monthName(months[months.length - 1]!.month, 'short')})` : 'all months' }
      : { from: `${selected}-01`, to: lastDay(selected), label: monthName(selected) };
  const shops = useResource<{ by_seller: ShopTotals[] }>(
    period ? `/v1/admin/finance/order-book?from=${period.from}&to=${period.to}` : null, [period?.from, period?.to]);

  // Today's balance for every shop listed, whatever period is picked.
  const shopIds = (shops.data?.by_seller ?? []).map((s) => s.seller_id).join(',');
  const balances = useResource<{ as_of: string; shops: ShopBalance[] }>(
    shopIds ? `/v1/admin/finance/shop-balances?ids=${shopIds}` : null, [shopIds]);
  const balanceOf = (id: number) => balances.data?.shops.find((b) => b.seller_id === id);
  const owedToUs = (balances.data?.shops ?? []).reduce((a, b) => (big(b.payable_now_minor) < 0n ? a - big(b.payable_now_minor) : a), 0n);
  const owedByUs = (balances.data?.shops ?? []).reduce((a, b) => (big(b.payable_now_minor) > 0n ? a + big(b.payable_now_minor) : a), 0n);
  const paidInTotal = (balances.data?.shops ?? []).reduce((a, b) => a + big(b.paid_in_minor), 0n);

  // One shop's statement, opened under the shops table. Its own date bar can
  // move away from the period; picking another month starts it over.
  const [open, setOpen] = useState<ShopTotals | null>(null);
  const [range, setRange] = useState<[string, string] | null>(null);
  const stmtRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(null); setRange(null); }, [selected]);
  useEffect(() => { if (open) stmtRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [open]);
  const showStatement = (s: ShopTotals) => { setRange(null); setOpen((o) => (o?.seller_id === s.seller_id ? null : s)); };

  const statementPdf = async (s: ShopTotals, from: string, to: string) => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(`/v1/admin/sellers/${s.seller_id}/orders-statement/print?from=${from}&to=${to}`, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the statement tab.');
    } catch (err) { tab?.close(); toast.err('Could not open the statement', (err as Error).message); }
  };
  const statementExcel = async (s: ShopTotals, from: string, to: string) => {
    try {
      downloadText(await api<string>(`/v1/admin/sellers/${s.seller_id}/orders-statement/csv?from=${from}&to=${to}`, { raw: true }),
        `statement-${fileSafe(s.seller)}_${from}_to_${to}.csv`);
    } catch (err) { toast.err('Could not download the statement', (err as Error).message); }
  };
  /** The shops table as spreadsheet rows, with today's balance. */
  const shopRows = () => (shops.data?.by_seller ?? []).map((s) => {
      const b = balanceOf(s.seller_id);
      const now = b ? big(b.payable_now_minor) : null;
      return {
      shop: s.seller, seller_id: s.seller_id, parcels: s.parcels, delivered: s.delivered, came_back: s.came_back,
      on_the_way: s.on_the_way, cancelled: s.cancelled, charge_minor: s.charge_minor, carrier_cost_minor: s.carrier_cost_minor,
      seller_share_minor: s.seller_share_minor, leoex_profit_minor: s.platform_profit_minor,
      cod_collected_minor: s.cod_collected_minor, net_to_shop_minor: s.seller_net_minor,
      balance_today: now == null ? '' : now < 0n ? 'shop owes LEOEX' : now > 0n ? 'LEOEX owes shop' : 'settled',
      balance_today_minor: now == null ? '' : (now < 0n ? -now : now).toString(),
      paid_in_minor: b ? b.paid_in_minor : '',
      slips_waiting_minor: b ? b.pending_slips_minor : '',
      };
    });
  const shopsExcel = () => {
    if (!period || !shops.data) return;
    downloadCsv(shopRows(), `leoex-shops_${period.from}_to_${period.to}`);
  };

  // Full account numbers: Super Admin only (the API checks too, and logs every download).
  const [bankBusy, setBankBusy] = useState(false);
  const bankDetails = async () => {
    if (bankBusy) return;
    if (!window.confirm('This file has every shop\'s FULL bank account number.\n\nKeep it safe and do not send it to anyone outside LEOEX. The download is recorded.\n\nDownload now?')) return;
    setBankBusy(true);
    try {
      downloadText(await api<string>('/v1/admin/finance/bank-details/csv', { raw: true }), `leoex-shop-bank-details_${colomboToday()}.csv`);
      toast.ok('Bank details downloaded', 'Every shop, with today\'s balance. Keep the file safe.');
    } catch (err) { toast.err('Could not download bank details', (err as Error).message); }
    finally { setBankBusy(false); }
  };

  // One ZIP: the all-shops sheet plus every shop's own statement (the shop's
  // copy, as the Excel button gives it), fetched four at a time.
  const [zipping, setZipping] = useState<string | null>(null);
  const zipAll = async () => {
    if (!period || !shops.data || zipping) return;
    const list = shops.data.by_seller;
    const tag = `${period.from}_to_${period.to}`;
    const files: ZipEntry[] = [{ name: `00-all-shops_${tag}.csv`, data: toCsv(shopRows()) }];
    const failed: string[] = [];
    const queue = [...list];
    let done = 0;
    setZipping(`0 / ${list.length}`);
    const worker = async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        try {
          const csv = await api<string>(`/v1/admin/sellers/${s.seller_id}/orders-statement/csv?from=${period.from}&to=${period.to}`, { raw: true });
          files.push({ name: `shops/${String(s.seller_id).padStart(3, '0')}-${fileSafe(s.seller)}_${tag}.csv`, data: csv });
        } catch (err) { failed.push(`${s.seller} (#${s.seller_id}): ${(err as Error).message}`); }
        setZipping(`${++done} / ${list.length}`);
      }
    };
    try {
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (failed.length) files.push({ name: 'NOT-INCLUDED.txt', data: `These shops could not be added — download them one by one:\r\n${failed.join('\r\n')}\r\n` });
      files.sort((a, b) => a.name.localeCompare(b.name));
      downloadZip(files, `leoex-shop-statements_${tag}.zip`);
      if (failed.length) toast.err(`${failed.length} shop(s) left out`, 'See NOT-INCLUDED.txt in the ZIP.');
      else toast.ok('ZIP ready', `All shops + ${list.length} shop statements, ${period.label}.`);
    } finally { setZipping(null); }
  };

  if (error) return <Page title="Finance"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Finance"><Spinner /></Page>;

  const total = totalOf(months);
  const thisMonth = colomboToday().slice(0, 7);
  const maxProfit = Math.max(1, ...months.map((m) => Number(m.platform_profit_minor)));
  const finished = total.delivered + total.came_back;

  const fullExcel = () => {
    try {
      const now = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' });
      downloadXlsx(financeWorkbook({
        months, from: data.from, to: data.to, cash: cash.data ?? null, period,
        shops: shops.data?.by_seller ?? null, balances: balances.data?.shops ?? null, generatedAt: now,
      }), `leoex-finance-report_${colomboToday()}`);
      toast.ok('Excel ready', `Summary, Monthly${period && shops.data ? ` and Shops (${period.label})` : ''} sheets.`);
    } catch (err) { toast.err('Could not make the Excel file', (err as Error).message); }
  };

  const exportCsv = () => downloadCsv(
    [...months, { ...total, month: 'TOTAL' }].map((m) => ({ ...m, gross_profit_minor: grossProfitMinor(m).toString(), profit_per_delivered: perDelivered(m) })),
    `leoex-finance-by-month_${data.from}_to_${data.to}`,
  );

  return (
    <Page title="Finance" actions={
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm primary" onClick={fullExcel} disabled={months.length === 0 || (!!period && !shops.data && !shops.error)}
          title="The whole page in one Excel file: key figures, cash in hand, monthly table and the shops table">
          Download full page (Excel)
        </button>
        <button className="btn sm" onClick={exportCsv} disabled={months.length === 0}>Monthly table (CSV)</button>
      </div>
    }>
      <div className="hint" style={{ marginBottom: 14 }}>
        Months by booking date, Sri Lanka time. Money counts finished parcels only (delivered or came back) — parcels
        still on the road are shown apart as expected. Test shops are left out. Same calculation as Finance → Overview.
      </div>

      {months.length === 0 ? <div className="card empty">No parcels booked yet.</div> : (
        <>
          <div className="grid g4">
            <Stat icon={<Icon.coins />} hue="pine" tone="good" label="Gross profit, all months" value={money(String(grossProfitMinor(total)))} />
            <Stat icon={<Icon.trend />} hue="blue" label="LEOEX profit after courier" value={money(total.platform_profit_minor)}
              sub={`${perDelivered(total)} per delivered parcel`} />
            <Stat icon={<Icon.wallet />} hue="amber" label="COD collected" value={money(total.cod_collected_minor)}
              sub={`${total.cod_parcels} parcels paid at the door`} />
            <Stat icon={<Icon.package />} hue="violet" label="Parcels delivered" value={`${total.delivered} of ${total.parcels}`}
              sub={finished > 0 ? `${Math.round((total.delivered / finished) * 100)}% of finished · ${total.on_the_way} on the road` : `${total.on_the_way} on the road`} />
          </div>

          {cash.data ? (() => {
            const c = cash.data!;
            // COD collected is money that passes through to merchants, not LEOEX's own
            // cash, so it is left out here (owner, 2026-12-14).
            const inHand = big(c.merchant_in_minor) + big(c.other_in_minor) - big(c.merchant_out_minor) - big(c.courier_out_minor) - big(c.other_out_minor) - big(c.courier_owed_minor) + big(c.courier_owes_us_minor);
            const Line = ({ label, v, sign }: { label: string; v: string; sign: '+' | '-' }) =>
              big(v) === 0n ? null : (
                <div className="cih-line"><span>{sign === '+' ? 'Received' : 'Paid out'} · {label}</span>
                  <b className={sign === '+' ? 'in' : 'out'}>{sign === '-' ? '-' : '+'} Rs {rs(v)}</b></div>
              );
            return (
              <div className="card cih" style={{ marginTop: 18 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                  <h3 style={{ margin: 0 }}>Cash in hand</h3>
                  <span className="hint">Money LEOEX is actually holding today</span>
                </div>
                {big(c.shops_owe_minor) === 0n && big(c.shops_owed_minor) === 0n ? null : (
                  <div className="cih-shops">
                    {big(c.shops_owe_minor) === 0n ? null : (
                      <div className="cih-line"><span>Not paid · merchants who owe LEOEX ({c.shops_owe_count} shops — no top-up yet, the courier is already paid) <Link to="/admin/overdue">collect →</Link></span>
                        <b className="out">- Rs {rs(c.shops_owe_minor!)}</b></div>
                    )}
                    {big(c.shops_owed_minor) === 0n ? null : (
                      <div className="cih-line"><span>Not paid yet · LEOEX owes merchants ({c.shops_owed_count} shops — payouts still due)</span>
                        <b className="out">- Rs {rs(c.shops_owed_minor!)}</b></div>
                    )}
                  </div>
                )}
                <div className="cih-rows">
                  <Line label="top-ups &amp; cash from merchants" v={c.merchant_in_minor} sign="+" />
                  <Line label="other money in" v={c.other_in_minor} sign="+" />
                  <Line label="paid to merchants (payouts)" v={c.merchant_out_minor} sign="-" />
                  {big(c.courier_owed_minor) === 0n ? null : (
                    <div className="cih-line"><span>Still to pay · delivery company (courier)</span>
                      <b className="out">- Rs {rs(c.courier_owed_minor)}</b></div>
                  )}
                  {big(c.courier_owes_us_minor) === 0n ? null : (
                    <div className="cih-line"><span>Still to come · from delivery company (COD more than their charges)</span>
                      <b className="in">+ Rs {rs(c.courier_owes_us_minor!)}</b></div>
                  )}
                  {(c.courier_lines ?? []).filter((l) => big(l.owed_minor) !== 0n).map((l) => (
                    <div key={l.id} className="cih-sub">
                      {l.name}: open bill Rs {rs(l.charges_minor)}
                      {l.net_of_freight && big(l.cod_kept_minor) !== 0n ? <> − COD they still hold Rs {rs(l.cod_kept_minor)}</> : null}
                      {' = '}{big(l.owed_minor) < 0n ? <>they owe us Rs {rs(String(-big(l.owed_minor)))}</> : <>we owe Rs {rs(l.owed_minor)}</>}
                    </div>
                  ))}
                  <Line label="paid to couriers" v={c.courier_out_minor} sign="-" />
                  <Line label="other money out" v={c.other_out_minor} sign="-" />
                  <div className="cih-total"><span>Cash in hand</span><b className={inHand < 0n ? 'out' : 'in'}>Rs {rs(inHand)}</b></div>
                  {big(c.shops_owe_minor) === 0n ? null : (() => {
                    // Owner's rule (2026-12-15): the final figure takes the shops'
                    // unpaid amount off cash in hand.
                    const final = inHand - big(c.shops_owe_minor);
                    return (
                      <>
                        <div className="cih-line"><span>Not paid · merchants who owe LEOEX</span>
                          <b className="out">- Rs {rs(c.shops_owe_minor!)}</b></div>
                        <div className="cih-total cih-final"><span>Cash in hand (final)</span><b className={final < 0n ? 'out' : 'in'}>Rs {rs(String(final))}</b></div>
                      </>
                    );
                  })()}
                </div>
                <div className="hint" style={{ marginTop: 8 }}>Merchant top-ups − merchant payouts − what is still owed to the delivery companies. DEX keeps its delivery charge out of the COD it collects, so that COD is counted as already paying DEX — only the difference is still owed. COD is otherwise left out: it is the merchants' money passing through.</div>
              </div>
            );
          })() : null}

          <div className="card" style={{ marginTop: 18 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0 }}>LEOEX profit and sales month by month</h3>
              <span className="hint">Expected profit from parcels still on the road: <b>{money(total.expected_profit_minor)}</b></span>
            </div>
            <div className="mchart">
              {months.map((m) => {
                const pct = (Number(m.platform_profit_minor) / maxProfit) * 100;
                const zero = Number(m.platform_profit_minor) <= 0;
                return (
                  <button key={m.month} type="button" className={`mcol${selected === m.month ? ' on' : ''}`} onClick={() => pick(m.month)}
                    aria-pressed={selected === m.month}
                    title={`${monthName(m.month)}: sales Rs ${rs(m.charge_minor)}, profit Rs ${rs(m.platform_profit_minor)}, ${m.delivered} delivered parcels. Click to see its shops.`}>
                    <span className="marea">
                      <span className="mval" style={{ fontSize: 13 }}>{rs(m.platform_profit_minor).replace(/\.\d\d$/, '')}</span>
                      <span className={`mbar${zero ? ' zero' : ''}`} style={{ height: `calc((100% - 24px) * ${Math.max(pct, zero ? 0 : 2) / 100})` }}>
                        <i className="d" style={{ flexGrow: 1 }} />
                      </span>
                    </span>
                    <span className="mlab">{monthName(m.month, 'short').split(' ')[0]}
                      <small className="msale">Sales <b>Rs {rs(m.charge_minor).replace(/\.\d\d$/, '')}</b></small>
                      <small>{m.parcels} parcels</small>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mlegend"><span><i className="d" />LEOEX profit (Rs), finished parcels</span><span><b>Sales</b> = delivery charges billed, finished parcels</span><span className="hint">Click a month — or Total — to see its shops and their statements below.</span></div>
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <h3>Monthly income &amp; COD</h3>
            <div className="xl-wrap">
              <table className="xl">
                <thead>
                  <tr>
                    <th>Measure</th>
                    {months.map((m) => (
                      <th key={m.month} className={`num${selected === m.month ? ' on' : ''}`} onClick={() => pick(m.month)} style={{ cursor: 'pointer' }}>
                        {monthName(m.month, 'short')}{m.month === thisMonth ? <small> so far</small> : null}
                      </th>
                    ))}
                    <th className={`num tot${selected === ALL ? ' on' : ''}`} onClick={() => pick(ALL)} style={{ cursor: 'pointer' }}
                      title="See every month's shops below">Total</th>
                    <th className="what">What it means</th>
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r, i) => 'section' in r ? (
                    <tr key={i} className="sec"><td colSpan={months.length + 3}>{r.section}</td></tr>
                  ) : (
                    <tr key={i} className={`${'strong' in r && r.strong ? 'strong' : ''}${'sub' in r && r.sub ? ' sub' : ''}${'key' in r && r.key === 'platform_profit_minor' ? ' profit' : ''}`}>
                      <td>{r.label}</td>
                      {months.map((m) => {
                        const v = cell(r, m);
                        return <td key={m.month} className={`num${selected === m.month ? ' on' : ''}${v.startsWith('-') ? ' neg' : ''}`}>{v}</td>;
                      })}
                      <td className={`num tot${selected === ALL ? ' on' : ''}${cell(r, total).startsWith('-') ? ' neg' : ''}`}>{cell(r, total)}</td>
                      <td className="what">{r.hint ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {period ? (
            <div className="card" style={{ marginTop: 18 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0 }}>Shops — {period.label}</h3>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn sm" onClick={shopsExcel} disabled={!shops.data || shops.data.by_seller.length === 0 || (!balances.data && !balances.error)}>Download shops for Excel</button>
                  <button className="btn sm primary" onClick={zipAll} disabled={!!zipping || !shops.data || shops.data.by_seller.length === 0 || (!balances.data && !balances.error)}
                    title="One ZIP: the all-shops sheet + every shop's statement for Excel, for the months picked">
                    {zipping ? `Making ZIP… ${zipping}` : 'Download all (ZIP)'}
                  </button>
                  {superAdmin ? (
                    <button className="btn sm" onClick={bankDetails} disabled={bankBusy}
                      title="Every shop's bank, branch, holder and full account number, with today's balance — Super Admin only">
                      {bankBusy ? 'Preparing…' : 'Bank details (Excel)'}
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="row month-pick" role="group" aria-label="Which months">
                <button type="button" className={`btn sm${selected === ALL ? ' primary' : ''}`} aria-pressed={selected === ALL} onClick={() => pick(ALL)}>All months</button>
                {withParcels.map((m) => (
                  <button key={m.month} type="button" className={`btn sm${selected === m.month ? ' primary' : ''}`} aria-pressed={selected === m.month}
                    onClick={() => pick(m.month)}>{monthName(m.month, 'short')}</button>
                ))}
              </div>
              <div className="hint" style={{ marginBottom: 8 }}>
                Highest LEOEX profit first. Money counts finished parcels only. <b>Balance now</b> is where the shop stands today after
                every payment, the amount to collect or to pay — it is not limited to the period above. <b>Statement</b> opens the shop's order-by-order
                statement here; <b>PDF</b> and <b>Excel</b> download the shop's copy (no courier cost or LEOEX profit on it).
              </div>
              {balances.data && balances.data.shops.length > 0 ? (
                <div className="bal-sum">
                  <span>Today, after payments:</span>
                  <span className="owe">Shops owe LEOEX <b>Rs {rs(owedToUs)}</b></span>
                  <span className="pay">LEOEX owes shops <b>Rs {rs(owedByUs)}</b></span>
                  <span>Top-ups paid in <b>Rs {rs(paidInTotal)}</b></span>
                  <Link to="/admin/overdue">Collect overdue →</Link>
                </div>
              ) : balances.error ? <ErrorNote error={balances.error} /> : null}
              {shops.error ? <ErrorNote error={shops.error} /> : !shops.data ? <Spinner /> : (
                <div className="tablewrap shops-wrap" style={{ border: 0 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Shop</th><th>Statement</th><th className="num" title="Top-ups the shop paid in (approved Pay LEOEX slips), all time">Paid in</th><th className="num" title="Today, after everything paid in and out — not only this period">Balance now</th><th className="num">Parcels</th><th className="num">Delivered</th><th className="num">Came back</th>
                        <th className="num">On the road</th><th className="num">Charges</th><th className="num">Courier cost</th>
                        <th className="num">Seller share</th><th className="num">LEOEX profit</th><th className="num">COD collected</th><th className="num">Net to shop</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shops.data.by_seller.length === 0 ? <tr><td colSpan={14} className="empty">No parcels in this period.</td></tr>
                        : shops.data.by_seller.map((s) => (
                          <tr key={s.seller_id} className={open?.seller_id === s.seller_id ? 'on' : undefined}>
                            <td data-label="Shop" className="shop"><b>{s.seller}</b></td>
                            <td data-label="Statement">
                              <div className="row stmt-btns">
                                <button type="button" className={`btn sm${open?.seller_id === s.seller_id ? ' primary' : ''}`}
                                  aria-expanded={open?.seller_id === s.seller_id} onClick={() => showStatement(s)}>
                                  {open?.seller_id === s.seller_id ? 'Hide' : 'Statement'}
                                </button>
                                <button type="button" className="btn sm" title={`${s.seller} — statement PDF, ${period.label}`}
                                  onClick={() => statementPdf(s, period.from, period.to)}>PDF</button>
                                <button type="button" className="btn sm" title={`${s.seller} — statement for Excel, ${period.label}`}
                                  onClick={() => statementExcel(s, period.from, period.to)}>Excel</button>
                              </div>
                            </td>
                            <td className="num" data-label="Paid in">{(() => { const b = balanceOf(s.seller_id); return b && big(b.paid_in_minor) > 0n ? <span title={`${b.paid_in_count} top-up${b.paid_in_count === 1 ? '' : 's'}`}>{rs(b.paid_in_minor)}</span> : <span className="hint">—</span>; })()}</td>
                            <td className="num bal-now" data-label="Balance now"><BalanceNow b={balanceOf(s.seller_id)} loading={!balances.data && !balances.error} /></td>
                            <td className="num" data-label="Parcels">{s.parcels}</td>
                            <td className="num" data-label="Delivered">{s.delivered}</td>
                            <td className="num" data-label="Came back">{s.came_back}</td>
                            <td className="num" data-label="On the road">{s.on_the_way}</td>
                            <td className="num" data-label="Charges">{rs(s.charge_minor)}</td>
                            <td className="num" data-label="Courier cost">{rs(s.carrier_cost_minor)}</td>
                            <td className="num" data-label="Seller share">{rs(s.seller_share_minor)}</td>
                            <td className="num" data-label="LEOEX profit"><b>{rs(s.platform_profit_minor)}</b></td>
                            <td className="num" data-label="COD collected">{rs(s.cod_collected_minor)}</td>
                            <td className={`num${s.seller_net_minor.startsWith('-') ? ' neg' : ''}`} data-label="Net to shop">{rs(s.seller_net_minor)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {open && period ? (
            <div ref={stmtRef} className="stmt-here" style={{ marginTop: 18, scrollMarginTop: 80 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>Statement — {open.seller} · {range ? `${range[0]} to ${range[1]}` : period.label}</h3>
                <button type="button" className="btn sm" onClick={() => setOpen(null)}>Close statement</button>
              </div>
              <SellerOrdersStatement key={open.seller_id} sellerId={open.seller_id}
                from={range?.[0] ?? period.from} to={range?.[1] ?? period.to} onRange={(f, t) => setRange([f, t])} />
            </div>
          ) : null}
          {data.truncated ? <div className="note warn" style={{ marginTop: 14 }}>More parcels than one report reads at once — the oldest months may be short.</div> : null}
        </>
      )}
    </Page>
  );
}
