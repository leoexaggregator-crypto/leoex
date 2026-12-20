import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, day, money, newIdempotencyKey, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { Icon } from '../../components/icons';
import { useToast } from '../../components/Toast';
import { downloadCsv } from '../../components/csv';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

/**
 * The two sides of the seller relationship, on one screen.
 *
 * The finance section used to assume money only ever flowed one way — out, to
 * sellers. It does not. When a sender pays the delivery charge at the counter
 * the shop keeps the whole charge in notes, and everything in it beyond their
 * own margin is the platform's, sitting in a drawer somewhere until something
 * reclaims it. A shop whose parcels are all sender-paid never appears on a
 * payout report at all, and that was exactly the money nobody was looking at.
 */

interface Row {
  seller_id: number; seller: string; phone: string | null; status: string; currency: string;
  balance_minor: string; direction: 'WE_OWE' | 'THEY_OWE' | 'SQUARE';
  counter_cash_held_minor: string; carry_forward_minor: string;
  cod_in_flight_minor: string; cod_in_flight_count: number;
  credit_limit_minor: string; blocked: boolean;
  cycle: string; cycle_label: string; next_payout_on: string | null;
  bank_on_file: boolean;
  last_paid_at: string | null; last_paid_minor: string | null; last_paid_reference: string | null;
  last_collected_at: string | null; last_collected_minor: string | null;
}
interface Res {
  data: Row[];
  meta: { page: number; per_page: number; total: number };
  summary: {
    owed_to_sellers_minor: string; owed_by_sellers_minor: string;
    counter_cash_held_minor: string; cod_in_flight_minor: string;
    sellers_owing: number; sellers_owed: number;
  };
}

const METHODS = [
  { value: 'CASH', label: 'Cash' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'BANK_DEPOSIT', label: 'Bank deposit' },
  { value: 'ONLINE', label: 'Online payment' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'RIDER', label: 'Handed to rider' },
];

