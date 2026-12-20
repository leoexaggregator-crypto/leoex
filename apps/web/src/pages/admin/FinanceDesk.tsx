import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { downloadText } from '../../components/csv';
import { openPrintable } from '../../components/printable';
import { PageGuide } from '../../components/FinanceHelp';

/**
 * The finance manager's start page.
 *
 * Finance has a dozen screens. This one says which of them need a person
 * today — slips to check, the Monday bill, payouts to release, COD the
 * couriers still hold — and puts every report that can be downloaded in one
 * place, so nobody has to remember which menu a figure lives under.
 */

interface Desk {
  as_at: string;
  week: {
    deadline_text: string; deadline_passed: boolean; next_deadline_text: string; enforce: boolean; bill_minor: string; merchants_billed: number; next_bill_minor: string; suspended: number;
    suspended_sellers: { id: number; name: string; reason: string | null; since: string; bill_minor: string }[];
    grace_sellers: { id: number; name: string; until: string; until_text: string; bill_minor: string }[];
  };
  receivable: { merchants: number; due_minor: string };
  slips: { count: number; amount_minor: string };
  payouts: { to_approve: number; to_approve_minor: string; to_pay: number; to_pay_minor: string };
  notes_to_approve: number;
  cod: { with_couriers: number; with_couriers_minor: string; on_the_way: number; on_the_way_minor: string };
}

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function Task({ to, title, value, sub, tone, done }: { to: string; title: string; value: ReactNode; sub: ReactNode; tone?: 'bad' | 'warn' | 'go'; done?: boolean }) {
  return (
    <Link to={to} className="card" style={{ display: 'block', padding: '14px 16px', textDecoration: 'none', color: 'inherit' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div className="hint">{title}</div>
        {done ? <Badge tone="go">nothing waiting</Badge> : tone ? <Badge tone={tone}>{tone === 'bad' ? 'act now' : tone === 'warn' ? 'to do' : 'ok'}</Badge> : null}
      </div>
      <strong style={{ fontSize: 20, display: 'block', margin: '4px 0 2px' }}>{value}</strong>
      <div className="hint">{sub}</div>
    </Link>
  );
}

export function FinanceDesk() {
  const { can } = useAuth();
  const toast = useToast();
  const [d, setD] = useState<Desk | null>(null);
  const [error, setError] = useState<unknown>(null);
  const today = new Date();
  const [from, setFrom] = useState(iso(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(iso(today));
  const [busy, setBusy] = useState<number | null>(null);

  const load = () => api<Desk>('/v1/admin/finance/desk').then(setD).catch(setError);
  useEffect(() => { void load(); }, []);

  if (error) return <Page title="Finance desk"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Finance desk"><Spinner /></Page>;

  const csv = async (path: string, name: string) => {
    try { downloadText(await api<string>(path, { raw: true }), name); }
    catch (e) { toast.err('Could not download', (e as Error).message); }
  };
  const print = async (path: string) => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(path, { raw: true });
      if (!openPrintable(tab, html, { autoPrint: false })) toast.err('Allow pop-ups', 'The browser blocked the report tab.');
    } catch (e) { tab?.close(); toast.err('Could not open the report', (e as Error).message); }
  };
  // Lets a merchant shut for not paying book again for 24 hours. The Monday
  // rule suspends it again when the day is up if the bill is still open.
  const grace = async (s: Desk['week']['suspended_sellers'][number]) => {
    if (!window.confirm(`Open ${s.name} for one day?\n\nThey can book parcels for the next 24 hours. If ${money(s.bill_minor)} is still unpaid when the day ends, the account is suspended again automatically.\n\nThe merchant is told by SMS and in the app.`)) return;
    setBusy(s.id);
    try {
      const out = await api<{ until_text: string; sms_sent: boolean }>(`/v1/admin/finance/weekly-due/${s.id}/grace`, { method: 'POST' });
      toast.ok('Opened for one day', `${s.name} can book until ${out.until_text}${out.sms_sent ? ' · SMS sent' : ''}`);
      await load();
    } catch (e) { toast.err('Could not open the account', (e as Error).message); }
    finally { setBusy(null); }
  };

  const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const w = d.week;
  const billOpen = w.bill_minor !== '0';

  return (
    <Page title="Finance desk" description="What needs you today, and every finance report in one place." guide={<PageGuide id="desk" />}>
      <h3 style={{ margin: '4px 0 10px' }}>To do</h3>
      <div className="grid g3" style={{ marginBottom: 22 }}>
        <Task to="/admin/seller-payments" title="1 · Payment slips to check" done={d.slips.count === 0} tone="warn"
          value={d.slips.count ? `${d.slips.count} slip${d.slips.count === 1 ? '' : 's'} · ${money(d.slips.amount_minor)}` : 'None'}
          sub="Match each slip to the bank statement, then approve it. The merchant is credited at once." />
        <Task to="/admin/overdue" title={`2 · Monday bill — ${w.deadline_passed ? 'was due' : 'due'} ${w.deadline_text}`} done={!billOpen} tone={w.deadline_passed ? 'bad' : 'warn'}
          value={billOpen ? `${money(w.bill_minor)} · ${w.merchants_billed} merchant${w.merchants_billed === 1 ? '' : 's'}` : 'All paid'}
          sub={<>{w.suspended ? `${w.suspended} suspended for non-payment · ` : ''}Auto-suspend is {w.enforce ? 'ON' : 'OFF'} · next bill {money(w.next_bill_minor)} so far</>} />
        <Task to="/admin/payout-run" title="3 · Merchant payouts" done={d.payouts.to_approve + d.payouts.to_pay === 0} tone="warn"
          value={d.payouts.to_approve + d.payouts.to_pay ? `${d.payouts.to_approve} to approve · ${d.payouts.to_pay} to pay` : 'None waiting'}
          sub={`${money(d.payouts.to_approve_minor)} waiting for approval · ${money(d.payouts.to_pay_minor)} approved, not paid yet`} />
        <Task to="/admin/cod" title="4 · COD held by couriers" done={d.cod.with_couriers === 0} tone="warn"
          value={d.cod.with_couriers ? `${money(d.cod.with_couriers_minor)} · ${d.cod.with_couriers} parcel${d.cod.with_couriers === 1 ? '' : 's'}` : 'None'}
          sub={`Collected at the door, not sent to us yet · another ${money(d.cod.on_the_way_minor)} still on the way`} />
        <Task to="/admin/adjustments" title="5 · Credit / debit notes to approve" done={d.notes_to_approve === 0} tone="warn"
          value={d.notes_to_approve ? `${d.notes_to_approve} waiting` : 'None'}
          sub="A note changes a merchant's balance only after a second person approves it." />
        <Task to="/admin/balance" title="6 · Reconciliation"
          value="Check the books" sub="Run it after a busy day: green means parcels, COD, payouts and the ledger all agree." />
      </div>

      {w.suspended_sellers.length || w.grace_sellers.length ? (
        <>
          <h3 style={{ margin: '4px 0 10px' }}>Suspended for not paying</h3>
          <div className="tablewrap" style={{ marginBottom: 22 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>Merchant</th><th>Bill unpaid</th><th>Status</th><th /></tr></thead>
              <tbody>
                {w.suspended_sellers.map((s) => (
                  <tr key={`s${s.id}`}>
                    <td data-label="Merchant"><Link to={`/admin/sellers/${s.id}`}><strong>{s.name}</strong></Link>{s.reason ? <div className="hint">{s.reason}</div> : null}</td>
                    <td data-label="Bill unpaid">{money(s.bill_minor)}</td>
                    <td data-label="Status"><Badge tone="bad">suspended</Badge></td>
                    <td data-label=""><div className="row-actions">
                      {can('seller.suspend') ? <button className="btn sm primary" disabled={busy !== null} onClick={() => grace(s)}>{busy === s.id ? 'Opening…' : 'Open for 1 day'}</button> : null}
                    </div></td>
                  </tr>
                ))}
                {w.grace_sellers.map((s) => (
                  <tr key={`g${s.id}`}>
                    <td data-label="Merchant"><Link to={`/admin/sellers/${s.id}`}><strong>{s.name}</strong></Link></td>
                    <td data-label="Bill unpaid">{money(s.bill_minor)}</td>
                    <td data-label="Status"><Badge tone="warn">open until {s.until_text}</Badge></td>
                    <td data-label="" className="hint">Suspended again then if still unpaid</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <h3 style={{ margin: '4px 0 10px' }}>Reports</h3>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <label className="field" style={{ margin: 0 }}><span>From</span><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field" style={{ margin: 0 }}><span>To</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <span className="hint">The dates apply to the reports marked "for these dates".</span>
        </div>
      </div>
      <div className="tablewrap">
        <table style={{ minWidth: 0 }}>
          <thead><tr><th>Report</th><th>What it tells you</th><th /></tr></thead>
          <tbody>
            <tr>
              <td data-label="Report"><strong>Orders and profit</strong><div className="hint">for these dates</div></td>
              <td data-label="What it tells you" className="hint">Every order: delivery charge, courier cost, merchant commission, LEOEX profit, COD and net payable.</td>
              <td data-label=""><div className="row-actions">
                <button className="btn sm" onClick={() => csv(`/v1/admin/finance/order-book/csv${qs}`, `leoex-orders-${from}_${to}.csv`)}>Download Excel (CSV)</button>
                <Link className="btn sm" to={`/admin/finance${qs}`}>Open</Link></div></td>
            </tr>
            <tr>
              <td data-label="Report"><strong>Outstanding from merchants</strong><div className="hint">as at today</div></td>
              <td data-label="What it tells you" className="hint">Who owes LEOEX, how much, and how old it is. {d.receivable.merchants} merchant{d.receivable.merchants === 1 ? '' : 's'} · {money(d.receivable.due_minor)}.</td>
              <td data-label=""><div className="row-actions">
                <button className="btn sm" onClick={() => print('/v1/admin/finance/receivables/print')}>Print / PDF</button>
                <Link className="btn sm" to="/admin/overdue">Open</Link></div></td>
            </tr>
            <tr>
              <td data-label="Report"><strong>One merchant's statement</strong></td>
              <td data-label="What it tells you" className="hint">Order-by-order statement for a single merchant, to print or send them.</td>
              <td data-label=""><div className="row-actions"><Link className="btn sm" to={`/admin/seller-statements${qs}`}>Choose merchant</Link></div></td>
            </tr>
            <tr>
              <td data-label="Report"><strong>Merchant balances</strong><div className="hint">as at today</div></td>
              <td data-label="What it tells you" className="hint">Every merchant's account: who we owe and who owes us. Has its own Export CSV.</td>
              <td data-label=""><div className="row-actions"><Link className="btn sm" to="/admin/seller-money">Open</Link></div></td>
            </tr>
            <tr>
              <td data-label="Report"><strong>Merchant earnings</strong></td>
              <td data-label="What it tells you" className="hint">What each merchant earned in commission, month by month.</td>
              <td data-label=""><div className="row-actions"><Link className="btn sm" to="/admin/seller-earnings">Open</Link></div></td>
            </tr>
            <tr>
              <td data-label="Report"><strong>Profit over time</strong></td>
              <td data-label="What it tells you" className="hint">LEOEX margin by day or month.</td>
              <td data-label=""><div className="row-actions"><Link className="btn sm" to="/admin/profit">Open</Link></div></td>
            </tr>
            {can('carrier_settlement.read') ? (
              <tr>
                <td data-label="Report"><strong>Courier payable and profit</strong></td>
                <td data-label="What it tells you" className="hint">What we owe each delivery company, what we paid them, and what each one earns us.</td>
                <td data-label=""><div className="row-actions"><Link className="btn sm" to="/admin/carrier-settlements">Payable</Link><Link className="btn sm" to="/admin/carrier-profit">Profit</Link></div></td>
              </tr>
            ) : null}
            <tr>
              <td data-label="Report"><strong>Ledger</strong></td>
              <td data-label="What it tells you" className="hint">Every money movement, permanently recorded.</td>
              <td data-label=""><div className="row-actions"><Link className="btn sm" to="/admin/transactions">Open</Link></div></td>
            </tr>
          </tbody>
        </table>
      </div>
    </Page>
  );
}
