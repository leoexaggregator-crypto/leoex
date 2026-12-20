import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, day } from '../../api';
import { BarChart } from '../../components/Chart';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { downloadCsv, minorToDecimal } from '../../components/csv';
import { openPrintable } from '../../components/printable';
import { useToast } from '../../components/Toast';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

interface Bucket {
  period: string; delivered: number; returned: number;
  sales_minor: string; cod_collected_minor: string; commission_minor: string;
  cod_fees_minor: string; return_costs_minor: string; adjustments_minor: string; net_minor: string;
  paid_to_you_minor: string; cash_you_handed_minor: string;
}
interface Position { balance_minor: string; to_pay_minor: string; to_collect_minor: string; in_transit_minor: string }
interface EarningsView {
  from: string; to: string; group: 'day' | 'month'; currency: string; seller_name: string;
  totals: Bucket; series: Bucket[];
  on_the_way: { parcels: number; commission_minor: string; sales_minor: string };
  per_parcel_minor: string; return_rate_pct: number; position: Position;
  rows: { tracking_number: string; date: string; outcome: 'DELIVERED' | 'CAME_BACK'; status: string; payer: string; sales_minor: string; delivery_charge_minor: string; commission_minor: string; costs_minor: string; net_minor: string }[];
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const periodLabel = (p: string) => (p.length === 7 ? `${MON[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}` : p);
const neg = (v: string) => v.startsWith('-');
const costsOf = (b: Bucket) => (BigInt(b.cod_fees_minor) + BigInt(b.return_costs_minor)).toString();
// Exact rupees-and-cents for the CSV (no floating point).
const dec = (m: string) => String(minorToDecimal(m));

/** Colombo today, and the first of the month `back` months ago. */
const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
const monthsBack = (n: number) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n, 1); return d.toISOString().slice(0, 10); };
export const PRESETS: [string, string, () => [string, string]][] = [
  ['month', 'This month', () => [monthsBack(0), today()]],
  ['last', 'Last month', () => { const s = monthsBack(1); const e = new Date(`${s}T00:00:00Z`); e.setUTCMonth(e.getUTCMonth() + 1, 0); return [s, e.toISOString().slice(0, 10)]; }],
  ['m3', '3 months', () => [monthsBack(2), today()]],
  ['m6', '6 months', () => [monthsBack(5), today()]],
  ['m12', '12 months', () => [monthsBack(11), today()]],
];

export function RangeBar({ from, to, onChange, children }: { from: string; to: string; onChange: (f: string, t: string) => void; children?: React.ReactNode }) {
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
      {PRESETS.map(([k, label, range]) => {
        const [f, t] = range();
        return <button key={k} className={`btn sm ${f === from && t === to ? 'primary' : ''}`} onClick={() => onChange(f, t)}>{label}</button>;
      })}
      <label className="field" style={{ margin: 0 }}><span>From</span><input type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} /></label>
      <label className="field" style={{ margin: 0 }}><span>To</span><input type="date" value={to} min={from} max={today()} onChange={(e) => e.target.value && onChange(from, e.target.value)} /></label>
      <div className="row" style={{ gap: 8, marginLeft: 'auto' }}>{children}</div>
    </div>
  );
}

/**
 * One seller's earnings — commission on delivered parcels less COD fees and
 * the cost of returns, period by period. The same numbers the seller sees on
 * their own Earnings screen, so a support call reads one document.
 */
