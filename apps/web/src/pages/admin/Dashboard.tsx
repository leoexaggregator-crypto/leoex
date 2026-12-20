import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth';
import { money } from '../../api';
import { BarChart, CountUp, RangePicker, Sparkline } from '../../components/Chart';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { ErrorNote, Spinner, Stat } from '../../components/ui';
import { Icon } from '../../components/icons';

interface Dash {
  shipments: { today: number; total: number; by_status: { status: string; label: string; count: number }[] };
  attention: {
    sellers_pending_approval: number; manual_bookings_open: number;
    unmapped_carrier_events: number; couriers_circuit_open: number; cancellation_requests_open?: number;
  };
  money: null | {
    platform_revenue_30d_minor: string;
    cod_outstanding_by_courier: { courier_id: number; courier_name: string; outstanding_minor: string }[];
  };
}

interface Revenue {
  totals: Record<string, string>;
  series: { period: string; platform_revenue_minor: string; courier_cost_minor: string }[];
}

interface Perf { total: number; delivered: number; failed: number; returned: number }
interface ShipSeries { growth_pct: number | null; series: { period: string; count: number }[] }

/** An attention card is useless without somewhere to go. Every one links. */
function Attention({ label, count, href, action, hint, icon }: {
  label: string; count: number; href: string; action: string; hint?: string; icon: JSX.Element;
}) {
  const urgent = count > 0;
  return (
    <div className={`stat ${urgent ? 'alert' : 'h-pine'}`}>
      <div className="top"><div className="k">{label}</div><div className="tile">{icon}</div></div>
      <div className="v"><CountUp value={count} /></div>
      <div className="s">
        {urgent ? <Link className="btn sm" to={href}>{action}</Link> : <span className="ok"><Icon.check /> Clear</span>}
      </div>
      {hint && urgent ? <div className="s" style={{ marginTop: 5 }}>{hint}</div> : null}
    </div>
  );
}

