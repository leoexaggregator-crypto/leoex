import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, day, money } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { Icon } from '../../components/icons';
import { useToast } from '../../components/Toast';
import { downloadCsv, minorToDecimal } from '../../components/csv';
import { openPrintable } from '../../components/printable';
import { PageGuide } from '../../components/FinanceHelp';

/**
 * Who owes us, since when — the collections desk's worklist.
 *
 * "Merchant balances" says how much each shop owes. This page says how old
 * that debt is, oldest first, and sends the shop a notice it can open on its
 * phone: the amount, the parcels it is made of, and how to pay.
 */

interface Row {
  seller_id: number; seller: string; owner: string | null; phone: string | null; status: string;
  balance_minor: string; due_minor: string; overdue_minor: string;
  in_flight_minor: string; in_flight_parcels: number;
  current_minor: string; d8to14_minor: string; d15to30_minor: string; over30_minor: string;
  oldest_at: string | null; oldest_days: number; term_days: number;
  last_payment_at: string | null; last_payment_minor: string | null;
  pending_slips: number; pending_slips_minor: string;
  last_reminder_at: string | null; ties: boolean;
  bill_minor: string; bill_late: boolean; next_bill_minor: string; auto_suspended: boolean;
}
interface Week {
  deadline: string; deadline_text: string; deadline_passed: boolean; next_deadline_text: string;
  enforce: boolean; enforce_from: string | null; next_suspension_text: string | null;
  bill_minor: string; merchants_billed: number; next_bill_minor: string; suspended: number;
}
interface Res {
  as_at: string; term_days: number; pay_to_set: boolean; sms_ready: boolean;
  week: Week;
  summary: {
    merchants: number; merchants_overdue: number; due_minor: string; overdue_minor: string;
    current_minor: string; d8to14_minor: string; d15to30_minor: string; over30_minor: string;
    in_flight_minor: string; pending_slips_minor: string;
  };
  data: Row[];
}
interface BulkResult { sent: { seller: string }[]; skipped: { seller: string; reason: string }[] }

const amount = (minor: string) => (minor === '0' ? '—' : money(minor));

