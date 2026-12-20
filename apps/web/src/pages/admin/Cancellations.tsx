import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, money, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Pager, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { human } from '../../components/human';

interface Row {
  id: string; status: string; reason: string; requested_at: string;
  decided_at: string | null; decision_note: string | null;
  tracking_number: string | null; shipment_status: string; shipment_status_label: string;
  booking_state: string; external_awb: string | null;
  seller: string; seller_id: number; seller_phone: string | null;
  recipient: string; destination: string; courier: string | null; cod_minor: string;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }

const TABS = [
  { value: 'REQUESTED', label: 'Open' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Refused' },
  { value: 'WITHDRAWN', label: 'Withdrawn' },
];

/**
 * Sellers asking us to stop a parcel before the courier takes it.
 *
 * The decision is a person's, not a rule's: a parcel that already carries a
 * carrier waybill has to be withdrawn at the carrier's end first, and only the
 * desk knows whether that call was made. The waybill column is here so that is
 * visible before anyone clicks Approve.
 */
export default function Cancellations() {
  const { can } = useAuth();
  const toast = useToast();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [status, setStatus] = useState('REQUESTED');
  const [page, setPage] = useState(1);
  const [approving, setApproving] = useState<Row | null>(null);
  const [rejecting, setRejecting] = useState<Row | null>(null);

  const load = useCallback(() => {
    api<Res>(`/v1/admin/cancellation-requests?status=${status}&page=${page}&per_page=25`).then(setRes).catch(setError);
  }, [status, page]);
  useEffect(load, [load]);

  const decide = async (row: Row, action: 'APPROVE' | 'REJECT', note: string, carrierNotCollected = false) => {
    setError(null);
    try {
      await api(`/v1/admin/cancellation-requests/${row.id}/decision`, { method: 'POST', body: { action, note, ...(carrierNotCollected ? { carrierNotCollected } : {}) } });
      toast.ok(action === 'APPROVE' ? 'Cancelled' : 'Request refused', row.tracking_number ?? '');
      load();
    } catch (e) {
      // The delivery company holds a waybill: cancelling with no charge needs
      // the desk to say it checked the parcel was never collected.
      if (e instanceof ApiError && e.code === 'CARRIER_HAS_WAYBILL' && !carrierNotCollected) {
        if (window.confirm(`${e.message}\n\nPress OK only if you checked with the delivery company and the parcel was NOT collected.`)) {
          await decide(row, action, note, true);
        }
        return;
      }
      setError(e);
    }
  };

  if (error && !res) return <Page title="Cancellation requests"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Cancellation requests"><Spinner /></Page>;

  const decidable = can('order.cancel');

  return (
    <Page title="Cancellation requests"
      description="Sellers asking us to stop a parcel before pickup. Approving runs the full cancellation — charges reversed, carrier told. Refusing leaves the parcel alone and sends the seller your reason.">
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      <div className="filters">
        <select style={{ maxWidth: 200 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          {TABS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Tracking number</th><th>Seller</th><th>Reason</th><th>Parcel</th>
              <th>Carrier waybill</th><th style={{ textAlign: 'right' }}>COD</th><th>Asked</th><th></th>
            </tr>
          </thead>
          <tbody>
            {!res.data.length ? (
              <tr><td colSpan={8} className="empty">Nothing here — no {TABS.find((t) => t.value === status)?.label.toLowerCase()} requests.</td></tr>
            ) : res.data.map((r) => (
              <tr key={r.id}>
                <td>{r.tracking_number
                  ? <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                  : <span className="hint">—</span>}</td>
                <td><Link to={`/admin/sellers/${r.seller_id}`}>{r.seller}</Link>
                  <div className="hint mono">{r.seller_phone ?? ''}</div></td>
                <td style={{ maxWidth: 260 }}>{r.reason}
                  {r.decision_note ? <div className="hint">answered: {r.decision_note}</div> : null}</td>
                <td><Badge tone="neutral">{r.shipment_status_label}</Badge>
                  <div className="hint">{r.recipient} · {r.destination}</div></td>
                <td>{r.external_awb
                  ? <span className="mono">{r.external_awb}</span>
                  : <span className="hint">none — nothing to withdraw</span>}</td>
                <td className="num">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                <td className="mono" style={{ fontSize: 12 }}>{when(r.requested_at)}</td>
                <td>{r.status === 'REQUESTED' && decidable ? (
                  <div className="row">
                    <button className="btn sm primary" onClick={() => setApproving(r)}>Approve</button>
                    <button className="btn sm" onClick={() => setRejecting(r)}>Refuse</button>
                  </div>
                ) : <Badge tone={r.status === 'APPROVED' ? 'ok' : 'neutral'}>{human(r.status)}</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Confirm
        open={Boolean(approving)} danger confirmLabel="Cancel the parcel"
        title={`Cancel ${approving?.tracking_number ?? ''}?`}
        body={approving?.external_awb
          ? `This parcel carries carrier waybill ${approving.external_awb}. Withdraw it with the carrier first — cancelling here does not do that for you.`
          : 'No carrier waybill has been issued, so nothing has to be withdrawn with the carrier.'}
        onCancel={() => setApproving(null)}
        onConfirm={async () => { const row = approving!; setApproving(null); await decide(row, 'APPROVE', ''); }}
      />
      <Confirm
        open={Boolean(rejecting)} requireReason confirmLabel="Refuse the request"
        title={`Refuse to cancel ${rejecting?.tracking_number ?? ''}?`}
        body="The seller sees your reason in their portal. Say what they should do instead."
        onCancel={() => setRejecting(null)}
        onConfirm={async (reason) => { const row = rejecting!; setRejecting(null); await decide(row, 'REJECT', reason); }}
      />

      <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total} onPage={setPage} />
    </Page>
  );
}