export default function AdminDashboard() {
  const [params, setParams] = useSearchParams();
  const range = params.get('range') ?? '30d';
  const { can } = useAuth();
  const canMoney = can('finance.view');
  const dash = useResource<Dash>('/v1/admin/dashboard');
  const rev = useResource<Revenue>(canMoney ? `/v1/admin/finance/revenue?range=${range}` : null, [range, canMoney]);
  const perf = useResource<Perf>(`/v1/admin/analytics/performance?range=${range}`, [range]);
  const ship = useResource<ShipSeries>(`/v1/admin/analytics/shipments?range=${range}`, [range]);
  const revSpark = rev.data?.series.map((s) => Number(s.platform_revenue_minor)) ?? [];
  const shipSpark = ship.data?.series.map((s) => s.count) ?? [];

  const setRange = (r: string) => { const n = new URLSearchParams(params); n.set('range', r); setParams(n); };

  if (dash.error) return <Page title="Dashboard"><ErrorNote error={dash.error} /></Page>;
  if (!dash.data) return <Page title="Dashboard"><Spinner /></Page>;

  const d = dash.data;
  const a = d.attention;
  const attentionTotal = a.sellers_pending_approval + a.manual_bookings_open
    + a.unmapped_carrier_events + a.couriers_circuit_open + (a.cancellation_requests_open ?? 0);
  const totalCod = (d.money?.cod_outstanding_by_courier ?? [])
    .reduce((acc, c) => acc + BigInt(c.outstanding_minor), 0n);

  // Money is counted when a parcel finishes, as the ledger does. What is
  // still on the road is shown beside it, never inside it.
  const pending = {
    finished: rev.data?.totals.finished_parcels ?? '0',
    parcels: rev.data?.totals.pending_parcels ?? '0',
    revenue: rev.data?.totals.pending_revenue_minor ?? '0',
  };

  const count = (...keys: string[]) =>
    d.shipments.by_status.filter((s) => keys.includes(s.status)).reduce((n, s) => n + s.count, 0);

  return (
    <Page title="Dashboard" actions={<RangePicker value={range} onChange={setRange} />}>
      {/* ── Needs attention ─────────────────────────────────────────── */}
      <div className="spread" style={{ marginBottom: 10 }}>
        <h3 style={{ fontSize: 13, margin: 0 }}>Needs attention</h3>
        {attentionTotal === 0 ? <span className="hint">Everything is clear.</span> : null}
      </div>
      <div className="grid g4">
        <Attention icon={<Icon.users />} label="Sellers awaiting approval" count={a.sellers_pending_approval}
          href="/admin/seller-applications" action="Review"
          hint="They can sign in but cannot book until approved." />
        <Attention icon={<Icon.clock />} label="Manual bookings open" count={a.manual_bookings_open}
          href="/admin/manual" action="Work queue"
          hint="Each has a tracking number and a label already." />
        <Attention icon={<Icon.layers />} label="Unmapped carrier statuses" count={a.unmapped_carrier_events}
          href="/admin/status-mapping" action="Map them"
          hint="Tracking is unaffected — the events are stored." />
        <Attention icon={<Icon.alert />} label="Carriers bypassed" count={a.couriers_circuit_open}
          href="/admin/carrier-health" action="Check health"
          hint="Bookings are routing to the backup carrier." />
        {a.cancellation_requests_open ? (
          <Attention icon={<Icon.undo />} label="Cancellations asked for" count={a.cancellation_requests_open}
            href="/admin/cancellations" action="Decide"
            hint="A seller is waiting for a yes or a no." />
        ) : null}
      </div>

      {/* ── Hero ────────────────────────────────────────────────────── */}
      <div className="hero-panel" style={{ marginTop: 22 }}>
        <div className="eyebrow">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
        <h2>Good {new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'} — here is the network right now.</h2>
        <div className="hero-kpis">
          <div className="hero-kpi"><div className="k">Created today</div><div className="v"><CountUp value={d.shipments.today} /></div>
            <div className="s">{ship.data?.growth_pct != null ? `${ship.data.growth_pct >= 0 ? '+' : ''}${ship.data.growth_pct}% vs previous period` : 'no prior period yet'}</div></div>
          <div className="hero-kpi"><div className="k">In motion</div><div className="v"><CountUp value={count('PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY')} /></div><div className="s">picked up, not yet delivered</div></div>
          <div className="hero-kpi"><div className="k">Delivered</div><div className="v"><CountUp value={count('DELIVERED')} /></div><div className="s">all time</div></div>
          <div className="hero-kpi"><div className="k">Platform revenue</div><div className="v" style={{ fontSize: 22 }}>{rev.data ? money(rev.data.totals.platform_revenue_minor) : '—'}</div><div className="s">earned on {rev.data ? pending.finished : '—'} finished parcels booked in the period</div></div>
        </div>
      </div>

      {/* ── Pipeline ────────────────────────────────────────────────── */}
      <h3 className="sec-h">Pipeline</h3>
      <div className="grid g4x">
        <Stat icon={<Icon.package />} hue="blue" label="Created today" value={<CountUp value={d.shipments.today} />}
          spark={shipSpark.length > 1 ? <Sparkline values={shipSpark} colour="var(--blue)" /> : undefined} />
        <Stat icon={<Icon.clock />} hue="amber" label="Awaiting pickup" value={count('CREATED', 'CONFIRMED', 'PICKUP_REQUESTED')} />
        <Stat icon={<Icon.truck />} hue="violet" label="In transit" value={count('PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB')} />
        <Stat icon={<Icon.send />} hue="teal" label="Out for delivery" value={count('OUT_FOR_DELIVERY')} />
        <Stat icon={<Icon.checkCircle />} hue="pine" label="Delivered" value={count('DELIVERED')} tone="good" />
        <Stat icon={<Icon.alert />} hue="rust" label="Failed / attempted" value={count('FAILED', 'DELIVERY_ATTEMPTED')}
          tone={count('FAILED', 'DELIVERY_ATTEMPTED') > 0 ? 'alert' : undefined} />
        <Stat icon={<Icon.undo />} hue="rose" label="Returns" value={count('RETURNING', 'RETURN_REQUESTED', 'RETURNED')}
          sub={`${count('RETURNED')} back with the seller`} />
        <Stat icon={<Icon.layers />} hue="ink" label="All time" value={<CountUp value={d.shipments.total} />}
          sub={`including ${count('CANCELLED')} cancelled`} />
      </div>

      {/* ── Financial ───────────────────────────────────────────────── */}
      {canMoney ? <h3 className="sec-h" style={{ margin: 0, marginTop: 22, marginBottom: 10 }}>Financial overview</h3> : null}
      {!canMoney ? null : rev.error ? <ErrorNote error={rev.error} /> : !rev.data ? <Spinner /> : (
        <>
          <div className="grid g4x">
            <Stat icon={<Icon.wallet />} hue="blue" label="Customer charged" value={money(rev.data.totals.customer_charge_minor)}
              sub={`on ${pending.finished} finished parcels`} />
            <Stat icon={<Icon.truck />} hue="amber" label="Carrier cost" value={money(rev.data.totals.courier_cost_minor)} />
            <Stat icon={<Icon.trend />} hue="pine" label="Platform revenue" value={money(rev.data.totals.platform_revenue_minor)} tone="good"
              sub={pending.parcels !== '0' ? `+ ${money(pending.revenue)} if the ${pending.parcels} on the way are delivered` : undefined}
              spark={revSpark.length > 1 ? <Sparkline values={revSpark} /> : undefined} />
            <Stat icon={<Icon.users />} hue="violet" label="Seller margin" value={money(rev.data.totals.seller_margin_minor)}
              sub="earned by sellers" />
          </div>
          <div className="grid g4x" style={{ marginTop: 14 }}>
            <Stat icon={<Icon.users />} hue="teal" label="Owed to sellers" value={money(rev.data.totals.seller_payable_minor)}
              sub={BigInt(rev.data.totals.seller_receivable_minor ?? '0') > 0n ? `sellers owe us ${money(rev.data.totals.seller_receivable_minor)}` : undefined} />
            <Stat icon={<Icon.truck />} hue="amber" label="Owed to carriers" value={money(rev.data.totals.carrier_payable_minor)} />
            <div className="span2"><Stat icon={<Icon.coins />} hue="rust" label="COD outstanding — collected, not yet remitted" value={money(totalCod.toString())}
              tone={totalCod > 0n ? 'alert' : undefined}
              sub={<Link to="/admin/cod">See ageing by carrier →</Link>} /></div>
          </div>

          <div className="card" style={{ marginTop: 16 }}>
            <h3>Platform revenue</h3>
            <BarChart
              data={rev.data.series.map((s) => ({ period: s.period, value: Number(s.platform_revenue_minor) / 100 }))}
              format={(v) => money(String(Math.round(v * 100)))}
              emptyLabel="No revenue recorded in this period yet."
            />
          </div>
        </>
      )}

      {/* ── COD exposure ────────────────────────────────────────────── */}
      {canMoney ? (<>
      <h3 className="sec-h" style={{ margin: 0, marginTop: 22, marginBottom: 10 }}>
        COD exposure by carrier
        <span className="hint" style={{ fontWeight: 400, marginLeft: 8 }}>
          cash collected but not yet remitted — the number that decides whether a carrier failure is survivable
        </span>
      </h3>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Carrier</th><th style={{ textAlign: 'right' }}>Outstanding</th></tr></thead>
          <tbody>
            {(d.money?.cod_outstanding_by_courier ?? []).length === 0 ? (
              <tr><td colSpan={2} className="empty">No unremitted COD. Nothing at risk.</td></tr>
            ) : (
              <>
                {(d.money?.cod_outstanding_by_courier ?? []).map((c) => (
                  <tr key={c.courier_id}>
                    <td><Link to={`/admin/carriers/${c.courier_id}`}>{c.courier_name}</Link></td>
                    <td className="num">{money(c.outstanding_minor)}</td>
                  </tr>
                ))}
                <tr><td><strong>Total exposure</strong></td>
                  <td className="num"><strong>{money(totalCod.toString())}</strong></td></tr>
              </>
            )}
          </tbody>
        </table>
      </div>
      </>) : null}

      {/* ── Performance ─────────────────────────────────────────────── */}
      {perf.data ? (
        <>
          <h3 className="sec-h" style={{ margin: 0, marginTop: 22, marginBottom: 10 }}>Delivery performance</h3>
          <div className="grid g4x">
            <Stat icon={<Icon.checkCircle />} hue="pine" label="Delivered" value={<CountUp value={perf.data.delivered} />} tone="good" />
            <Stat icon={<Icon.alert />} hue="rust" label="Failed / attempted" value={perf.data.failed}
              tone={perf.data.failed > 0 ? 'alert' : undefined} />
            <Stat icon={<Icon.undo />} hue="rose" label="Returning / returned" value={perf.data.returned} />
            <Stat icon={<Icon.activity />} hue="blue" label="Booked in period" value={perf.data.total}
              sub={<Link to="/admin/performance">Full breakdown →</Link>} />
          </div>
        </>
      ) : null}
    </Page>
  );
}