export function SellerEarningsTab({ sellerId }: { sellerId: number }) {
  const [[from, to], setRange] = useState<[string, string]>(() => PRESETS[3][2]());
  const toast = useToast();
  const qs = `?from=${from}&to=${to}`;
  const res = useResource<EarningsView>(`/v1/admin/sellers/${sellerId}/earnings${qs}`, [sellerId, from, to]);
  const d = res.data;
  const print = async () => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(`/v1/admin/sellers/${sellerId}/earnings/print${qs}`, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the report tab.');
    } catch (e) { tab?.close(); toast.err('Could not print', (e as Error).message); }
  };
  const csv = () => d && downloadCsv(d.rows.map((r) => ({
    tracking_number: r.tracking_number, date: r.date, outcome: r.outcome, status: r.status, payer: r.payer,
    sales: dec(r.sales_minor), delivery_charge: dec(r.delivery_charge_minor), commission: dec(r.commission_minor),
    costs: dec(r.costs_minor), net: dec(r.net_minor),
  })), `earnings-${d.seller_name}-${from}_${to}`);

  return (
    <div className="stack">
      <div className="card">
        <RangeBar from={from} to={to} onChange={(f, t) => setRange([f, t])}>
          <button className="btn sm" onClick={csv} disabled={!d?.rows.length}>Export CSV</button>
          <button className="btn sm primary" onClick={print} disabled={!d}>Print / PDF</button>
        </RangeBar>
        <p className="hint" style={{ marginTop: 10 }}>
          Commission counts on the day a parcel is delivered. Costs are COD fees and, on parcels that came back, the return
          fee plus the outbound charge nobody paid. Payouts and cash handed in are money changing hands, not profit — they sit
          beside the total, not in it.
        </p>
      </div>
      {res.error ? <ErrorNote error={res.error} /> : !d ? <Spinner /> : <EarningsBody d={d} />}
    </div>
  );
}