export function Receivables() {
  const { can } = useAuth();
  const toast = useToast();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [bulk, setBulk] = useState<BulkResult | null>(null);

  const load = useCallback(() => {
    api<Res>('/v1/admin/finance/receivables').then(setRes).catch(setError);
  }, []);
  useEffect(load, [load]);

  if (error && !res) return <Page title="Overdue payments"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Overdue payments"><Spinner /></Page>;

  const s = res.summary;
  const maySend = can('adjustment.approve');

  const printDoc = async (path: string, what: string) => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(path, { raw: true });
      if (!openPrintable(tab, html, { autoPrint: false })) toast.err('Allow pop-ups', `The browser blocked the ${what} tab.`);
    } catch (e) { tab?.close(); toast.err(`Could not open the ${what}`, (e as Error).message); }
  };

  const remind = async (r: Row, force = false) => {
    setBusy(r.seller_id); setError(null);
    try {
      const out = await api<{ to: string }>(`/v1/admin/finance/receivables/${r.seller_id}/remind`, { method: 'POST', body: force ? { force } : {} });
      toast.ok('Reminder sent', `${r.seller} · ${out.to}`);
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REMINDED_RECENTLY' && !force) {
        if (window.confirm(`${e.message}. Send another reminder to ${r.seller} anyway?`)) { setBusy(null); await remind(r, true); return; }
      } else toast.err('Not sent', (e as Error).message);
    } finally { setBusy(null); }
  };

  const setRule = async (on: boolean) => {
    const w = res.week;
    const ask = on
      ? `Switch ON the Monday 3:00 PM rule?\n\nFrom the next Monday deadline, every merchant who has not paid that week's bill by 3:00 PM is suspended automatically (new bookings paused) and reopened automatically when the payment is booked.\n\nMerchants get an SMS at 9:00 AM that Monday. A merchant with a slip waiting to be checked is not suspended.${res.pay_to_set ? '' : '\n\nWARNING: the bank account to pay into is not set yet — merchants cannot see where to pay.'}`
      : `Switch OFF the Monday 3:00 PM rule?\n\nNobody else will be suspended automatically. ${w.suspended ? `${w.suspended} merchant(s) already suspended stay suspended until they pay or you reopen them.` : ''}`;
    if (!window.confirm(ask)) return;
    setBusy('all');
    try {
      await api('/v1/admin/finance/weekly-due/enforce', { method: 'POST', body: { on } });
      toast.ok(on ? 'Rule switched on' : 'Rule switched off', on ? 'Unpaid merchants are suspended at Monday 3:00 PM' : 'No automatic suspensions');
      load();
    } catch (e) { toast.err('Not changed', (e as Error).message); } finally { setBusy(null); }
  };

  const runNow = async () => {
    setBusy('all');
    try {
      const out = await api<{ reminded: string[]; suspended: string[]; lifted: string[]; held: { seller: string; why: string }[] }>('/v1/admin/finance/weekly-due/run', { method: 'POST', body: {} });
      toast.ok('Checked', `${out.suspended.length} suspended · ${out.lifted.length} reopened · ${out.reminded.length} reminded · ${out.held.length} held`);
      load();
    } catch (e) { toast.err('Could not run', (e as Error).message); } finally { setBusy(null); }
  };

  const remindAll = async () => {
    if (!window.confirm(`Send a payment reminder SMS to every merchant with a balance older than ${res.term_days} days (${s.merchants_overdue} now)?\n\nMerchants reminded in the last 3 days, or with a slip waiting to be checked, are skipped.`)) return;
    setBusy('all'); setError(null); setBulk(null);
    try {
      const out = await api<BulkResult>('/v1/admin/finance/receivables/remind-all', { method: 'POST', body: {} });
      setBulk(out);
      toast.ok('Reminders sent', `${out.sent.length} sent, ${out.skipped.length} skipped`);
      load();
    } catch (e) { toast.err('Not sent', (e as Error).message); } finally { setBusy(null); }
  };

  return (
    <Page
      title="Overdue payments"
      description="Merchants who owe LEOEX, oldest debt first. Send each one a payment notice, and record the money when it arrives."
      guide={<PageGuide id="receivables" />}
      actions={<>
        <button className="btn" disabled={!res.data.length} onClick={() => printDoc('/v1/admin/finance/receivables/print', 'report')}>Print report</button>
        <button className="btn" disabled={!res.data.length}
          onClick={() => downloadCsv(res.data.map((r) => ({
            merchant: r.seller, phone: r.phone, payable_now: minorToDecimal(r.due_minor), overdue: minorToDecimal(r.overdue_minor),
            days_0_7: minorToDecimal(r.current_minor), days_8_14: minorToDecimal(r.d8to14_minor), days_15_30: minorToDecimal(r.d15to30_minor), over_30_days: minorToDecimal(r.over30_minor),
            oldest_days: r.oldest_days, last_payment: r.last_payment_at?.slice(0, 10) ?? '', last_reminder: r.last_reminder_at?.slice(0, 10) ?? '',
          })), 'overdue-payments')}>Export CSV</button>
        {maySend ? <button className="btn primary" disabled={busy !== null || s.merchants_overdue === 0 || !res.sms_ready} onClick={remindAll}>
          {busy === 'all' ? 'Sending…' : 'Remind all overdue'}</button> : null}
      </>}
    >
      {!res.pay_to_set ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>The bank account to pay into is not set.</strong> The notice tells merchants to "call the hotline for the account details".
          Add it in <Link to="/admin/settings">Settings</Link> under <span className="mono">topup.payTo</span> (bank, branch, account name and number) so they can pay straight away.
        </div>
      ) : null}
      {!res.sms_ready ? (
        <div className="note warn" style={{ marginBottom: 14 }}>SMS sending is switched off or has no gateway token, so reminders cannot be sent. You can still print each notice.</div>
      ) : null}

      <div className="card" style={{ marginBottom: 18, padding: '16px 18px' }}>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ minWidth: 240, flex: '1 1 320px' }}>
            <div className="hint">Weekly bill · every Monday before 3:00 PM (Sri Lanka time)</div>
            <strong style={{ fontSize: 20 }}>{money(res.week.bill_minor)}</strong>
            <span className="hint"> from {res.week.merchants_billed} merchant{res.week.merchants_billed === 1 ? '' : 's'} · {res.week.deadline_passed ? 'was due' : 'due'} {res.week.deadline_text}</span>
            <div className="hint" style={{ marginTop: 4 }}>
              Next bill ({res.week.next_deadline_text}): {money(res.week.next_bill_minor)} so far
              {res.week.suspended ? <> · <span style={{ color: 'var(--rust)' }}>{res.week.suspended} suspended for non-payment</span></> : null}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ marginBottom: 6 }}>
              <Badge tone={res.week.enforce ? 'go' : 'warn'}>{res.week.enforce ? 'Auto-suspend is ON' : 'Auto-suspend is OFF'}</Badge>
            </div>
            <div className="hint" style={{ marginBottom: 8 }}>
              {res.week.enforce
                ? <>Unpaid merchants are suspended at <strong>{res.week.next_suspension_text}</strong></>
                : 'Merchants see the Monday bill, but nobody is suspended automatically'}
            </div>
            {can('seller.suspend') ? (
              <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {res.week.enforce ? <button className="btn sm" disabled={busy !== null} onClick={runNow}>Check now</button> : null}
                <button className={`btn sm ${res.week.enforce ? '' : 'primary'}`} disabled={busy !== null} onClick={() => setRule(!res.week.enforce)}>
                  {res.week.enforce ? 'Switch off' : 'Switch on'}</button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className="grid g4" style={{ marginBottom: 18 }}>
        <Stat icon={<Icon.coins />} hue="rust" label="Payable to us now" value={money(s.due_minor)}
          tone={s.due_minor !== '0' ? 'alert' : undefined}
          sub={`${s.merchants} merchant${s.merchants === 1 ? '' : 's'} · delivered parcels only`} />
        <Stat icon={<Icon.chart />} hue="amber" label={`Overdue (over ${res.term_days} days)`} value={money(s.overdue_minor)}
          tone={s.overdue_minor !== '0' ? 'warn' : undefined}
          sub={`${s.merchants_overdue} merchant${s.merchants_overdue === 1 ? '' : 's'} late`} />
        <Stat icon={<Icon.truck />} hue="violet" label="Still on the way" value={money(s.in_flight_minor)}
          sub="Becomes payable when the parcels are delivered" />
        <Stat icon={<Icon.wallet />} hue="pine" label="Slips waiting for a check" value={money(s.pending_slips_minor)}
          sub={<Link to="/admin/seller-payments">Open top-ups</Link>} />
      </div>

      <div className="grid g4" style={{ marginBottom: 18 }}>
        {([['0–7 days', s.current_minor], ['8–14 days', s.d8to14_minor], ['15–30 days', s.d15to30_minor], ['Over 30 days', s.over30_minor]] as const).map(([label, v]) => (
          <div key={label} className="card" style={{ padding: '12px 14px' }}>
            <div className="hint">{label}</div>
            <strong style={{ fontSize: 17 }}>{money(v)}</strong>
          </div>
        ))}
      </div>

      {error ? <ErrorNote error={error} /> : null}
      {bulk ? (
        <div className="note" style={{ marginBottom: 14 }}>
          <strong>{bulk.sent.length} reminder{bulk.sent.length === 1 ? '' : 's'} sent.</strong>
          {bulk.skipped.length ? <ul style={{ margin: '6px 0 0 18px' }}>{bulk.skipped.map((k) => <li key={k.seller}>{k.seller} — skipped: {k.reason}</li>)}</ul> : null}
        </div>
      ) : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Merchant</th>
              <th style={{ textAlign: 'right' }}>Due this Monday</th>
              <th style={{ textAlign: 'right' }}>Total payable</th>
              <th style={{ textAlign: 'right' }}>Oldest</th>
              <th style={{ textAlign: 'right' }}>On the way</th>
              <th>Last payment</th>
              <th>Reminder</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={8} className="empty">No merchant owes anything on delivered parcels.</td></tr>
            ) : res.data.map((r) => (
              <tr key={r.seller_id}>
                <td data-label="Merchant">
                  <Link to={`/admin/sellers/${r.seller_id}`}><strong>{r.seller}</strong></Link>
                  <div className="hint">
                    {r.phone ?? 'no phone'}
                    {r.status !== 'APPROVED' ? <> · <Badge tone="warn">{r.status.toLowerCase()}</Badge></> : null}
                    {!r.ties ? <> · <span style={{ color: 'var(--rust)' }}>does not tie — check Reconciliation</span></> : null}
                  </div>
                </td>
                <td className="num" data-label="Due this Monday" style={{ color: r.bill_late ? 'var(--rust)' : undefined }}>
                  <strong>{amount(r.bill_minor)}</strong>
                  {r.auto_suspended ? <div><Badge tone="bad">suspended</Badge></div> : r.bill_late ? <div className="hint" style={{ color: 'var(--rust)' }}>late</div> : null}
                </td>
                <td className="num" data-label="Total payable">
                  {money(r.due_minor)}
                  {r.next_bill_minor !== '0' ? <div className="hint">{money(r.next_bill_minor)} next Monday</div> : null}
                </td>
                <td className="num" data-label="Oldest">{r.oldest_days} d<div className="hint">{day(r.oldest_at)}</div></td>
                <td className="num" data-label="On the way">
                  {r.in_flight_minor.startsWith('-') ? money(r.in_flight_minor.slice(1)) : '—'}
                  {r.in_flight_parcels ? <div className="hint">{r.in_flight_parcels} parcel{r.in_flight_parcels === 1 ? '' : 's'}</div> : null}
                </td>
                <td className="hint" data-label="Last payment" style={{ fontSize: 12 }}>
                  {r.last_payment_at ? <>{money(r.last_payment_minor ?? '0')} · {day(r.last_payment_at)}</> : 'Never paid'}
                  {r.pending_slips ? <div style={{ color: 'var(--pine)' }}>{r.pending_slips} slip{r.pending_slips === 1 ? '' : 's'} waiting ({money(r.pending_slips_minor)})</div> : null}
                </td>
                <td className="hint" data-label="Reminder" style={{ fontSize: 12 }}>{r.last_reminder_at ? day(r.last_reminder_at) : 'Not sent'}</td>
                <td data-label="" style={{ width: 190 }}>
                  <div className="row-actions">
                    <button className="btn sm" onClick={() => printDoc(`/v1/admin/finance/receivables/${r.seller_id}/notice`, 'notice')}>Notice</button>
                    {maySend ? <button className="btn sm primary" disabled={busy !== null || !res.sms_ready} onClick={() => remind(r)}>
                      {busy === r.seller_id ? 'Sending…' : 'Send SMS'}</button> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        When the money arrives: approve the merchant's slip under <Link to="/admin/seller-payments">Top-ups (slips)</Link>, or use <strong>Record cash</strong> on <Link to="/admin/seller-money">Merchant balances</Link>. The merchant drops off this list as soon as it is booked.
      </p>
    </Page>
  );
}
