import { Link, useSearchParams } from 'react-router-dom';
import { money, when, day } from '../../api';
import { BarChart, RangePicker } from '../../components/Chart';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, Stat } from '../../components/ui';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

// ═══ Revenue / profit ═══════════════════════════════════════════════════

interface Revenue {
  range: string;
  totals: Record<string, string>;
  series: { period: string; platform_revenue_minor: string; courier_cost_minor: string; seller_margin_minor: string; profit_minor: string }[];
}

function RevenueView({ title, focus }: { title: string; focus: 'revenue' | 'profit' }) {
  const [params, setParams] = useSearchParams();
  const range = params.get('range') ?? '30d';
  const { data, error } = useResource<Revenue>(`/v1/admin/finance/revenue?range=${range}`, [range]);

  const setRange = (r: string) => { const n = new URLSearchParams(params); n.set('range', r); setParams(n); };

  if (error) return <Page title={title}><ErrorNote error={error} /></Page>;

  return (
    <Page title={title} description="LEOEX's margin over time, from the charges as they were booked."
      guide={<PageGuide id="profit" />} actions={<RangePicker value={range} onChange={setRange} />}>

      {!data ? <Spinner /> : (
        <>
          <div className="grid g4">
            <Stat label="Delivery charges billed" value={money(data.totals.customer_charge_minor)} />
            <Stat label="Courier cost" value={money(data.totals.courier_cost_minor)} sub="passed on to the delivery companies" />
            <Stat label="Return costs we paid" value={money(data.totals.platform_expense_minor ?? '0')} sub="courier charges nobody else paid" />
            <Stat label="LEOEX profit" value={money(data.totals.platform_profit_minor)} />
            <Stat label="LEOEX income" value={money(data.totals.platform_revenue_minor)} tone="good" sub="margin + COD handling + return charges" />
            <Stat label="Merchant commission" value={money(data.totals.seller_margin_minor)}
              sub="earned by sellers, not us" />
          </div>

          <div className="grid g3" style={{ marginTop: 14 }}>
            <Stat label="We owe merchants" value={money(data.totals.seller_payable_minor)}
              sub={BigInt(data.totals.seller_receivable_minor ?? '0') > 0n ? `gross — sellers owe us ${money(data.totals.seller_receivable_minor)} the other way` : 'seller payable balance in the ledger (deliveries − payouts)'} />
            <Stat label="We owe couriers" value={money(data.totals.carrier_payable_minor)}
              sub="carrier payable balance in the ledger" />
            <Stat label="COD with couriers" value={money(data.totals.outstanding_cod_minor)}
              tone={data.totals.outstanding_cod_minor !== '0' ? 'alert' : undefined}
              sub="held by carriers, per the ledger" />
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <h3>{focus === 'profit' ? 'LEOEX profit' : 'LEOEX income'} over time</h3>
            <BarChart
              data={data.series.map((s) => ({
                period: s.period,
                value: Number(focus === 'profit' ? s.profit_minor : s.platform_revenue_minor) / 100,
              }))}
              format={(v) => money(String(Math.round(v * 100)))}
              emptyLabel="No charges recorded in this period."
            />
          </div>

          <div className="tablewrap" style={{ marginTop: 18 }}>
            <table>
              <thead><tr><th>Period</th><th>Courier cost</th><th>LEOEX income</th><th>Merchant commission</th></tr></thead>
              <tbody>
                {data.series.length === 0 ? (
                  <tr><td colSpan={4} className="empty">Nothing charged in this period.</td></tr>
                ) : [...data.series].reverse().map((s) => (
                  <tr key={s.period}>
                    <td className="mono">{s.period}</td>
                    <td className="num">{money(s.courier_cost_minor)}</td>
                    <td className="num">{money(s.platform_revenue_minor)}</td>
                    <td className="num">{money(s.seller_margin_minor)}</td>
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

export const RevenuePage = () => <RevenueView title="Revenue" focus="revenue" />;
export const ProfitPage = () => <RevenueView title="Platform profit" focus="profit" />;

// ═══ COD ════════════════════════════════════════════════════════════════

const COD_TONE: Record<string, string> = {
  PENDING: '', COLLECTED: 'info', IN_REMITTANCE: 'info', REMITTED: 'go',
  SETTLED: 'go', DISPUTED: 'bad', FAILED: 'bad', RETURNED: 'warn', WRITTEN_OFF: 'bad',
};

export function Transactions() {
  const columns: Column<Record<string, string>>[] = [
    { key: 'at', header: 'Posted', width: 150, render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.posted_at)}</span> },
    { key: 'txn', header: 'Transaction', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.transaction_id}</span> },
    { key: 'type', header: 'Type', render: (r) => <Badge>{human(r.type)}</Badge> },
    { key: 'flow', header: 'Flow', render: (r) => <span className="hint mono" style={{ fontSize: 11 }}>{r.debit} → {r.credit}</span> },
    { key: 'amount', header: 'Amount', numeric: true, render: (r) => money(r.amount_minor) },
    { key: 'memo', header: 'Memo', render: (r) => <span className="hint">{r.memo || '—'}</span> },
  ];
  return (
    <DataPage
      title="Ledger"
      description="Every money movement, permanently recorded."
      guide={<PageGuide id="ledger" />}
      endpoint="/v1/admin/transactions"
      columns={columns}
      rowKey={(r) => r.id}
      searchPlaceholder="Transaction id"
      filters={[{ key: 'type', label: 'All types', options: ['SHIPMENT', 'COD_TRANSACTION', 'COD_REMITTANCE', 'SETTLEMENT', 'RETURN', 'CARRIER_PAYMENT'].map((v) => ({ value: v, label: human(v) })) }]}
      emptyTitle="No transactions"
      emptyHint="Ledger entries are posted as parcels are delivered and money moves."
    />
  );
}

export function Refunds() {
  const columns: Column<Record<string, string>>[] = [
    { key: 'at', header: 'Posted', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.posted_at)}</span> },
    { key: 'txn', header: 'Reversal', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.transaction_id}</span> },
    { key: 'orig', header: 'Reverses', render: (r) => <span className="mono hint" style={{ fontSize: 11 }}>{r.reverses}</span> },
    { key: 'amount', header: 'Amount', numeric: true, render: (r) => money(r.amount_minor) },
    { key: 'memo', header: 'Reason', render: (r) => <span className="hint">{r.memo || '—'}</span> },
  ];
  return (
    <DataPage
      title="Reversals"
      description="Money movements that were cancelled by a reversing entry."
      guide={<PageGuide id="reversals" />}
      endpoint="/v1/admin/refunds"
      columns={columns}
      rowKey={(r) => r.id}
      emptyTitle="No reversals"
      emptyHint="Nothing has been reversed."
    />
  );
}

export function Adjustments() {
  const columns: Column<Record<string, string | boolean>>[] = [
    { key: 'at', header: 'Created', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.created_at))}</span> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'dir', header: 'Direction', render: (r) => <Badge tone={r.direction === 'CREDIT' ? 'go' : 'bad'}>{human(String(r.direction))}</Badge> },
    { key: 'amount', header: 'Amount', numeric: true, render: (r) => money(String(r.amount_minor)) },
    { key: 'reason', header: 'Reason', render: (r) => <>{String(r.reason_code)}{r.note ? <div className="hint">{String(r.note)}</div> : null}</> },
    { key: 'approved', header: 'Approved', render: (r) => (r.approved ? <Badge tone="go">yes</Badge> : <Badge tone="warn">not approved</Badge>) },
  ];
  return (
    <DataPage
      title="Adjustments"
      description="Manual credits and debits against a seller. An unapproved adjustment moves no money — it is excluded from settlement entirely until a second person approves it."
      endpoint="/v1/admin/adjustments"
      columns={columns}
      rowKey={(r) => String(r.id)}
      emptyTitle="No adjustments"
      emptyHint="Manual corrections appear here."
    />
  );
}
