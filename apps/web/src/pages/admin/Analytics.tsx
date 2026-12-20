import { useSearchParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { money } from '../../api';
import { downloadCsv, minorToDecimal } from '../../components/csv';
import { BarChart, DistBar, RangePicker } from '../../components/Chart';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { PeriodPicker, priorDays, usePeriod } from '../../components/PeriodPicker';
import { colomboToday, describeDays } from '../../components/ExportRange';
import { Icon } from '../../components/icons';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';

function useRange(): [string, (r: string) => void] {
  const [params, setParams] = useSearchParams();
  const range = params.get('range') ?? '30d';
  return [range, (r) => { const n = new URLSearchParams(params); n.set('range', r); setParams(n); }];
}

/** Shown wherever a percentage is computed from very few records. */
function SmallSample({ n, threshold = 20 }: { n: number; threshold?: number }) {
  if (n >= threshold) return null;
  return (
    <div className="note warn" style={{ marginBottom: 14 }}>
      <strong>Only {n} completed record{n === 1 ? '' : 's'} in this period.</strong>
      <div className="hint" style={{ marginTop: 3 }}>
        Percentages below move a long way on a single parcel. Treat them as indicative until volume builds.
      </div>
    </div>
  );
}

// ═══ Shipment analytics ═════════════════════════════════════════════════

interface ShipmentAnalytics {
  from: string; to: string; days: number;
  total: number; growth_pct: number | null; prior_period: number;
  series: { period: string; count: number }[];
  by_status: { status: string; label: string; count: number }[];
  split: { local: number; international: number };
}

interface MonthOutcome { month: string; total: number; delivered: number; returned: number; moving: number }

const RETURNISH = ['RETURN_REQUESTED', 'RETURNING', 'RETURNED', 'FAILED'];

const monthLabel = (key: string, month: 'short' | 'long' = 'short') =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-GB', { month, timeZone: 'UTC' });

/** First and last Colombo day of a month; the current month stops today. */
function monthDays(key: string, today = colomboToday()): { from: string; to: string } {
  const [y, m] = key.split('-').map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
  return { from: `${key}-01`, to: last < today ? last : today };
}

/** Delivered out of the parcels that finished (delivered or came back). */
const successPct = (delivered: number, returned: number) =>
  delivered + returned > 0 ? Math.round((delivered / (delivered + returned)) * 100) : null;

function MonthChart({ months, selected, onPick }: {
  months: MonthOutcome[]; selected: string | null; onPick: (month: string) => void;
}) {
  const max = Math.max(1, ...months.map((m) => m.total));
  return (
    <>
      <div className="mchart">
        {months.map((m) => {
          const pct = (m.total / max) * 100;
          return (
            <button key={m.month} type="button" className={`mcol${selected === m.month ? ' on' : ''}`}
              onClick={() => onPick(m.month)} aria-pressed={selected === m.month}
              title={`${monthLabel(m.month, 'long')} ${m.month.slice(0, 4)}: ${m.total} parcels — ${m.delivered} delivered, ${m.moving} on the way, ${m.returned} returned or failed. Click to show this month.`}>
              <span className="marea">
                <span className="mval">{m.total}</span>
                <span className={`mbar${m.total === 0 ? ' zero' : ''}`} style={{ height: `calc((100% - 24px) * ${Math.max(pct, m.total ? 2 : 0) / 100})` }}>
                  {m.delivered ? <i className="d" style={{ flexGrow: m.delivered }} /> : null}
                  {m.moving ? <i className="m" style={{ flexGrow: m.moving }} /> : null}
                  {m.returned ? <i className="r" style={{ flexGrow: m.returned }} /> : null}
                </span>
              </span>
              <span className="mlab">{monthLabel(m.month)}<small>{m.month.slice(0, 4)}</small></span>
            </button>
          );
        })}
      </div>
      <div className="mlegend">
        <span><i className="d" />Delivered</span>
        <span><i className="m" />On the way</span>
        <span><i className="r" />Returned or failed</span>
        <span className="hint">Click a month to show it below.</span>
      </div>
    </>
  );
}

function Change({ now, before }: { now: number; before: number | undefined }) {
  if (before == null) return <span className="hint">—</span>;
  if (before === 0) return now > 0 ? <span className="mchg up">new</span> : <span className="hint">—</span>;
  const pct = Math.round(((now - before) / before) * 100);
  return <span className={`mchg ${pct >= 0 ? 'up' : 'down'}`}>{pct >= 0 ? '▲' : '▼'} {Math.abs(pct)}%</span>;
}

function MonthTable({ months, selected, onPick }: {
  months: MonthOutcome[]; selected: string | null; onPick: (month: string) => void;
}) {
  const thisMonth = colomboToday().slice(0, 7);
  const sum = months.reduce((t, m) => ({
    total: t.total + m.total, delivered: t.delivered + m.delivered, returned: t.returned + m.returned, moving: t.moving + m.moving,
  }), { total: 0, delivered: 0, returned: 0, moving: 0 });
  const totalSuccess = successPct(sum.delivered, sum.returned);
  return (
    <div className="tablewrap" style={{ border: 0, marginTop: 6 }}>
      <table className="mtable">
        <thead>
          <tr>
            <th>Month</th><th className="num">Waybilled</th><th className="num">vs month before</th>
            <th className="num">Delivered</th><th className="num">On the way</th><th className="num">Returned / failed</th>
            <th className="num">Delivery success</th>
          </tr>
        </thead>
        <tbody>
          {[...months].reverse().map((m) => {
            const i = months.indexOf(m);
            const success = successPct(m.delivered, m.returned);
            return (
              <tr key={m.month} className={selected === m.month ? 'on' : undefined} onClick={() => onPick(m.month)} style={{ cursor: 'pointer' }}>
                <td data-label="Month"><span><b>{monthLabel(m.month, 'long')} {m.month.slice(0, 4)}</b>{m.month === thisMonth ? <span className="hint"> · so far</span> : null}</span></td>
                <td className="num" data-label="Waybilled"><b>{m.total}</b></td>
                <td className="num" data-label="vs month before">{m.month === thisMonth ? <span className="hint">month not over</span> : <Change now={m.total} before={months[i - 1]?.total} />}</td>
                <td className="num" data-label="Delivered">{m.delivered}</td>
                <td className="num" data-label="On the way">{m.moving}</td>
                <td className="num" data-label="Returned / failed">{m.returned}</td>
                <td className="num" data-label="Delivery success">{success != null ? `${success}%` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="desk-only">
          <tr>
            <td><b>All months</b></td><td className="num"><b>{sum.total}</b></td><td />
            <td className="num"><b>{sum.delivered}</b></td><td className="num"><b>{sum.moving}</b></td>
            <td className="num"><b>{sum.returned}</b></td><td className="num"><b>{totalSuccess != null ? `${totalSuccess}%` : '—'}</b></td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function ShipmentAnalytics() {
  const period = usePeriod();
  const { data, error } = useResource<ShipmentAnalytics>(`/v1/admin/analytics/shipments?basis=waybill&${period.query}`, [period.query]);
  const monthly = useResource<{ months: MonthOutcome[] }>('/v1/admin/analytics/shipments/monthly?basis=waybill');
  // The picker stays on an error, so a bad period can be changed from here.
  const actions = <PeriodPicker period={period} countedBy="Parcels are counted on the day their carrier waybill went on, Sri Lanka time." />;
  const prior = period.custom ? priorDays(period.from, period.to) : null;

  // The month the page is showing, when the period is exactly one month.
  const months = monthly.data?.months ?? [];
  const selected = period.custom
    ? months.find((m) => { const d = monthDays(m.month); return d.from === period.from && d.to === period.to; })?.month ?? null
    : null;
  const pickMonth = (key: string) => { const d = monthDays(key); period.setDays(d.from, d.to); };

  const count = (keys: string[]) => (data?.by_status ?? []).filter((s) => keys.includes(s.status)).reduce((n, s) => n + s.count, 0);
  const delivered = count(['DELIVERED']);
  const returned = count(RETURNISH);
  const moving = (data?.total ?? 0) - delivered - returned;
  const success = successPct(delivered, returned);

  return (
    <Page title="Shipment analytics" actions={actions}>
      {/* ── Month by month ─────────────────────────────────────────── */}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0 }}>Month by month</h3>
          <span className="hint">Parcels counted in the month their carrier waybill went on. Cancelled parcels and test shops are left out.</span>
        </div>
        {monthly.error ? <ErrorNote error={monthly.error} /> : !monthly.data ? <Spinner /> : months.length === 0 ? (
          <div className="empty">No waybilled parcels yet.</div>
        ) : (
          <>
            <MonthChart months={months} selected={selected} onPick={pickMonth} />
            <MonthTable months={months} selected={selected} onPick={pickMonth} />
          </>
        )}
      </div>

      {/* ── The period picked above ─────────────────────────────────── */}
      <h3 className="sec-h" style={{ marginTop: 26 }}>
        {selected ? `${monthLabel(selected, 'long')} ${selected.slice(0, 4)}` : data ? describeDays({ from: data.from, to: data.to }) : 'This period'}
      </h3>
      {error ? <ErrorNote error={error} /> : !data ? <Spinner /> : (
        <>
          <div className="hint" style={{ marginBottom: 12 }}>
            Parcels that got a carrier waybill <strong>{describeDays({ from: data.from, to: data.to })}</strong>
            {' '}({data.days} day{data.days === 1 ? '' : 's'}, Sri Lanka time). Pick other days with the buttons at the top.
          </div>
          <div className="grid g4">
            <Stat icon={<Icon.package />} hue="blue" label="Waybilled parcels" value={data.total}
              sub={<span><Change now={data.total} before={data.prior_period} /> vs previous period: {data.prior_period}{prior ? ` (${describeDays(prior)})` : ''}</span>} />
            <Stat icon={<Icon.checkCircle />} hue="pine" label="Delivered" value={delivered} tone="good"
              sub={success != null ? `${success}% of finished parcels` : 'none finished yet'} />
            <Stat icon={<Icon.truck />} hue="amber" label="On the way" value={moving} sub="not delivered or returned yet" />
            <Stat icon={<Icon.undo />} hue="rust" label="Returned or failed" value={returned} tone={returned > 0 ? 'alert' : undefined} />
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <h3>Parcels waybilled per day</h3>
            <BarChart data={data.series.map((s) => ({ period: s.period, value: s.count }))}
              emptyLabel="No parcels got a waybill in this period." />
          </div>

          <div className="grid g2" style={{ marginTop: 18 }}>
            <div className="card">
              <h3>Local vs international</h3>
              <DistBar segments={[
                { label: 'Local', value: data.split.local, colour: 'var(--pine)' },
                { label: 'International', value: data.split.international, colour: 'var(--blue)' },
              ]} />
            </div>
            <div className="card">
              <h3>Where these parcels are now</h3>
              <div className="tablewrap" style={{ border: 0 }}>
                <table style={{ minWidth: 0 }}>
                  <tbody>
                    {data.by_status.length === 0 ? (
                      <tr><td className="empty">No waybilled parcels in this period.</td></tr>
                    ) : data.by_status.map((s) => (
                      <tr key={s.status}>
                        <td data-label="Status">{s.label}</td>
                        <td className="num" data-label="Parcels">{s.count}</td>
                        <td style={{ width: 80 }} data-label="">
                          <Link className="btn sm" to={`/admin/shipments?status=${s.status}`}>View</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

// ═══ Delivery performance ═══════════════════════════════════════════════

interface Performance {
  total: number; delivered: number; failed: number; returned: number;
  success_rate: number | null; failure_rate: number | null; return_rate: number | null;
  avg_delivery_hours: number | null; median_delivery_hours: number | null; sample_size: number;
}

export function DeliveryPerformance() {
  const [range, setRange] = useRange();
  const { data, error } = useResource<Performance>(`/v1/admin/analytics/performance?range=${range}`, [range]);
  if (error) return <Page title="Delivery performance"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Delivery performance" actions={<RangePicker value={range} onChange={setRange} />}>
      {!data ? <Spinner /> : (
        <>
          <SmallSample n={data.delivered + data.failed} />
          <div className="grid g4">
            <Stat label="Success rate" value={data.success_rate != null ? `${data.success_rate}%` : '—'} tone="good"
              sub={`${data.delivered} of ${data.total}`} />
            <Stat label="Failure rate" value={data.failure_rate != null ? `${data.failure_rate}%` : '—'}
              tone={data.failed > 0 ? 'alert' : undefined} sub={`${data.failed} parcels`} />
            <Stat label="Return rate" value={data.return_rate != null ? `${data.return_rate}%` : '—'}
              sub={`${data.returned} parcels`} />
            <Stat label="Median transit"
              value={data.median_delivery_hours != null ? `${data.median_delivery_hours} h` : '—'}
              sub={data.sample_size > 0 ? `${data.sample_size} measured` : 'nothing delivered yet'} />
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <h3>Outcome split</h3>
            <DistBar segments={[
              { label: 'Delivered', value: data.delivered, colour: 'var(--pine)' },
              { label: 'Failed', value: data.failed, colour: 'var(--rust)' },
              { label: 'Returned', value: data.returned, colour: 'var(--amber)' },
            ]} />
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <h3>Transit time</h3>
            <div className="grid g2">
              <Stat label="Mean" value={data.avg_delivery_hours != null ? `${data.avg_delivery_hours} hours` : '—'} />
              <Stat label="Median" value={data.median_delivery_hours != null ? `${data.median_delivery_hours} hours` : '—'} />
            </div>
            <p className="hint" style={{ marginTop: 10 }}>
              Median is the honest number here. One parcel stuck in a hub for a week drags the mean
              far more than it affects what a typical customer experiences.
            </p>
          </div>
        </>
      )}
    </Page>
  );
}

// ═══ Seller analytics ═══════════════════════════════════════════════════

interface SellerAnalytics {
  sellers: {
    seller_id: number; seller: string; owner?: string; phone?: string; email?: string | null;
    joined_at: string; last_order_at: string | null;
    shipments: number; delivered: number; failed: number;
    success_rate: number | null; platform_revenue_minor: string; cod_volume_minor: string;
  }[];
}

const RANGE_LABEL: Record<string, string> = { '7d': '7 days', '30d': '30 days', '3m': '3 months', '12m': '12 months' };
type Who = 'all' | 'ordered' | 'none';

export function SellerAnalytics() {
  const [range, setRange] = useRange();
  const [who, setWho] = useState<Who>('all');
  const { data, error } = useResource<SellerAnalytics>(`/v1/admin/analytics/sellers?range=${range}`, [range]);
  if (error) return <Page title="Seller analytics"><ErrorNote error={error} /></Page>;

  const all = data?.sellers ?? [];
  const ordered = all.filter((s) => s.shipments > 0);
  const none = all.filter((s) => s.shipments === 0);
  const shown = who === 'ordered' ? ordered : who === 'none' ? none : all;
  const top = ordered.slice(0, 12);

  const exportCsv = () => downloadCsv(shown.map((s) => ({
    seller_id: s.seller_id, merchant: s.seller,
    ...(s.phone !== undefined ? { owner: s.owner, phone: s.phone, email: s.email } : {}),
    joined: s.joined_at.slice(0, 10),
    last_order: s.last_order_at?.slice(0, 10) ?? 'never',
    [`parcels_${range}`]: s.shipments, delivered: s.delivered, failed_or_returned: s.failed,
    success_rate_pct: s.success_rate,
    platform_revenue_lkr: minorToDecimal(s.platform_revenue_minor),
    cod_volume_lkr: minorToDecimal(s.cod_volume_minor),
  })), `merchants-${who === 'ordered' ? 'with-orders' : who === 'none' ? 'no-orders' : 'all'}-${range}`);

  const tab = (k: Who, label: string, n: number) => (
    <button className="btn sm" onClick={() => setWho(k)}
      style={who === k ? { background: 'var(--pine-soft)', borderColor: 'var(--pine)', color: 'var(--pine-ink)' } : undefined}>
      {label} ({n})
    </button>
  );

  return (
    <Page title="Seller analytics" actions={<RangePicker value={range} onChange={setRange} />}>
      {!data ? <Spinner /> : (
        <>
          <div className="card" style={{ marginBottom: 18 }}>
            <h3>Shipments by seller</h3>
            <BarChart data={top.map((s) => ({ period: s.seller.slice(0, 12), value: s.shipments }))}
              emptyLabel="No seller activity in this period." />
          </div>
          <div className="row" style={{ gap: 4, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            {tab('all', 'All merchants', all.length)}
            {tab('ordered', 'Sent parcels', ordered.length)}
            {tab('none', 'No parcels', none.length)}
            <span className="hint" style={{ marginLeft: 6 }}>in the last {RANGE_LABEL[range] ?? range}</span>
            <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={exportCsv} disabled={!shown.length}>
              Export CSV
            </button>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Seller</th><th>Last order</th><th>Shipments</th><th>Delivered</th><th>Failed</th>
                  <th>Success rate</th><th>Platform revenue</th><th>COD volume</th></tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr><td colSpan={8} className="empty">No approved merchants in this list.</td></tr>
                ) : shown.map((s) => (
                  <tr key={s.seller_id}>
                    <td><Link to={`/admin/sellers/${s.seller_id}`}>{s.seller}</Link></td>
                    <td>{s.last_order_at ? s.last_order_at.slice(0, 10) : <span className="hint">never</span>}</td>
                    <td className="num">{s.shipments}</td>
                    <td className="num">{s.delivered}</td>
                    <td className="num">{s.failed > 0 ? <span style={{ color: 'var(--rust)' }}>{s.failed}</span> : 0}</td>
                    <td className="num">{s.success_rate != null ? `${s.success_rate}%` : '—'}</td>
                    <td className="num">{money(s.platform_revenue_minor)}</td>
                    <td className="num">{money(s.cod_volume_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Page>
  );
}

// ═══ Carrier analytics ══════════════════════════════════════════════════

interface CarrierAnalytics {
  carriers: {
    courier_id: number; courier: string; integration_type: string;
    shipments: number; delivered: number; failed: number; success_rate: number | null;
    cost_minor: string; avg_delivery_hours: number | null; api_failures: number;
  }[];
}

export function CarrierAnalytics() {
  const [range, setRange] = useRange();
  const { data, error } = useResource<CarrierAnalytics>(`/v1/admin/analytics/carriers?range=${range}`, [range]);
  if (error) return <Page title="Carrier analytics" description={<>This is the table that drives carrier negotiation and the recommended-carrier score. A
        carrier whose success rate drops on your routes is an incident even when every server is healthy.</>}><ErrorNote error={error} /></Page>;

  return (
    <Page title="Carrier analytics" actions={<RangePicker value={range} onChange={setRange} />}>
      {!data ? <Spinner /> : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Carrier</th><th>Type</th><th>Shipments</th><th>Delivered</th><th>Failed</th>
                <th>Success rate</th><th>Avg transit</th><th>Cost</th><th>API failures</th></tr>
            </thead>
            <tbody>
              {data.carriers.length === 0 ? (
                <tr><td colSpan={9} className="empty">No carriers with activity.</td></tr>
              ) : data.carriers.map((c) => (
                <tr key={c.courier_id}>
                  <td><Link to={`/admin/carriers/${c.courier_id}`}>{c.courier}</Link></td>
                  <td><Badge tone={c.integration_type === 'API' ? 'info' : ''}>{c.integration_type}</Badge></td>
                  <td className="num">{c.shipments}</td>
                  <td className="num">{c.delivered}</td>
                  <td className="num">{c.failed > 0 ? <span style={{ color: 'var(--rust)' }}>{c.failed}</span> : 0}</td>
                  <td className="num">{c.success_rate != null ? `${c.success_rate}%` : '—'}</td>
                  <td className="num">{c.avg_delivery_hours != null ? `${c.avg_delivery_hours} h` : '—'}</td>
                  <td className="num">{money(c.cost_minor)}</td>
                  <td className="num">{c.api_failures > 0 ? <span style={{ color: 'var(--rust)' }}>{c.api_failures}</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