export function SellerMoney() {
  const { can } = useAuth();
  const toast = useToast();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [collecting, setCollecting] = useState<Row | null>(null);

  const load = useCallback(() => {
    api<Res>('/v1/admin/finance/seller-money?per_page=100').then(setRes).catch(setError);
  }, []);
  useEffect(load, [load]);

  if (error) return <Page title="Merchant balances"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Merchant balances"><Spinner /></Page>;

  const s = res.summary;

  return (
    <Page
      title="Merchant balances"
      description="Each merchant's account right now: who we owe, and who owes us."
      guide={<PageGuide id="balances" />}
      actions={<button className="btn" disabled={!res.data.length}
        onClick={() => downloadCsv(res.data as unknown as Record<string, unknown>[], 'seller-money')}>Export CSV</button>}
    >
      <div className="grid g4" style={{ marginBottom: 18 }}>
        <Stat
          icon={<Icon.coins />} hue="rust"
          label="Outstanding from merchants" value={money(s.counter_cash_held_minor)}
          tone={BigInt(s.counter_cash_held_minor) > 0n ? 'alert' : undefined}
          sub={`Collectable today · ${s.sellers_owing} shop${s.sellers_owing === 1 ? '' : 's'} in debit`}
        />
        <Stat
          icon={<Icon.wallet />} hue="pine"
          label="We owe merchants" value={money(s.owed_to_sellers_minor)}
          sub={`${s.sellers_owed} shop${s.sellers_owed === 1 ? '' : 's'} waiting on a payout`}
        />
        <Stat
          icon={<Icon.truck />} hue="amber"
          label="COD with couriers" value={money(s.cod_in_flight_minor)}
          sub="Not remitted to us yet, so it cannot be paid out"
        />
        <Stat
          icon={<Icon.chart />} hue="violet"
          label="Total merchants owe" value={money(s.owed_by_sellers_minor)}
          sub="Counter cash plus charges on parcels still moving"
        />
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Seller</th>
              <th>Payout</th>
              <th style={{ textAlign: 'right' }}>Counter cash held</th>
              <th style={{ textAlign: 'right' }}>COD in flight</th>
              <th style={{ textAlign: 'right' }}>Balance</th>
              <th>Last movement</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={7} className="empty">No sellers yet.</td></tr>
            ) : res.data.map((r) => {
              const bal = BigInt(r.balance_minor);
              return (
                <tr key={r.seller_id}>
                  <td>
                    <Link to={`/admin/sellers/${r.seller_id}`}><strong>{r.seller}</strong></Link>
                    <div className="hint">
                      {r.phone ?? '—'}
                      {r.blocked ? <> · <span style={{ color: 'var(--rust)' }}>bookings blocked</span></> : null}
                    </div>
                  </td>
                  <td>
                    {r.cycle_label}
                    <div className="hint">
                      {r.next_payout_on ? day(r.next_payout_on) : 'on request'}
                      {r.bank_on_file ? '' : ' · no bank account'}
                    </div>
                  </td>
                  <td className="num">{r.counter_cash_held_minor === '0' ? '—' : money(r.counter_cash_held_minor)}</td>
                  <td className="num">
                    {r.cod_in_flight_minor === '0' ? '—' : money(r.cod_in_flight_minor)}
                    {r.cod_in_flight_count ? <div className="hint">{r.cod_in_flight_count} parcels</div> : null}
                  </td>
                  <td className="num">
                    <strong style={{ color: bal < 0n ? 'var(--rust)' : bal > 0n ? 'var(--pine)' : undefined }}>
                      {money((bal < 0n ? -bal : bal).toString())}
                    </strong>
                    <div className="hint">
                      {r.direction === 'THEY_OWE' ? 'exposure' : r.direction === 'WE_OWE' ? 'we owe them' : 'square'}
                    </div>
                  </td>
                  <td className="hint" style={{ fontSize: 12 }}>
                    {r.last_paid_at ? <>Paid {money(r.last_paid_minor ?? '0')} · {day(r.last_paid_at)}</> : 'Never paid'}
                    {r.last_collected_at ? <div>Collected {money(r.last_collected_minor ?? '0')} · {day(r.last_collected_at)}</div> : null}
                  </td>
                  <td style={{ width: 150 }}>
                    {can('adjustment.approve') && bal < 0n ? (
                      <button className="btn sm" onClick={() => setCollecting(r)}>Record cash</button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {collecting ? (
        <CollectModal
          row={collecting}
          onClose={() => setCollecting(null)}
          onSaved={(amount) => {
            setCollecting(null);
            toast.ok('Recorded', `${money(amount)} from ${collecting.seller}`);
            load();
          }}
        />
      ) : null}
    </Page>
  );
}

/**
 * Recording money handed back by a seller.
 *
 * Booked as an approved credit the moment it is entered, because the cash is
 * already in hand — leaving it pending would keep the seller's balance wrong
 * until somebody remembered to approve a fact.
 */
function CollectModal({ row, onClose, onSaved }: { row: Row; onClose: () => void; onSaved: (minor: string) => void }) {
  const owed = (-BigInt(row.balance_minor)).toString();
  const [amount, setAmount] = useState((Number(owed) / 100).toFixed(2));
  const [method, setMethod] = useState('CASH');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [idemKey] = useState(newIdempotencyKey);

  const submit = async () => {
    const minor = BigInt(Math.round(Number(amount) * 100));
    if (!(minor > 0n)) { setError({ code: 'INVALID_AMOUNT', message: 'Enter the amount actually received' }); return; }
    setBusy(true); setError(null);
    try {
      await api(`/v1/admin/sellers/${row.seller_id}/collections`, {
        method: 'POST',
        // One key per open form: a timeout-and-retry books the cash once.
        headers: { 'Idempotency-Key': idemKey },
        body: { amountMinor: minor.toString(), method, reference: reference.trim() || undefined },
      });
      onSaved(minor.toString());
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <h3>Record cash from {row.seller}</h3>
        <p className="hint" style={{ marginTop: -4 }}>
          They are holding {money(owed)}, of which {money(row.counter_cash_held_minor)} is counter cash.
          This is credited immediately and shows on their next statement.
        </p>
        {error ? <div style={{ margin: '10px 0' }}><ErrorNote error={error} /></div> : null}
        <label className="f"><span>Amount received</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus />
        </label>
        <label className="f"><span>How it arrived</span>
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <label className="f"><span>Reference <span className="hint">receipt number, transfer ref — traceable later</span></span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="RCP-0042" />
        </label>
        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          <button className="btn" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
          <button className="btn primary" style={{ flex: 1 }} disabled={busy} onClick={submit}>
            {busy ? <Spinner /> : 'Record'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── the weekly payout run ──────────────────────────────────────────────────

interface DueRow {
  seller_id: number; seller: string; currency: string;
  cycle: string; cycle_label: string;
  period_from: string; period_to: string; payout_on: string;
  gross_minor: string; deductions_minor: string; carry_forward_in_minor: string; net_minor: string;
  parcels: number; held: number;
  already_run: { id: string; status: string } | null;
  bank_on_file: boolean;
}
interface DueRes {
  payout_on: string | null;
  data: DueRow[];
  summary: { sellers: number; payable_minor: string; ready: number; already_run: number; no_bank: number; nothing_to_pay: number };
}

/**
 * One screen for the whole cycle, instead of one form per shop.
 *
 * Each seller's period comes from their own settlement cycle rather than from
 * two dates typed by hand, and every figure here is the real statement
 * calculation — not an estimate that a run might later disagree with.
 */
export function PayoutRun() {
  const { can } = useAuth();
  const toast = useToast();
  const [res, setRes] = useState<DueRes | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [running, setRunning] = useState(false);

  const load = useCallback(() => {
    setRes(null);
    api<DueRes>('/v1/admin/settlements/due')
      .then((r) => {
        setRes(r);
        // Pre-select exactly what can be paid, so the common case is one click.
        setPicked(new Set(r.data.filter((x) => !x.already_run && BigInt(x.net_minor) > 0n && x.bank_on_file).map((x) => x.seller_id)));
      })
      .catch(setError);
  }, []);
  useEffect(load, [load]);

  if (error) return <Page title="Pay merchants"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Pay merchants"><Spinner /></Page>;

  const toggle = (id: number) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const run = async () => {
    setRunning(true);
    try {
      const r = await api<{ drafted: { seller: string }[]; skipped: { seller: string; reason: string }[] }>(
        '/v1/admin/settlements/run-cycle', { method: 'POST', body: { sellerIds: [...picked] } },
      );
      toast.ok(`${r.drafted.length} statement${r.drafted.length === 1 ? '' : 's'} drafted`,
        r.skipped.length ? `${r.skipped.length} skipped` : 'Ready for approval');
      load();
    } catch (e) { setError(e); } finally { setRunning(false); }
  };

  const s = res.summary;
  const selectedTotal = res.data
    .filter((r) => picked.has(r.seller_id))
    .reduce((a, r) => a + BigInt(r.net_minor), 0n);

  return (
    <Page
      title="Pay merchants"
      description={res.payout_on
        ? `Merchant payouts due as of ${day(res.payout_on)}, from each merchant's own payout cycle.`
        : 'No merchant is on a scheduled payout cycle.'}
      guide={<PageGuide id="payoutRun" />}
      actions={can('settlement.run') ? (
        <button className="btn primary" disabled={running || picked.size === 0} onClick={run}>
          {running ? <Spinner /> : `Draft ${picked.size} statement${picked.size === 1 ? '' : 's'}`}
        </button>
      ) : null}
    >
      <div className="grid g4" style={{ marginBottom: 18 }}>
        <Stat icon={<Icon.wallet />} hue="pine" label="Selected" value={money(selectedTotal.toString())} sub={`${picked.size} of ${s.sellers} merchants`} />
        <Stat icon={<Icon.checkCircle />} hue="blue" label="Ready to draft" value={s.ready} sub="Has a payout and a bank account" />
        <Stat icon={<Icon.alert />} hue="rust" label="No bank account" value={s.no_bank} tone={s.no_bank > 0 ? 'alert' : undefined} sub="Cannot be paid until one is added" />
        <Stat icon={<Icon.clock />} hue="amber" label="Already drafted" value={s.already_run} sub="Waiting on approval or payment" />
      </div>

      <div className="note" style={{ marginBottom: 16 }}>
        Drafting does not move money. Every statement still needs a second person to approve it, and a bank
        reference to be marked paid.
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 34 }} />
              <th>Seller</th>
              <th>Period</th>
              <th style={{ textAlign: 'right' }}>Gross</th>
              <th style={{ textAlign: 'right' }}>Deductions</th>
              <th style={{ textAlign: 'right' }}>Brought forward</th>
              <th style={{ textAlign: 'right' }}>Net</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={8} className="empty">Nothing is due. Sellers on an on-request cycle are run from the settlements page.</td></tr>
            ) : res.data.map((r) => {
              const net = BigInt(r.net_minor);
              const blocked = Boolean(r.already_run) || net <= 0n || !r.bank_on_file;
              return (
                <tr key={r.seller_id} style={blocked ? { opacity: 0.65 } : undefined}>
                  <td>
                    <input
                      type="checkbox" aria-label={`Include ${r.seller}`}
                      checked={picked.has(r.seller_id)}
                      disabled={Boolean(r.already_run)}
                      onChange={() => toggle(r.seller_id)}
                    />
                  </td>
                  <td>
                    <Link to={`/admin/payout-run/${r.seller_id}`}><strong>{r.seller}</strong></Link>
                    <div className="hint">{r.cycle_label} · <Link to={`/admin/sellers/${r.seller_id}`}>account</Link></div>
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {day(r.period_from)} – {day(r.period_to)}
                    <div className="hint">{r.parcels} parcel{r.parcels === 1 ? '' : 's'}{r.held ? ` · ${r.held} held back` : ''}</div>
                  </td>
                  <td className="num">{money(r.gross_minor)}</td>
                  <td className="num">{money(r.deductions_minor)}</td>
                  <td className="num">{r.carry_forward_in_minor === '0' ? '—' : money(r.carry_forward_in_minor)}</td>
                  <td className="num"><strong>{money(r.net_minor)}</strong></td>
                  <td>
                    {r.already_run
                      ? <Badge tone="info">drafted #{r.already_run.id}</Badge>
                      : !r.bank_on_file && net > 0n
                        ? <Badge tone="bad">no bank account</Badge>
                        : net <= 0n
                          ? <Badge>nothing to pay</Badge>
                          : <Badge tone="go">ready</Badge>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="hint" style={{ marginTop: 12 }}>
        A seller with nothing to pay is not skipped by accident — their charges came to more than the cash
        collected, and the shortfall carries into the next cycle. See <Link to="/admin/seller-money">Seller money</Link>{' '}
        for the accounts that owe us. Last checked {when(new Date().toISOString())}.
      </p>
    </Page>
  );
}

// ── why a payout is what it is ─────────────────────────────────────────────

interface DetailRes {
  seller: { id: number; name: string; currency: string };
  schedule: { payout_on: string; from: string; to: string; label: string } | null;
  hold_days: number;
  period_from: string; period_to: string;
  totals: {
    gross_minor: string; deductions_minor: string; adjustments_minor: string;
    carry_forward_in_minor: string; net_minor: string; carry_forward_out_minor: string; parcels: number;
  };
  parcels: {
    tracking_number: string; delivered_at: string | null;
    cod_collected_minor: string; seller_margin_minor: string; delivery_charge_minor: string;
    cod_fee_minor: string; return_fee_minor: string; net_minor: string;
  }[];
  adjustments: { type: string; description: string; amount_minor: string }[];
  held: { tracking_number: string; reason: string }[];
  held_summary: { reason: string; count: number }[];
}

/**
 * The answer to "why is this shop getting this much".
 *
 * Every parcel with its own money on it, the adjustments, and — the part that
 * gets asked about most — the parcels that were left out, with the reason for
 * each. A payout that looks too small is nearly always a held-back list, and
 * without this the only way to find out was to read the code.
 */
export function SellerPayoutDetail() {
  const { sellerId } = useParams();
  const [d, setD] = useState<DetailRes | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [showHeld, setShowHeld] = useState(false);

  useEffect(() => {
    api<DetailRes>(`/v1/admin/sellers/${sellerId}/payout-detail`).then(setD).catch(setError);
  }, [sellerId]);

  if (error) return <Page title="Payout detail"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Payout detail"><Spinner /></Page>;

  const t = d.totals;
  return (
    <Page
      title={d.seller.name}
      crumb={[{ label: 'Payout run', to: '/admin/payout-run' }, { label: 'Detail' }]}
      description={d.schedule
        ? `${d.schedule.label} · pays ${day(d.schedule.payout_on)} for ${day(d.schedule.from)} – ${day(d.schedule.to)}`
        : 'On request — no scheduled cycle'}
      actions={<button className="btn" disabled={!d.parcels.length}
        onClick={() => downloadCsv(d.parcels as unknown as Record<string, unknown>[], `payout-${d.seller.id}`)}>Export parcels</button>}
    >
      <div className="grid g4" style={{ marginBottom: 18 }}>
        <Stat label="COD + commission" value={money(t.gross_minor)} hue="blue" sub={`${t.parcels} parcel${t.parcels === 1 ? '' : 's'}`} />
        <Stat label="Charges deducted" value={money(t.deductions_minor)} hue="rust" sub="Delivery charges and fees" />
        <Stat label="Brought forward" value={money(t.carry_forward_in_minor)} hue="amber" sub="Shortfall from the last statement" />
        <Stat label="Net payable" value={money(t.net_minor)} hue="pine" tone={BigInt(t.net_minor) > 0n ? 'good' : undefined}
          sub={BigInt(t.carry_forward_out_minor) !== 0n ? `${money(t.carry_forward_out_minor)} carries forward` : undefined} />
      </div>

      {d.held.length ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>{d.held.length} parcel{d.held.length === 1 ? '' : 's'} held back.</strong>
          <div className="hint" style={{ marginTop: 4 }}>
            {d.held_summary.map((h) => `${h.count} × ${h.reason}`).join(' · ')}
            {' — '}
            <button className="btn sm" style={{ marginLeft: 4 }} onClick={() => setShowHeld((v) => !v)}>
              {showHeld ? 'Hide' : 'Show parcels'}
            </button>
          </div>
          {showHeld ? (
            <div className="tablewrap" style={{ marginTop: 10 }}>
              <table>
                <thead><tr><th>Tracking number</th><th>Why it was left out</th></tr></thead>
                <tbody>
                  {d.held.map((h) => (
                    <tr key={h.tracking_number}>
                      <td><Link className="mono" to={`/admin/shipments/${h.tracking_number}`}>{h.tracking_number}</Link></td>
                      <td className="hint">{h.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}

      <h3 className="sec-h" style={{ margin: '0 0 10px' }}>Parcels in this payout</h3>
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Tracking number</th><th>Delivered</th>
              <th style={{ textAlign: 'right' }}>COD collected</th>
              <th style={{ textAlign: 'right' }}>Their margin</th>
              <th style={{ textAlign: 'right' }}>Delivery charge</th>
              <th style={{ textAlign: 'right' }}>Fees</th>
              <th style={{ textAlign: 'right' }}>Contributes</th>
            </tr>
          </thead>
          <tbody>
            {d.parcels.length === 0 ? (
              <tr><td colSpan={7} className="empty">Nothing qualified for this payout.</td></tr>
            ) : d.parcels.map((p) => {
              const fees = BigInt(p.cod_fee_minor) + BigInt(p.return_fee_minor);
              return (
                <tr key={p.tracking_number}>
                  <td><Link className="mono" to={`/admin/shipments/${p.tracking_number}`}>{p.tracking_number}</Link></td>
                  <td className="mono" style={{ fontSize: 12 }}>{p.delivered_at ? day(p.delivered_at) : '—'}</td>
                  <td className="num">{p.cod_collected_minor === '0' ? '—' : money(p.cod_collected_minor)}</td>
                  <td className="num">{p.seller_margin_minor === '0' ? '—' : money(p.seller_margin_minor)}</td>
                  <td className="num" style={{ color: 'var(--rust)' }}>{p.delivery_charge_minor === '0' ? '—' : `−${money(p.delivery_charge_minor)}`}</td>
                  <td className="num" style={{ color: 'var(--rust)' }}>{fees === 0n ? '—' : `−${money(fees.toString())}`}</td>
                  <td className="num"><strong>{money(p.net_minor)}</strong></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {d.adjustments.length ? (
        <>
          <h3 className="sec-h" style={{ margin: '22px 0 10px' }}>Adjustments</h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Type</th><th>Note</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
              <tbody>
                {d.adjustments.map((a, i) => (
                  <tr key={i}>
                    <td><Badge tone={a.type.endsWith('CREDIT') ? 'go' : 'bad'}>{human(a.type)}</Badge></td>
                    <td className="hint">{a.description}</td>
                    <td className="num">{money(a.amount_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <p className="hint" style={{ marginTop: 14 }}>
        A parcel is payable once the carrier has remitted its cash <em>and</em> {d.hold_days} day
        {d.hold_days === 1 ? '' : 's'} have passed — never merely on delivery. That gap is what stops a carrier
        paying late from becoming the seller&rsquo;s problem, or ours.
      </p>
    </Page>
  );
}
