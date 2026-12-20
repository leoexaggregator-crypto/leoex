import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money } from '../../api';
import { useResource, Tabs } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { downloadText } from '../../components/csv';
import { openPrintable } from '../../components/printable';
import { useToast } from '../../components/Toast';
import { PRESETS, RangeBar } from './SellerEarnings';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

// ═══ Types — mirror apps/api/src/modules/settlement/order-book.ts ═══════

type Stage = 'DELIVERED' | 'CAME_BACK' | 'ON_THE_WAY' | 'CANCELLED';
interface Totals {
  parcels: number; delivered: number; came_back: number; on_the_way: number; cancelled: number;
  goods_minor: string; cod_collected_minor: string; charge_minor: string; carrier_cost_minor: string;
  seller_share_minor: string; cod_fee_minor: string; return_fee_minor: string;
  platform_profit_minor: string; seller_net_minor: string; unsettled_minor: string;
}
interface Row {
  shipment_id: string; tracking_number: string; reference: string | null; booked_on: string; finished_on: string | null;
  stage: Stage; status: string; seller_id: number; seller: string; courier: string | null;
  recipient: string | null; city: string | null; payer: 'SENDER' | 'RECIPIENT';
  goods_minor: string; cod_collected_minor: string; cod_status: string | null;
  charge_minor: string; carrier_cost_minor: string; seller_share_minor: string; cod_fee_minor: string; return_fee_minor: string;
  platform_profit_minor: string; seller_net_minor: string;
  settlement: { id: string; status: string; paid_on: string | null } | null;
}
interface Book {
  from: string; to: string; currency: string;
  earned: Totals; expected: Totals;
  by_seller: (Totals & { seller_id: number; seller: string })[];
  by_courier: (Totals & { courier: string })[];
  rows: Row[]; rows_total?: number; truncated: boolean;
}
interface Owed { totals: Record<string, string> }

const STAGE: Record<Stage, [string, string]> = {
  DELIVERED: ['Delivered', 'go'], CAME_BACK: ['Came back', 'warn'], ON_THE_WAY: ['On the way', 'info'], CANCELLED: ['Cancelled', ''],
};
const neg = (v: string) => v.startsWith('-');
const PAGE = 50;
const NOWRAP = { whiteSpace: 'nowrap' } as const;
const add = (...v: string[]) => v.reduce((a, x) => a + BigInt(x), 0n).toString();
const pct = (part: string, whole: string) => (BigInt(whole) > 0n ? `${((Number(BigInt(part)) / Number(BigInt(whole))) * 100).toFixed(1)}%` : '—');

function payoutBadge(r: Row) {
  if (r.settlement) return r.settlement.status === 'PAID'
    ? <Badge tone="go">paid #{r.settlement.id}</Badge>
    : <Badge tone="info">#{r.settlement.id} {human(r.settlement.status)}</Badge>;
  return r.stage === 'DELIVERED' || r.stage === 'CAME_BACK' ? <Badge tone="warn">not settled</Badge> : <span className="hint">—</span>;
}
const Amount = ({ v, strong }: { v: string; strong?: boolean }) => (
  <span style={{ color: neg(v) ? 'var(--bad, #b42318)' : undefined, fontWeight: strong ? 600 : undefined }}>{money(v)}</span>
);

/** Fetches a server-built CSV (it needs the auth header, so no plain link). */
async function saveCsv(path: string, name: string, toast: ReturnType<typeof useToast>) {
  try { downloadText(await api<string>(path, { raw: true }), name); }
  catch (e) { toast.err('Could not export', (e as Error).message); }
}

function useRange(defaultPreset = 0): [string, string, (f: string, t: string) => void] {
  const [params, setParams] = useSearchParams();
  const [df, dt] = PRESETS[defaultPreset][2]();
  const from = params.get('from') ?? df; const to = params.get('to') ?? dt;
  const set = (f: string, t: string) => { const n = new URLSearchParams(params); n.set('from', f); n.set('to', t); setParams(n, { replace: true }); };
  return [from, to, set];
}

// ═══ Finance overview — the whole book in one place ═════════════════════

