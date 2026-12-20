import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, when } from '../../api';
import { useAuth } from '../../auth';
import { Tabs, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';

interface Failing { tracking_number: string; status: string; status_label: string; recipient: string; phone: string; address: string; attempts: number; reason: string | null; cod_minor: string; last_event_at: string }
interface Ret { id: string; tracking_number: string; origin: string; status: string; reason: string | null; fee_minor: string; fee_waived: boolean; requested_at: string; received_at: string | null }

export default function SellerReturns() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<{ needs_decision: Failing[]; returns: Ret[] }>('/v1/seller/returns');
  const [tab, setTab] = useState('decide');
  const [acting, setActing] = useState<{ row: Failing; action: 'REATTEMPT' | 'RETURN' } | null>(null);
  const [correcting, setCorrecting] = useState<Failing | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));

  if (error) return <Page title="Returns"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Returns"><Spinner /></Page>;
  const editable = can('return.manage');

  return (
    <Page title="Failed deliveries & returns" description="A failed attempt is not a lost sale. Fix the phone number or address and send it again — a return costs you the return fee and the customer.">
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
      <Tabs active={tab} onChange={setTab} tabs={[
        { key: 'decide', label: 'Needs your decision', badge: data.needs_decision.length },
        { key: 'returns', label: 'Returns', badge: data.returns.length },
      ]} />

      {tab === 'decide' ? (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Tracking number</th><th>Recipient</th><th>Address</th><th>What happened</th><th style={{ textAlign: 'right' }}>COD</th><th></th></tr></thead>
            <tbody>
              {data.needs_decision.length === 0 ? <tr><td colSpan={6} className="empty">Nothing waiting on you. Every parcel is moving or delivered.</td></tr>
                : data.needs_decision.map((r) => (
                  <tr key={r.tracking_number}>
                    <td><Link className="mono" to={`/seller/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                      <div><Badge tone={r.status === 'FAILED' ? 'bad' : 'warn'}>{r.status_label}</Badge></div></td>
                    <td>{r.recipient}<div className="hint mono">{r.phone}</div></td>
                    <td className="hint">{r.address}</td>
                    <td>{r.reason ?? <span className="hint">Carrier gave no reason</span>}<div className="hint">{r.attempts} attempt{r.attempts === 1 ? '' : 's'} · {when(r.last_event_at)}</div></td>
                    <td className="num">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                    <td>{editable ? (
                      <RowActions>
                        <button className="btn sm primary" onClick={() => setActing({ row: r, action: 'REATTEMPT' })}>Try again</button>
                        <button className="btn sm" onClick={() => setCorrecting(r)}>Fix address</button>
                        <button className="btn sm danger" onClick={() => setActing({ row: r, action: 'RETURN' })}>Return to me</button>
                      </RowActions>
                    ) : null}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Tracking number</th><th>Why</th><th>Reason</th><th style={{ textAlign: 'right' }}>Return fee</th><th>Status</th><th>Requested</th><th>Received</th></tr></thead>
            <tbody>
              {data.returns.length === 0 ? <tr><td colSpan={7} className="empty">No returns.</td></tr>
                : data.returns.map((r) => (
                  <tr key={r.id}>
                    <td><Link className="mono" to={`/seller/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                    <td className="hint">{r.origin.replace(/_/g, ' ').toLowerCase()}</td>
                    <td>{r.reason ?? '—'}</td>
                    <td className="num">{r.fee_waived ? <Badge tone="go">waived</Badge> : money(r.fee_minor)}</td>
                    <td><Badge tone={r.status === 'RECEIVED' ? 'go' : r.status === 'REJECTED' ? 'bad' : 'warn'}>{r.status.toLowerCase()}</Badge></td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(r.requested_at)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(r.received_at)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}

      <Confirm
        open={Boolean(acting)} danger={acting?.action === 'RETURN'} requireReason={acting?.action === 'REATTEMPT'}
        confirmWord={acting?.action === 'RETURN' ? 'RETURN' : undefined}
        title={acting?.action === 'RETURN' ? 'Send this parcel back to you?' : 'Ask the carrier to try again?'}
        body={acting?.action === 'RETURN'
          ? `${acting?.row.tracking_number}. The return fee is charged to your next settlement unless the carrier was at fault. The customer is not charged.`
          : `${acting?.row.tracking_number}. Tell the rider what to do differently — call first, a landmark, a better time.`}
        onCancel={() => setActing(null)}
        onConfirm={async (note) => {
          const { row, action } = acting!; setActing(null); setActionError(null);
          try { await api(`/v1/seller/returns/${row.tracking_number}/decision`, { method: 'POST', body: { action, note: note || undefined } }); reload(); } catch (e) { setActionError(e); }
        }}
      />

      <FormModal
        open={Boolean(correcting)}
        title={`Correct the address for ${correcting?.tracking_number ?? ''}`}
        description="The parcel goes back out for delivery with the new details. The label the rider carries is not reprinted — they get the update on their handset."
        fields={[
          { name: 'line1', label: 'Address', required: true },
          { name: 'cityId', label: 'City', type: 'select', options: cities, placeholder: 'Keep current city' },
          { name: 'phone', label: 'Recipient phone', hint: 'Most failed deliveries are a wrong number' },
          { name: 'note', label: 'Note for the rider', type: 'textarea' },
        ]}
        initial={correcting ? { line1: correcting.address.split(',')[0], phone: correcting.phone } : undefined}
        endpoint={`/v1/seller/returns/${correcting?.tracking_number}/decision`}
        transform={(v) => ({ action: 'CORRECT_ADDRESS', line1: v.line1, cityId: v.cityId ? Number(v.cityId) : undefined, phone: v.phone || undefined, note: v.note || undefined })}
        submitLabel="Update and redeliver"
        onClose={() => setCorrecting(null)} onSaved={reload}
      />
    </Page>
  );
}
