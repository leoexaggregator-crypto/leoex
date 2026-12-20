import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, money, when, day } from '../../api';
import { useAuth } from '../../auth';
import { RangePicker } from '../../components/Chart';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

/**
 * The delivery companies' side of the money.
 *
 * The platform does not own a van. Every parcel moves on a partner's network,
 * so half of what the business earns and everything it owes is a fact about
 * those partners — and until these screens existed the only view of it was a
 * single "carrier settlements" table derived from charge lines, which could
 * not agree with the ledger and never showed what had been paid.
 */

// ═══ Profit by delivery company ═════════════════════════════════════════

interface CarrierProfitRow {
  courier_id: number; courier: string; integration_type: string;
  shipments: number; delivered: number; failed: number; success_rate: number | null;
  customer_charge_minor: string; courier_cost_minor: string;
  platform_revenue_minor: string; platform_expense_minor: string; platform_profit_minor: string;
  seller_margin_minor: string; margin_pct: number | null;
  profit_per_shipment_minor: string;
  freight_owed_minor: string; cod_held_by_carrier_minor: string;
}
interface CarrierProfit {
  range: string;
  totals: Record<string, string | number>;
  carriers: CarrierProfitRow[];
}

export function CarrierProfit() {
  const [params, setParams] = useSearchParams();
  const range = params.get('range') ?? '30d';
  const { data, error } = useResource<CarrierProfit>(`/v1/admin/finance/carrier-profit?range=${range}`, [range]);
  const setRange = (r: string) => { const n = new URLSearchParams(params); n.set('range', r); setParams(n); };

  if (error) return <Page title="Profit by courier"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Profit by courier"
      description="How much LEOEX makes on each delivery company."
      guide={<PageGuide id="courierProfit" />}
      actions={<RangePicker value={range} onChange={setRange} />}>

      {!data ? <Spinner /> : (
        <>
          <div className="grid g4">
            <Stat label="Delivery charges billed" value={money(String(data.totals.customer_charge_minor))} sub={`${data.totals.shipments} parcel(s)`} />
            <Stat label="Courier cost" value={money(String(data.totals.courier_cost_minor))} sub="what the couriers charge us" />
            <Stat label="LEOEX income" value={money(String(data.totals.platform_revenue_minor))} tone="good" />
            <Stat label="LEOEX profit" value={money(String(data.totals.platform_profit_minor))}
              sub="revenue less the return legs no customer paid for" />
          </div>

          <div className="tablewrap" style={{ marginTop: 18 }}>
            <table>
              <thead>
                <tr>
                  <th>Delivery company</th><th className="num">Parcels</th><th className="num">Success</th>
                  <th className="num">Customer charged</th><th className="num">Their cost</th>
                  <th className="num">Our revenue</th><th className="num">Absorbed</th>
                  <th className="num">Profit</th><th className="num">Margin</th><th className="num">Per parcel</th>
                </tr>
              </thead>
              <tbody>
                {data.carriers.length === 0 ? <tr><td colSpan={10} className="empty">No delivery companies yet.</td></tr>
                  : data.carriers.map((c) => (
                    <tr key={c.courier_id}>
                      <td>
                        <Link to={`/admin/carrier-money/${c.courier_id}`}><strong>{c.courier}</strong></Link>
                        <div className="hint">{human(c.integration_type, 'integration')}</div>
                      </td>
                      <td className="num">{c.shipments}</td>
                      <td className="num">{c.success_rate == null ? '—' : `${c.success_rate}%`}</td>
                      <td className="num">{money(c.customer_charge_minor)}</td>
                      <td className="num">{money(c.courier_cost_minor)}</td>
                      <td className="num">{money(c.platform_revenue_minor)}</td>
                      <td className="num">{c.platform_expense_minor === '0' ? '—' : money(c.platform_expense_minor)}</td>
                      <td className="num"><strong>{money(c.platform_profit_minor)}</strong></td>
                      <td className="num">{c.margin_pct == null ? '—' : `${c.margin_pct}%`}</td>
                      <td className="num">{money(c.profit_per_shipment_minor)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>
            Drawn from frozen charge lines, so this is what was actually charged rather than what the
            same parcels would cost at today's rate card. "Absorbed" is a carrier's return leg — a cost
            no customer covered, which is why it comes off the profit and not off the freight.
          </p>
        </>
      )}
    </Page>
  );
}

// ═══ What we owe them ═══════════════════════════════════════════════════

interface CarrierPosition {
  courier_id: number; courier: string; integration_type: string;
  is_active: boolean; remits_net_of_freight: boolean; billing_day: number | null;
  shipments: number;
  freight_owed_minor: string; cod_held_by_carrier_minor: string; paid_to_date_minor: string;
  net_position_minor: string; oldest_unremitted_days: number | null;
  last_payment: { reference: string; at: string; amount_minor: string; method: string } | null;
  status: string;
}

export function CarrierSettlements() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<CarrierPosition[]>('/v1/admin/carrier-settlements');
  const [paying, setPaying] = useState<CarrierPosition | null>(null);

  if (error) return <Page title="Courier payable"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Courier payable"
      description="What we owe each delivery company, and the COD cash they still hold for us."
      guide={<PageGuide id="courierPayable" />}>

      {paying ? <PayForm carrier={paying} onDone={() => { setPaying(null); reload(); }} onCancel={() => setPaying(null)} /> : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Delivery company</th><th className="num">Parcels</th>
              <th className="num">Freight owed</th><th className="num">Our COD they hold</th>
              <th className="num">Paid to date</th><th className="num">Net position</th>
              <th>Status</th><th>Last payment</th>{can('carrier_settlement.pay') ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {!data ? <tr><td colSpan={9} className="empty">Loading…</td></tr>
              : data.length === 0 ? <tr><td colSpan={9} className="empty">No delivery companies.</td></tr>
              : data.map((c) => {
                const net = BigInt(c.net_position_minor);
                const aged = c.oldest_unremitted_days != null && c.oldest_unremitted_days > 14;
                return (
                  <tr key={c.courier_id}>
                    <td>
                      <Link to={`/admin/carrier-money/${c.courier_id}`}><strong>{c.courier}</strong></Link>
                      <div className="hint">
                        {c.is_active ? c.integration_type.toLowerCase() : 'disabled'}
                        {c.remits_net_of_freight ? ' · keeps freight from COD' : ''}
                        {c.billing_day ? ` · bills on the ${c.billing_day}th` : ''}
                      </div>
                    </td>
                    <td className="num">{c.shipments}</td>
                    <td className="num">{money(c.freight_owed_minor)}</td>
                    <td className="num" style={{ color: aged ? 'var(--rust)' : undefined }}>
                      {c.cod_held_by_carrier_minor === '0' ? '—' : money(c.cod_held_by_carrier_minor)}
                      {aged ? <div className="hint">oldest {c.oldest_unremitted_days} days</div> : null}
                    </td>
                    <td className="num">{c.paid_to_date_minor === '0' ? '—' : money(c.paid_to_date_minor)}</td>
                    <td className="num" style={{ color: net < 0n ? 'var(--rust)' : undefined }}>
                      <strong>{money(c.net_position_minor)}</strong>
                    </td>
                    <td>
                      <Badge tone={c.status === 'CARRIER_HOLDS_SURPLUS' ? 'bad' : c.status === 'PAYABLE' ? 'warn' : 'go'}>
                        {human(c.status)}
                      </Badge>
                    </td>
                    <td className="hint">
                      {c.last_payment
                        ? <>{money(c.last_payment.amount_minor)}<div className="mono" style={{ fontSize: 11 }}>{c.last_payment.reference} · {day(c.last_payment.at)}</div></>
                        : 'never paid'}
                    </td>
                    {can('carrier_settlement.pay') ? (
                      <td><button className="btn sm" disabled={c.freight_owed_minor === '0'} onClick={() => setPaying(c)}>Record payment</button></td>
                    ) : null}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginTop: 10 }}>
        Both figures come from the double-entry ledger, not from a second sum over charge lines — which
        is what stops this screen and the balance check ever disagreeing. A negative net position means
        they hold more of our money than we owe them.
      </p>
    </Page>
  );
}

const METHODS: { value: string; label: string; hint: string }[] = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer', hint: 'Cash leaves the platform.' },
  { value: 'CASH', label: 'Cash', hint: 'Cash leaves the platform.' },
  { value: 'CHEQUE', label: 'Cheque', hint: 'Cash leaves the platform.' },
  { value: 'NETTED_OFF_COD', label: 'They kept it from COD', hint: 'No transfer — their freight comes off the cash of ours they were holding.' },
  { value: 'WRITE_OFF', label: 'Written off', hint: 'A bill we are not going to pay. Booked as income, because a liability that disappears is a gain.' },
];

function PayForm({ carrier, onDone, onCancel }: { carrier: CarrierPosition; onDone: () => void; onCancel: () => void }) {
  const owed = BigInt(carrier.freight_owed_minor);
  const [form, setForm] = useState({
    reference: '', amount: (Number(owed) / 100).toFixed(2), method: 'BANK_TRANSFER',
    paidAt: new Date().toISOString().slice(0, 10), note: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api('/v1/admin/carrier-payments', {
        method: 'POST',
        body: {
          courierId: carrier.courier_id,
          reference: form.reference.trim(),
          amountMinor: String(Math.round(Number(form.amount) * 100)),
          method: form.method,
          paidAt: new Date(form.paidAt).toISOString(),
          note: form.note || undefined,
        },
      });
      onDone();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const method = METHODS.find((m) => m.value === form.method)!;

  return (
    <form className="card" onSubmit={submit} style={{ maxWidth: 560, marginBottom: 18 }}>
      <h3>Record a payment to {carrier.courier}</h3>
      <p className="hint">We owe them {money(carrier.freight_owed_minor)}. Recording this posts it to the ledger, so the
        payable closes by exactly this much.</p>
      <label className="f"><span>Their invoice or remittance reference</span>
        <input value={form.reference} required autoFocus maxLength={80}
          onChange={(e) => setForm({ ...form, reference: e.target.value })} />
        <div className="hint">Unique per company — the same reference cannot be paid twice.</div>
      </label>
      <label className="f"><span>Amount</span>
        <input type="number" step="0.01" min="0.01" value={form.amount} required
          onChange={(e) => setForm({ ...form, amount: e.target.value })} />
      </label>
      <label className="f"><span>How it was settled</span>
        <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
          {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <div className="hint">{method.hint}</div>
      </label>
      <label className="f"><span>Paid on</span>
        <input type="date" value={form.paidAt} required onChange={(e) => setForm({ ...form, paidAt: e.target.value })} />
      </label>
      <label className="f"><span>Note</span>
        <input value={form.note} maxLength={400} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </label>
      {error ? <ErrorNote error={error} /> : null}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : 'Record payment'}</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// ═══ Payments made ══════════════════════════════════════════════════════

export function CarrierPayments() {
  const columns: Column<Record<string, string>>[] = [
    { key: 'at', header: 'Paid', width: 130, render: (r) => <span className="mono" style={{ fontSize: 12 }}>{day(r.paid_at)}</span> },
    { key: 'courier', header: 'Delivery company', render: (r) => <Link to={`/admin/carrier-money/${r.courier_id}`}>{r.courier}</Link> },
    { key: 'ref', header: 'Reference', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.reference}</span> },
    { key: 'method', header: 'How', render: (r) => <Badge tone={r.method === 'WRITE_OFF' ? 'bad' : r.method === 'NETTED_OFF_COD' ? 'info' : ''}>{human(r.method)}</Badge> },
    { key: 'amount', header: 'Amount', numeric: true, render: (r) => <strong>{money(r.amount_minor)}</strong> },
    { key: 'note', header: 'Note', render: (r) => <span className="hint">{r.note || '—'}</span> },
  ];
  return (
    <DataPage
      title="Payments to couriers"
      description="Every courier cost we have paid, and how."
      guide={<PageGuide id="courierPayments" />}
      endpoint="/v1/admin/carrier-payments"
      columns={columns}
      rowKey={(r) => r.id}
      emptyTitle="Nothing paid yet"
      emptyHint="Record a payment from “What we owe them”."
    />
  );
}

// ═══ One company ════════════════════════════════════════════════════════

interface CarrierStatement {
  courier: { id: number; name: string; integration_type: string; is_active: boolean; environment: string; remits_net_of_freight: boolean; billing_day: number | null };
  range: string;
  volume: { shipments: number; delivered: number; returned: number };
  profit: Record<string, string | number | null>;
  position: { freight_owed_minor: string; cod_held_by_carrier_minor: string; net_position_minor: string; unremitted_parcels: number; unremitted_minor: string };
  payments: { id: string; reference: string; amount_minor: string; method: string; paid_at: string; note: string | null }[];
  remittances: { id: string; reference: string; received_minor: string; variance_minor: string; status: string; received_at: string }[];
}

export function CarrierStatement() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const range = params.get('range') ?? '30d';
  const { data, error } = useResource<CarrierStatement>(`/v1/admin/carriers/${id}/statement?range=${range}`, [id, range]);
  const setRange = (r: string) => { const n = new URLSearchParams(params); n.set('range', r); setParams(n); };

  if (error) return <Page title="Delivery company"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Delivery company"><Spinner /></Page>;

  const c = data.courier;
  return (
    <Page title={c.name}
      description={<>Everything about this partner's money in one place: what they earn us over the period, what is
        still open between us, and every payment and remittance that moved it.</>}
      actions={<RangePicker value={range} onChange={setRange} />}>

      <div className="row" style={{ gap: 6, marginBottom: 14 }}>
        <Badge tone={c.is_active ? 'go' : 'bad'}>{c.is_active ? 'active' : 'disabled'}</Badge>
        <Badge>{human(c.integration_type, 'integration')}</Badge>
        <Badge tone={c.environment === 'PRODUCTION' ? 'go' : 'warn'}>{human(c.environment)}</Badge>
        {c.remits_net_of_freight ? <Badge tone="info">keeps freight from COD</Badge> : <Badge plain>invoices freight separately</Badge>}
        {c.billing_day ? <Badge plain>bills on the {c.billing_day}th</Badge> : null}
      </div>

      <div className="grid g4">
        <Stat label="Parcels" value={String(data.volume.shipments)} sub={`${data.volume.delivered} delivered · ${data.volume.returned} back`} />
        <Stat label="Delivery charges billed" value={money(String(data.profit.customer_charge_minor))} />
        <Stat label="Courier cost" value={money(String(data.profit.courier_cost_minor))} />
        <Stat label="LEOEX profit" value={money(String(data.profit.platform_profit_minor))} tone="good"
          sub={data.profit.margin_pct == null ? undefined : `${data.profit.margin_pct}% of what the customer paid`} />
      </div>

      <div className="grid g3" style={{ marginTop: 14 }}>
        <Stat label="Courier payable" value={money(data.position.freight_owed_minor)} sub="courier cost we still owe them" />
        <Stat label="COD with courier" value={money(data.position.cod_held_by_carrier_minor)}
          tone={data.position.cod_held_by_carrier_minor !== '0' ? 'alert' : undefined}
          sub={`${data.position.unremitted_parcels} parcel(s) not yet remitted`} />
        <Stat label="Net position" value={money(data.position.net_position_minor)}
          sub="positive: we owe them. negative: they hold more of ours." />
      </div>

      <div className="card" style={{ marginTop: 18 }}>
        <h3>Payments we made</h3>
        <div className="tablewrap"><table>
          <thead><tr><th>Paid</th><th>Reference</th><th>How</th><th className="num">Amount</th><th>Note</th></tr></thead>
          <tbody>{data.payments.length === 0
            ? <tr><td colSpan={5} className="empty">Nothing paid to this company yet.</td></tr>
            : data.payments.map((p) => (
              <tr key={p.id}>
                <td className="mono" style={{ fontSize: 12 }}>{day(p.paid_at)}</td>
                <td className="mono" style={{ fontSize: 11 }}>{p.reference}</td>
                <td><Badge tone={p.method === 'WRITE_OFF' ? 'bad' : p.method === 'NETTED_OFF_COD' ? 'info' : ''}>{human(p.method)}</Badge></td>
                <td className="num">{money(p.amount_minor)}</td>
                <td className="hint">{p.note ?? '—'}</td>
              </tr>
            ))}</tbody>
        </table></div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3>Cash they remitted to us</h3>
        <div className="tablewrap"><table>
          <thead><tr><th>Received</th><th>Reference</th><th className="num">Amount</th><th className="num">Variance</th><th>Status</th></tr></thead>
          <tbody>{data.remittances.length === 0
            ? <tr><td colSpan={5} className="empty">No remittance has been imported for this company.</td></tr>
            : data.remittances.map((r) => (
              <tr key={r.id}>
                <td className="mono" style={{ fontSize: 12 }}>{when(r.received_at)}</td>
                <td className="mono" style={{ fontSize: 11 }}>{r.reference}</td>
                <td className="num">{money(r.received_minor)}</td>
                <td className="num" style={{ color: r.variance_minor !== '0' ? 'var(--rust)' : undefined }}>{r.variance_minor === '0' ? '—' : money(r.variance_minor)}</td>
                <td><Badge tone={r.status === 'DISPUTED' ? 'bad' : 'go'}>{human(r.status)}</Badge></td>
              </tr>
            ))}</tbody>
        </table></div>
      </div>
    </Page>
  );
}