function EarningsBody({ d }: { d: EarningsView }) {
  const t = d.totals;
  const active = d.series.filter((b) => b.delivered || b.returned || b.adjustments_minor !== '0' || b.paid_to_you_minor !== '0' || b.cash_you_handed_minor !== '0');
  return (
    <>
      <div className="grid g4">
        <Stat label="Net earnings" hue="pine" value={money(t.net_minor)} tone={neg(t.net_minor) ? 'alert' : 'good'} sub={`commission ${money(t.commission_minor)} − costs ${money(costsOf(t))}`} />
        <Stat label="Sales delivered" hue="blue" value={money(t.sales_minor)} sub={`${t.delivered} delivered · avg commission ${money(d.per_parcel_minor)}`} />
        <Stat label="Came back" hue="amber" value={String(t.returned)} tone={d.return_rate_pct > 10 ? 'warn' : undefined} sub={`${d.return_rate_pct}% return rate · cost ${money(t.return_costs_minor)}`} />
        <Stat label="On the way" value={money(d.on_the_way.commission_minor)} sub={`${d.on_the_way.parcels} parcels — commission not earned yet`} />
      </div>
      <div className="grid g3">
        <Stat label="Paid to the seller" value={money(t.paid_to_you_minor)} sub="in this period" />
        <Stat label="Cash they handed in" value={money(t.cash_you_handed_minor)} sub="in this period" />
        {BigInt(d.position.to_pay_minor)
          ? <Stat label="Right now: we owe them" value={money(d.position.to_pay_minor)} tone="good" />
          : <Stat label="Right now: to collect from them" value={money(d.position.to_collect_minor)} tone={BigInt(d.position.to_collect_minor) ? 'warn' : undefined} sub={BigInt(d.position.in_transit_minor) ? `+ ${money(d.position.in_transit_minor)} riding on parcels in transit` : 'cash of ours in their till'} />}
      </div>
      <div className="card">
        <div className="hint" style={{ marginBottom: 8 }}>Net earnings by {d.group}</div>
        <BarChart
          data={d.series.map((b) => ({ period: b.period, value: Math.max(0, Number(BigInt(b.net_minor)) / 100) }))}
          format={(v) => money(String(Math.round(v * 100)))}
          emptyLabel="Nothing earned in this period."
        />
      </div>
      <div className="card tablewrap keep-table">
        <table>
          <thead><tr><th>{d.group === 'month' ? 'Month' : 'Day'}</th><th className="num">Delivered</th><th className="num">Came back</th><th className="num">Sales</th><th className="num">Commission</th><th className="num">Costs</th><th className="num">Adjustments</th><th className="num">Net</th><th className="num">Paid out</th><th className="num">Cash in</th></tr></thead>
          <tbody>
            {active.length === 0 ? <tr><td colSpan={10} className="hint">Nothing earned in this period.</td></tr> : [...active].reverse().map((b) => (
              <tr key={b.period}>
                <td className="mono">{periodLabel(b.period)}</td>
                <td className="num">{b.delivered}</td>
                <td className="num">{b.returned || '—'}</td>
                <td className="num">{money(b.sales_minor)}</td>
                <td className="num">{money(b.commission_minor)}</td>
                <td className="num">{costsOf(b) === '0' ? '—' : money(costsOf(b))}</td>
                <td className="num">{b.adjustments_minor === '0' ? '—' : money(b.adjustments_minor)}</td>
                <td className="num" style={{ fontWeight: 600, color: neg(b.net_minor) ? 'var(--bad, #b91c1c)' : undefined }}>{money(b.net_minor)}</td>
                <td className="num">{b.paid_to_you_minor === '0' ? '—' : money(b.paid_to_you_minor)}</td>
                <td className="num">{b.cash_you_handed_minor === '0' ? '—' : money(b.cash_you_handed_minor)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th>Total</th><th className="num">{t.delivered}</th><th className="num">{t.returned}</th><th className="num">{money(t.sales_minor)}</th><th className="num">{money(t.commission_minor)}</th><th className="num">{money(costsOf(t))}</th><th className="num">{money(t.adjustments_minor)}</th><th className="num">{money(t.net_minor)}</th><th className="num">{money(t.paid_to_you_minor)}</th><th className="num">{money(t.cash_you_handed_minor)}</th></tr></tfoot>
        </table>
      </div>
      {d.rows.length ? (
        <div className="card tablewrap keep-table">
          <table>
            <thead><tr><th>Parcel</th><th>Date</th><th>Outcome</th><th>Payer</th><th className="num">Sales</th><th className="num">Delivery charge</th><th className="num">Commission</th><th className="num">Costs</th><th className="num">Net</th></tr></thead>
            <tbody>
              {d.rows.slice(0, 50).map((r) => (
                <tr key={r.tracking_number + r.date}>
                  <td className="mono"><Link to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                  <td className="mono">{day(r.date + 'T00:00:00Z')}</td>
                  <td><Badge tone={r.outcome === 'DELIVERED' ? 'go' : 'warn'}>{r.outcome === 'DELIVERED' ? 'delivered' : 'came back'}</Badge></td>
                  <td>{r.payer === 'SENDER' ? 'counter' : 'at the door'}</td>
                  <td className="num">{money(r.sales_minor)}</td>
                  <td className="num">{money(r.delivery_charge_minor)}</td>
                  <td className="num">{money(r.commission_minor)}</td>
                  <td className="num">{r.costs_minor === '0' ? '—' : money(r.costs_minor)}</td>
                  <td className="num" style={{ fontWeight: 600, color: neg(r.net_minor) ? 'var(--bad, #b91c1c)' : undefined }}>{money(r.net_minor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.rows.length > 50 ? <p className="hint" style={{ padding: 10 }}>Showing 50 of {d.rows.length} — Export CSV has every parcel.</p> : null}
        </div>
      ) : null}
    </>
  );
}

interface AllRow extends Bucket {
  seller_id: number; seller: string; status: string;
  on_the_way: { parcels: number; commission_minor: string }; return_rate_pct: number; position: Position;
}
interface AllView {
  from: string; to: string;
  summary: { sellers: number; delivered: number; returned: number; sales_minor: string; commission_minor: string; net_minor: string; paid_to_sellers_minor: string; cash_handed_in_minor: string; to_collect_minor: string; to_pay_minor: string };
  data: AllRow[];
}

/**
 * Every seller's earnings for one window, next to where each account stands
 * right now — who is growing, whose returns are eating their commission, and
 * whose till is holding our cash.
 */
export function SellerEarnings() {
  const [[from, to], setRange] = useState<[string, string]>(() => PRESETS[0][2]());
  const res = useResource<AllView>(`/v1/admin/finance/seller-earnings?from=${from}&to=${to}`, [from, to]);
  const d = res.data;
  const csv = () => d && downloadCsv(d.data.map((r) => ({
    seller_id: r.seller_id, seller: r.seller, status: r.status, delivered: r.delivered, came_back: r.returned,
    return_rate_pct: r.return_rate_pct, sales: dec(r.sales_minor), commission: dec(r.commission_minor),
    costs: dec(costsOf(r)), adjustments: dec(r.adjustments_minor), net: dec(r.net_minor),
    paid_out: dec(r.paid_to_you_minor), cash_in: dec(r.cash_you_handed_minor),
    we_owe_now: dec(r.position.to_pay_minor), to_collect_now: dec(r.position.to_collect_minor),
  })), `seller-earnings-${from}_${to}`);

  return (
    <Page title="Merchant earnings" description="What each merchant earned with LEOEX in a period, and what we owe them or have to collect today." guide={<PageGuide id="earnings" />}>
      <div className="card" style={{ marginBottom: 14 }}>
        <RangeBar from={from} to={to} onChange={(f, t) => setRange([f, t])}>
          <button className="btn sm" onClick={csv} disabled={!d?.data.length}>Export CSV</button>
        </RangeBar>
      </div>
      {res.error ? <ErrorNote error={res.error} /> : !d ? <Spinner /> : (
        <div className="stack">
          <div className="grid g4">
            <Stat label="Merchants' net earnings" hue="pine" value={money(d.summary.net_minor)} sub={`commission ${money(d.summary.commission_minor)}`} />
            <Stat label="Sales delivered" hue="blue" value={money(d.summary.sales_minor)} sub={`${d.summary.delivered} delivered · ${d.summary.returned} came back`} />
            <Stat label="Outstanding from merchants" hue="amber" value={money(d.summary.to_collect_minor)} tone={BigInt(d.summary.to_collect_minor) ? 'warn' : undefined} sub="cash of ours in their tills, today" />
            <Stat label="We owe merchants" value={money(d.summary.to_pay_minor)} sub={`paid out this period ${money(d.summary.paid_to_sellers_minor)}`} />
          </div>
          <div className="card tablewrap">
            <table>
              <thead><tr><th>Seller</th><th className="num">Delivered</th><th className="num">Came back</th><th className="num">Sales</th><th className="num">Commission</th><th className="num">Costs</th><th className="num">Net earned</th><th className="num">To collect now</th><th className="num">We owe now</th><th></th></tr></thead>
              <tbody>
                {d.data.length === 0 ? <tr><td colSpan={10} className="empty">No seller activity in this period.</td></tr> : d.data.map((r) => (
                  <tr key={r.seller_id}>
                    <td><Link to={`/admin/sellers/${r.seller_id}`}><strong>{r.seller}</strong></Link>{r.status !== 'APPROVED' ? <div className="hint">{human(r.status)}</div> : null}</td>
                    <td className="num">{r.delivered}</td>
                    <td className="num">{r.returned ? <>{r.returned}<div className="hint">{r.return_rate_pct}%</div></> : '—'}</td>
                    <td className="num">{money(r.sales_minor)}</td>
                    <td className="num">{money(r.commission_minor)}</td>
                    <td className="num">{costsOf(r) === '0' ? '—' : money(costsOf(r))}</td>
                    <td className="num" style={{ fontWeight: 600, color: neg(r.net_minor) ? 'var(--bad, #b91c1c)' : undefined }}>{money(r.net_minor)}</td>
                    <td className="num" style={{ color: BigInt(r.position.to_collect_minor) ? 'var(--warn, #b45309)' : undefined }}>{r.position.to_collect_minor === '0' ? '—' : money(r.position.to_collect_minor)}</td>
                    <td className="num">{r.position.to_pay_minor === '0' ? '—' : money(r.position.to_pay_minor)}</td>
                    <td><Link className="btn sm" to={`/admin/sellers/${r.seller_id}?tab=earnings`}>Report</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint">Commission counts on the delivery day. “To collect now” is the delivery-charge cash sender-paid parcels left in a shop's till, net of anything we owe them; the rest of a negative balance rides on parcels still in transit. Record cash under Seller money.</p>
        </div>
      )}
    </Page>
  );
}
