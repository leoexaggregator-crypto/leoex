import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, money, day, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Pager, Spinner, Stat } from '../../components/ui';
import { downloadCsv } from '../../components/csv';

interface Row { id: string; cycle: string; period_from: string; period_to: string; gross_minor: string; deductions_minor: string; adjustments_minor: string; net_minor: string; carry_forward_minor: string; status: string; paid_at: string | null; payment_reference: string | null; items: number }
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }
interface Detail extends Row { lines: { tracking_number: string | null; type: string; amount_minor: string; description: string | null }[] }

const TONE: Record<string, string> = { PENDING_APPROVAL: 'warn', APPROVED: 'info', PROCESSING: 'info', PAID: 'go', FAILED: 'bad' };

export default function SellerSettlements() {
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [page, setPage] = useState(1);
  useEffect(() => { api<Res>(`/v1/seller/settlements?page=${page}&per_page=25`).then(setRes).catch(setError); }, [page]);

  if (error) return <Page title="Settlements"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Settlements"><Spinner /></Page>;

  const paid = res.data.filter((r) => r.status === 'PAID');
  const pending = res.data.filter((r) => r.status !== 'PAID' && r.status !== 'FAILED');

  return (
    <Page title="Settlements" description="What we pay you, and when. A statement is frozen once approved — if something is wrong, a correction arrives as a separate line on the next one."
      actions={<button className="btn" disabled={!res.data.length} onClick={() => downloadCsv(res.data as unknown as Record<string, unknown>[], 'settlements')}>Export CSV</button>}>
      <div className="grid g3" style={{ marginBottom: 18 }}>
        <Stat label="Awaiting payment" hue="amber" value={money(String(pending.reduce((a, r) => a + BigInt(r.net_minor), 0n)))} sub={`${pending.length} statement${pending.length === 1 ? '' : 's'}`} />
        <Stat label="Paid on this page" hue="pine" value={money(String(paid.reduce((a, r) => a + BigInt(r.net_minor), 0n)))} sub={`${paid.length} paid`} />
        <Stat label="Last payment" hue="blue" value={paid[0] ? day(paid[0].paid_at) : '—'} sub={paid[0]?.payment_reference ?? undefined} />
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Period</th><th style={{ textAlign: 'right' }}>Gross</th><th style={{ textAlign: 'right' }}>Deductions</th><th style={{ textAlign: 'right' }}>Adjustments</th><th style={{ textAlign: 'right' }}>Net paid to you</th><th>Status</th><th>Paid</th><th></th></tr></thead>
          <tbody>
            {res.data.length === 0 ? <tr><td colSpan={8} className="empty">No statements yet. Your first one is generated after the first remitted COD parcel.</td></tr>
              : res.data.map((r) => (
                <tr key={r.id}>
                  <td><span className="mono" style={{ fontSize: 12 }}>{day(r.period_from)} – {day(r.period_to)}</span><div className="hint">{r.cycle.toLowerCase()} · {r.items} parcel{r.items === 1 ? '' : 's'}</div></td>
                  <td className="num">{money(r.gross_minor)}</td>
                  <td className="num">{money(r.deductions_minor)}</td>
                  <td className="num">{r.adjustments_minor === '0' ? '—' : money(r.adjustments_minor)}</td>
                  <td className="num"><strong>{money(r.net_minor)}</strong></td>
                  <td><Badge tone={TONE[r.status] ?? ''}>{r.status.replace(/_/g, ' ').toLowerCase()}</Badge></td>
                  <td className="mono" style={{ fontSize: 12 }}>{r.paid_at ? <>{when(r.paid_at)}<div className="hint">{r.payment_reference}</div></> : '—'}</td>
                  <td><Link className="btn sm" to={`/seller/settlements/${r.id}`}>Statement</Link></td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total} onPage={setPage} />
    </Page>
  );
}

export function SellerSettlementDetail() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Detail>(`/v1/seller/settlements/${id}`).then(setD).catch(setError); }, [id]);

  if (error) return <Page title="Statement"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Statement"><Spinner /></Page>;

  return (
    <Page title={`Statement ${day(d.period_from)} – ${day(d.period_to)}`} crumb={[{ label: 'Settlements', to: '/seller/settlements' }, { label: `#${d.id}` }]}
      actions={<>
        <button className="btn" onClick={() => downloadCsv(d.lines as unknown as Record<string, unknown>[], `statement-${d.id}`)}>Export lines</button>
        <button className="btn" onClick={() => window.print()}>Print</button>
      </>}>
      <div className="grid g4" style={{ marginBottom: 18 }}>
        <Stat label="Gross" value={money(d.gross_minor)} hue="blue" />
        <Stat label="Deductions" value={money(d.deductions_minor)} hue="rust" />
        <Stat label="Adjustments" value={money(d.adjustments_minor)} hue="violet" />
        <Stat label="Net paid to you" value={money(d.net_minor)} hue="pine" tone={d.status === 'PAID' ? 'good' : undefined}
          sub={d.status === 'PAID' ? `Paid ${day(d.paid_at)} · ${d.payment_reference}` : d.status.replace(/_/g, ' ').toLowerCase()} />
      </div>
      {/* A statement can net to zero because the period ran short, not because
          nothing happened. Saying so is the difference between "we paid you
          nothing" and "this rolls into the next one". */}
      {d.carry_forward_minor && d.carry_forward_minor !== '0' ? (
        <div className="note warn" style={{ marginBottom: 18 }}>
          <strong>{money(d.carry_forward_minor)} carried into your next statement.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            Charges and fees came to more than the cash collected in this period. Nothing is clawed back —
            the shortfall is settled against your next payout.
          </div>
        </div>
      ) : null}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Tracking number</th><th>Line</th><th>Description</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
          <tbody>
            {d.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.tracking_number ? <Link className="mono" to={`/seller/shipments/${l.tracking_number}`}>{l.tracking_number}</Link> : '—'}</td>
                <td><Badge>{l.type.replace(/_/g, ' ').toLowerCase()}</Badge></td>
                <td className="hint">{l.description ?? ''}</td>
                <td className="num" style={{ color: l.amount_minor.startsWith('-') ? 'var(--rust)' : undefined }}>{money(l.amount_minor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