/**
 * Every parcel booked in the window with where its money went: what was
 * charged, what the carrier cost, the seller's share and what LEOEX kept.
 * Totals by shop and by carrier sit on their own tabs; money owed right now
 * comes from the ledger.
 */
export function FinanceOverview() {
  const toast = useToast();
  const [from, to, setRange] = useRange(0);
  const [params, setParams] = useSearchParams();
  const tab = params.get('view') ?? 'orders';
  const setTab = (v: string) => { const n = new URLSearchParams(params); n.set('view', v); setParams(n, { replace: true }); };
  const [stage, setStage] = useState<'' | Stage>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [from, to, stage, q]);

  const qs = `?from=${from}&to=${to}`;
  const { data, error } = useResource<Book>(`/v1/admin/finance/order-book${qs}`, [from, to]);
  const owed = useResource<Owed>('/v1/admin/finance/revenue?range=7d');

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => (!stage || r.stage === stage) && (!needle
      || [r.tracking_number, r.reference, r.seller, r.recipient, r.city, r.courier].some((v) => v?.toLowerCase().includes(needle))));
  }, [data, stage, q]);

  const e = data?.earned; const x = data?.expected;
  return (
    <Page title="Finance overview"
      description="Every order's money in one place: delivery charge, courier cost, merchant commission and LEOEX profit."
      guide={<PageGuide id="overview" />}>
      <div className="card">
        <RangeBar from={from} to={to} onChange={setRange}>
          <button className="btn sm" disabled={!data} onClick={() => saveCsv(`/v1/admin/finance/order-book/csv${qs}`, `leoex-orders-${from}_${to}.csv`, toast)}>Export CSV</button>
        </RangeBar>
      </div>

      {error ? <ErrorNote error={error} /> : !data || !e || !x ? <Spinner /> : (
        <>
          <div className="grid g4" style={{ marginTop: 14 }}>
            <Stat label="LEOEX profit" hue="pine" value={money(e.platform_profit_minor)} tone={neg(e.platform_profit_minor) ? 'alert' : 'good'}
              sub={`${pct(e.platform_profit_minor, add(e.charge_minor, e.cod_fee_minor, e.return_fee_minor))} of what was billed`} />
            <Stat label="Delivery charges" hue="blue" value={money(e.charge_minor)}
              sub={`+ ${money(add(e.cod_fee_minor, e.return_fee_minor))} COD & return fees`} />
            <Stat label="Courier cost" hue="amber" value={money(e.carrier_cost_minor)} sub="paid to delivery companies" />
            <Stat label="Merchant commission" hue="violet" value={money(e.seller_share_minor)} sub="earned by merchants" />
          </div>
          <div className="grid g4" style={{ marginTop: 10 }}>
            <Stat label="Finished parcels" value={String(e.delivered + e.came_back)}
              sub={`${e.delivered} delivered · ${e.came_back} came back${e.cancelled ? ` · ${e.cancelled} cancelled` : ''}`} />
            <Stat label="COD collected" value={money(e.cod_collected_minor)} sub="on delivered parcels" />
            <Stat label="Net payable, not paid out" value={money(e.unsettled_minor)} tone={BigInt(e.unsettled_minor) > 0n ? 'warn' : undefined}
              sub="finished orders waiting for a payout" />
            <Stat label="On the way" value={money(x.platform_profit_minor)}
              sub={`${x.on_the_way} parcels — profit if delivered, not counted yet`} />
          </div>

          {owed.data ? (
            <div className="grid g4" style={{ marginTop: 10 }}>
              <Stat label="Right now: we owe merchants" value={money(owed.data.totals.seller_payable_minor)} sub={<Link to="/admin/seller-money">Merchant balances →</Link>} />
              <Stat label="Right now: merchants owe us" value={money(owed.data.totals.seller_receivable_minor ?? '0')} tone={BigInt(owed.data.totals.seller_receivable_minor ?? '0') > 0n ? 'warn' : undefined} sub={<Link to="/admin/seller-payments">Top-ups →</Link>} />
              <Stat label="Right now: we owe couriers" value={money(owed.data.totals.carrier_payable_minor)} sub={<Link to="/admin/carrier-settlements">Courier payable →</Link>} />
              <Stat label="Right now: COD with couriers" value={money(owed.data.totals.outstanding_cod_minor)} tone={owed.data.totals.outstanding_cod_minor !== '0' ? 'warn' : undefined} sub={<Link to="/admin/cod">COD →</Link>} />
            </div>
          ) : null}

          <div style={{ marginTop: 18 }}>
            <Tabs active={tab} onChange={setTab} tabs={[
              { key: 'orders', label: 'By order', badge: data.rows_total ?? data.rows.length },
              { key: 'sellers', label: 'By merchant', badge: data.by_seller.length },
              { key: 'carriers', label: 'By courier', badge: data.by_courier.length },
            ]} />
          </div>

          {tab === 'orders' ? (
            <>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '10px 0' }}>
                <input className="input" placeholder="Tracking, merchant, recipient, city…" value={q} onChange={(ev) => setQ(ev.target.value)} style={{ minWidth: 240, flex: 1 }} />
                <select className="input" value={stage} onChange={(ev) => setStage(ev.target.value as Stage | '')} style={{ width: 'auto' }}>
                  <option value="">All results</option>
                  {(Object.keys(STAGE) as Stage[]).map((s) => <option key={s} value={s}>{STAGE[s][0]}</option>)}
                </select>
              </div>
              {data.rows_total && data.rows_total > data.rows.length
                ? <p className="hint">Showing the latest {data.rows.length} of {data.rows_total} orders — Export CSV has all of them.</p> : null}
              <div className="tablewrap">
                <table>
                  <thead><tr>
                    <th>Booked</th><th>Tracking</th><th>Merchant</th><th>Result</th>
                    <th className="num">Charged</th><th className="num">Courier cost</th><th className="num">Commission</th>
                    <th className="num">LEOEX profit</th><th className="num">Net payable</th><th>Payout</th>
                  </tr></thead>
                  <tbody>
                    {rows.length === 0 ? <tr><td colSpan={10} className="empty">No orders match.</td></tr> : rows.slice(page * PAGE, page * PAGE + PAGE).map((r) => (
                      <tr key={r.shipment_id} style={r.stage === 'ON_THE_WAY' || r.stage === 'CANCELLED' ? { opacity: 0.62 } : undefined}>
                        <td className="mono" style={{ fontSize: 12, ...NOWRAP }}>{r.booked_on}</td>
                        <td style={NOWRAP}><Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                          {r.recipient || r.city ? <div className="hint">{[r.recipient, r.city].filter(Boolean).join(' · ')}</div> : null}</td>
                        <td><Link to={`/admin/seller-statements?seller=${r.seller_id}&from=${from}&to=${to}`}>{r.seller}</Link>
                          {r.courier ? <div className="hint">{r.courier}</div> : null}</td>
                        <td style={NOWRAP}><Badge tone={STAGE[r.stage][1]}>{STAGE[r.stage][0]}</Badge>{r.finished_on ? <div className="hint">{r.finished_on}</div> : null}</td>
                        <td className="num">{money(add(r.charge_minor, r.cod_fee_minor, r.return_fee_minor))}</td>
                        <td className="num">{money(r.carrier_cost_minor)}</td>
                        <td className="num">{money(r.seller_share_minor)}</td>
                        <td className="num"><Amount v={r.platform_profit_minor} strong /></td>
                        <td className="num"><Amount v={r.seller_net_minor} /></td>
                        <td>{payoutBadge(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="desk-only">
                    <tr>
                      <th colSpan={4}>Finished ({e.delivered + e.came_back})</th>
                      <th className="num">{money(add(e.charge_minor, e.cod_fee_minor, e.return_fee_minor))}</th>
                      <th className="num">{money(e.carrier_cost_minor)}</th>
                      <th className="num">{money(e.seller_share_minor)}</th>
                      <th className="num">{money(e.platform_profit_minor)}</th>
                      <th className="num">{money(e.seller_net_minor)}</th>
                      <th />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {rows.length > PAGE ? (
                <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
                  <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>← Newer</button>
                  <span className="hint">{page * PAGE + 1}–{Math.min(rows.length, page * PAGE + PAGE)} of {rows.length}</span>
                  <button className="btn sm" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>Older →</button>
                </div>
              ) : null}
              <p className="hint" style={{ marginTop: 8 }}>
                Charged = delivery charge + COD handling fee + return charge. For a parcel that came back, the delivery charge is
                only the part the return policy bills. LEOEX profit = charged − courier cost − merchant commission.
                Net payable = what the order adds to (or, if negative, takes from) the merchant's account.
              </p>
            </>
          ) : null}

          {tab === 'sellers' ? (
            <div className="tablewrap" style={{ marginTop: 10 }}>
              <table>
                <thead><tr>
                  <th>Merchant</th><th className="num">Delivered</th><th className="num">Came back</th><th className="num">On the way</th>
                  <th className="num">Charged</th><th className="num">Courier cost</th><th className="num">Commission</th>
                  <th className="num">LEOEX profit</th><th className="num">Net payable</th><th className="num">Not paid out</th><th />
                </tr></thead>
                <tbody>
                  {data.by_seller.length === 0 ? <tr><td colSpan={11} className="empty">No orders in this period.</td></tr> : data.by_seller.map((s) => (
                    <tr key={s.seller_id}>
                      <td><Link to={`/admin/sellers/${s.seller_id}`}><strong>{s.seller}</strong></Link></td>
                      <td className="num">{s.delivered}</td><td className="num">{s.came_back}</td><td className="num">{s.on_the_way}</td>
                      <td className="num">{money(add(s.charge_minor, s.cod_fee_minor, s.return_fee_minor))}</td>
                      <td className="num">{money(s.carrier_cost_minor)}</td>
                      <td className="num">{money(s.seller_share_minor)}</td>
                      <td className="num"><Amount v={s.platform_profit_minor} strong /></td>
                      <td className="num"><Amount v={s.seller_net_minor} /></td>
                      <td className="num">{money(s.unsettled_minor)}</td>
                      <td><Link className="btn sm" to={`/admin/seller-statements?seller=${s.seller_id}&from=${from}&to=${to}`}>Statement</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {tab === 'carriers' ? (
            <div className="tablewrap" style={{ marginTop: 10 }}>
              <table>
                <thead><tr>
                  <th>Courier</th><th className="num">Delivered</th><th className="num">Came back</th><th className="num">On the way</th>
                  <th className="num">Charged</th><th className="num">Courier cost</th><th className="num">Commission</th><th className="num">LEOEX profit</th><th className="num">Margin</th>
                </tr></thead>
                <tbody>
                  {data.by_courier.length === 0 ? <tr><td colSpan={9} className="empty">No orders in this period.</td></tr> : data.by_courier.map((c) => (
                    <tr key={c.courier}>
                      <td><strong>{c.courier}</strong></td>
                      <td className="num">{c.delivered}</td><td className="num">{c.came_back}</td><td className="num">{c.on_the_way}</td>
                      <td className="num">{money(add(c.charge_minor, c.cod_fee_minor, c.return_fee_minor))}</td>
                      <td className="num">{money(c.carrier_cost_minor)}</td>
                      <td className="num">{money(c.seller_share_minor)}</td>
                      <td className="num"><Amount v={c.platform_profit_minor} strong /></td>
                      <td className="num">{pct(c.platform_profit_minor, add(c.charge_minor, c.cod_fee_minor, c.return_fee_minor))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="hint" style={{ marginTop: 8 }}>Payments to each courier and what is still owed: <Link to="/admin/carrier-profit">Profit by courier</Link> · <Link to="/admin/carrier-settlements">Courier payable</Link>.</p>
            </div>
          ) : null}
        </>
      )}
    </Page>
  );
}

// ═══ Per-order seller statement ═════════════════════════════════════════

/**
 * One shop's orders, one line each. The table shows the admin columns too
 * (carrier cost, LEOEX profit) behind a switch; Print and CSV are always the
 * shop's copy, which never carries them.
 */
export function SellerOrdersStatement({ sellerId, from, to, onRange }: {
  sellerId: number; from: string; to: string; onRange: (f: string, t: string) => void;
}) {
  const toast = useToast();
  const [showOurs, setShowOurs] = useState(false);
  const qs = `?from=${from}&to=${to}`;
  const { data, error } = useResource<Book & { seller_name: string }>(`/v1/admin/sellers/${sellerId}/orders-statement${qs}`, [sellerId, from, to]);
  const print = async () => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(`/v1/admin/sellers/${sellerId}/orders-statement/print${qs}`, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the statement tab.');
    } catch (err) { tab?.close(); toast.err('Could not print', (err as Error).message); }
  };
  const e = data?.earned; const x = data?.expected;
  const shown = (data?.rows ?? []).filter((r) => r.stage !== 'CANCELLED');
  const cols = showOurs ? 12 : 10;

  return (
    <div className="stack">
      <div className="card">
        <RangeBar from={from} to={to} onChange={onRange}>
          <label className="row" style={{ gap: 6, fontSize: 13 }}>
            <input type="checkbox" checked={showOurs} onChange={(ev) => setShowOurs(ev.target.checked)} /> Show LEOEX columns
          </label>
          <button className="btn sm" disabled={!data} onClick={() => saveCsv(`/v1/admin/sellers/${sellerId}/orders-statement/csv${qs}`, `orders-${data?.seller_name ?? sellerId}-${from}_${to}.csv`, toast)}>Export CSV</button>
          <button className="btn sm primary" disabled={!data} onClick={print}>Print / PDF</button>
        </RangeBar>
        <p className="hint" style={{ marginTop: 10 }}>
          Orders booked in this period, one line each. Print and CSV are the merchant's copy — they never show courier cost or
          LEOEX profit. For the running balance after payouts and cash handed in, use the <Link to={`/admin/sellers/${sellerId}?tab=statement`}>account statement</Link>.
        </p>
      </div>

      {error ? <ErrorNote error={error} /> : !data || !e || !x ? <Spinner /> : (
        <>
          <div className="grid g4">
            <Stat label="Net payable" hue="pine" value={money(e.seller_net_minor)} tone={neg(e.seller_net_minor) ? 'alert' : 'good'}
              sub={`${e.delivered} delivered · ${e.came_back} came back`} />
            <Stat label="COD collected" hue="blue" value={money(e.cod_collected_minor)} />
            <Stat label="Merchant commission" hue="violet" value={money(e.seller_share_minor)} />
            <Stat label="Not paid out yet" value={money(e.unsettled_minor)} tone={BigInt(e.unsettled_minor) ? 'warn' : undefined}
              sub={x.on_the_way ? `+ ${x.on_the_way} parcels on the way (${money(x.seller_net_minor)} if delivered)` : 'finished parcels without a settlement'} />
          </div>
          {showOurs ? (
            <div className="grid g3">
              <Stat label="Charged" value={money(add(e.charge_minor, e.cod_fee_minor, e.return_fee_minor))} />
              <Stat label="Courier cost" value={money(e.carrier_cost_minor)} />
              <Stat label="LEOEX profit from this merchant" value={money(e.platform_profit_minor)} tone={neg(e.platform_profit_minor) ? 'alert' : 'good'} />
            </div>
          ) : null}
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>Booked</th><th>Tracking</th><th>Recipient</th><th>Result</th>
                <th className="num">COD</th><th className="num">Delivery charge</th><th className="num">Fees</th><th className="num">Commission</th>
                {showOurs ? <><th className="num">Courier cost</th><th className="num">LEOEX profit</th></> : null}
                <th className="num">Net payable</th><th>Payout</th>
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <tr><td colSpan={cols} className="empty">No orders booked in this period.</td></tr> : shown.map((r) => (
                  <tr key={r.shipment_id} style={r.stage === 'ON_THE_WAY' ? { opacity: 0.62 } : undefined}>
                    <td className="mono" style={{ fontSize: 12, ...NOWRAP }}>{r.booked_on}</td>
                    <td style={NOWRAP}><Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                      {r.reference ? <div className="hint">{r.reference}</div> : null}</td>
                    <td>{r.recipient ?? '—'}{r.city ? <div className="hint">{r.city}</div> : null}</td>
                    <td style={NOWRAP}><Badge tone={STAGE[r.stage][1]}>{STAGE[r.stage][0]}</Badge>{r.finished_on ? <div className="hint">{r.finished_on}</div> : null}</td>
                    <td className="num">{r.cod_collected_minor !== '0' ? money(r.cod_collected_minor) : <span className="hint">—</span>}</td>
                    <td className="num">{money(r.charge_minor)}{r.payer === 'SENDER' ? <div className="hint">paid at counter</div> : null}</td>
                    <td className="num">{money(add(r.cod_fee_minor, r.return_fee_minor))}</td>
                    <td className="num">{money(r.seller_share_minor)}</td>
                    {showOurs ? <><td className="num">{money(r.carrier_cost_minor)}</td><td className="num"><Amount v={r.platform_profit_minor} /></td></> : null}
                    <td className="num"><Amount v={r.seller_net_minor} strong /></td>
                    <td>{payoutBadge(r)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="desk-only">
                <tr>
                  <th colSpan={4}>Finished — {e.delivered} delivered, {e.came_back} came back</th>
                  <th className="num">{money(e.cod_collected_minor)}</th>
                  <th className="num">{money(e.charge_minor)}</th>
                  <th className="num">{money(add(e.cod_fee_minor, e.return_fee_minor))}</th>
                  <th className="num">{money(e.seller_share_minor)}</th>
                  {showOurs ? <><th className="num">{money(e.carrier_cost_minor)}</th><th className="num">{money(e.platform_profit_minor)}</th></> : null}
                  <th className="num">{money(e.seller_net_minor)}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="hint">
            Net payable = COD collected − delivery charge − fees + commission. A negative line is money the merchant owes LEOEX —
            usually a delivery charge the sender paid them at the counter.
          </p>
        </>
      )}
    </div>
  );
}

/** Seller-by-seller statements: pick a shop, get its orders for the period. */
export function SellerStatements() {
  const [params, setParams] = useSearchParams();
  const [from, to, setRange] = useRange(0);
  const [sellers, setSellers] = useState<{ id: number; business_name: string; status: string }[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const seller = Number(params.get('seller') ?? '') || null;
  const setSeller = (id: string) => { const n = new URLSearchParams(params); if (id) n.set('seller', id); else n.delete('seller'); setParams(n, { replace: true }); };

  useEffect(() => {
    api<{ data: { id: number; business_name: string; status: string }[] }>('/v1/admin/sellers?per_page=200')
      .then((r) => setSellers([...r.data].sort((a, b) => a.business_name.localeCompare(b.business_name))))
      .catch(setError);
  }, []);

  return (
    <Page title="Merchant statements"
      description="Choose a merchant to see every order they booked in the period, then print it or export it for them."
      guide={<PageGuide id="statements" />}>
      {error ? <ErrorNote error={error} /> : null}
      <div className="card" style={{ marginBottom: 14 }}>
        <label className="field" style={{ margin: 0, maxWidth: 420 }}>
          <span>Merchant</span>
          <select className="input" value={seller ?? ''} onChange={(ev) => setSeller(ev.target.value)}>
            <option value="">{sellers ? 'Choose a merchant…' : 'Loading…'}</option>
            {(sellers ?? []).map((s) => <option key={s.id} value={s.id}>{s.business_name}{s.status !== 'APPROVED' ? ` (${s.status.toLowerCase()})` : ''}</option>)}
          </select>
        </label>
        {seller ? <p className="hint" style={{ marginTop: 8 }}><Link to={`/admin/sellers/${seller}`}>Open merchant page →</Link></p> : null}
      </div>
      {seller ? <SellerOrdersStatement sellerId={seller} from={from} to={to} onRange={setRange} /> : null}
    </Page>
  );
}

/** The same statement as a tab on the seller page, with its own date range. */
export function SellerOrdersTab({ sellerId }: { sellerId: number }) {
  const [[from, to], set] = useState<[string, string]>(() => PRESETS[0][2]());
  return <SellerOrdersStatement sellerId={sellerId} from={from} to={to} onRange={(f, t) => set([f, t])} />;
}
