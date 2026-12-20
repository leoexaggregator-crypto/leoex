import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, type Dims, dimsText, grams, money, statusTone, volumetricGrams, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { Stepper } from '../../components/Stepper';
import { StatusPhotos } from '../../components/StatusPhotos';
import { ReceiptActions } from '../../components/ReceiptActions';
import { openPrintable } from '../../components/printable';

interface Detail {
  tracking_number: string; status: string; status_label: string; booking_state: string;
  created_at: string; eta_at: string | null; delivered_at: string | null; attempts: number;
  courier: string | null; service: string | null; external_awb: string | null;
  label_ready: boolean; label_pending_reason: string | null;
  cancel_request: { id: string; status: string; reason: string; requested_at: string; decided_at: string | null; decision_note: string | null } | null;
  recipient: { name: string; phone: string; address: string };
  customer: { id: string; name: string; phone: string; nic: string | null; address: string | null } | null;
  parcel: {
    weight_grams: number; pieces: number; cod_minor: string; is_fragile?: boolean;
    dimensions_cm?: Dims | null; declared_value_minor?: string;
  };
  delivery_payer: 'SENDER' | 'RECIPIENT' | null;
  charges: { type: string; amount_minor: string; payer: string; payee: string; description: string | null }[];
  cod: { expected_minor: string; status: string } | null;
  timeline: { status: string; label: string; description: string | null; location: string | null; at: string; photos?: { id: string; url: string }[] }[];
}

export default function SellerShipmentDetail() {
  const { trackingNumber } = useParams();
  const [params] = useSearchParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cancelling, setCancelling] = useState(false);
  const toast = useToast();

  const load = () => api<Detail>(`/v1/seller/shipments/${trackingNumber}`).then(setD).catch(setError);
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [trackingNumber]);

  const withdraw = async () => {
    setError(null);
    try { await api(`/v1/seller/shipments/${trackingNumber}/cancel-request/withdraw`, { method: 'POST', body: {} }); toast.ok('Request withdrawn', trackingNumber ?? ''); await load(); }
    catch (e) { setError(e); }
  };

  const openLabel = () => {
    // Opened through the API so the label is rendered server side and the
    // print is identical everywhere.
    const w = window.open('', '_blank');
    api<string>(`/v1/seller/shipments/${trackingNumber}/label`, { raw: true })
      .then((html) => { openPrintable(w, html, { autoPrint: false }); })
      .catch((e) => { if (w) w.close(); setError(e); });
  };

  if (error && !d) return <Page title="Shipment"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Shipment"><Spinner /></Page>;
  const cancellable = ['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'].includes(d.status);
  const failing = ['DELIVERY_ATTEMPTED', 'FAILED'].includes(d.status);
  const cancelPending = d.cancel_request?.status === 'REQUESTED';

  return (
    <Page
      title={d.tracking_number}
      crumb={[{ label: 'Shipments', to: '/seller/shipments' }, { label: d.tracking_number }]}
      actions={
        <div className="row">
          <button className="btn" onClick={openLabel} disabled={!d.label_ready}
            title={d.label_ready ? undefined : d.label_pending_reason ?? ''}>Print label</button>
          <ReceiptActions base="/v1/seller/shipments" trackingNumber={d.tracking_number} onError={setError} />
          <Link className="btn" to={`/track/${d.tracking_number}`} target="_blank">Customer view</Link>
          <Link className="btn" to={`/seller/support?tracking=${d.tracking_number}`}>Report a problem</Link>
          {failing ? <Link className="btn primary" to="/seller/returns">Decide what happens next</Link> : null}
          {cancellable && !cancelPending ? <button className="btn danger" onClick={() => setCancelling(true)}>Request cancellation</button> : null}
          {cancelPending ? <button className="btn" onClick={withdraw}>Withdraw request</button> : null}
        </div>
      }
    >
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}
      <Confirm
        open={cancelling} requireReason confirmLabel="Send request"
        title={`Ask us to cancel ${d.tracking_number}?`}
        body="Our team confirms it with the courier and answers you here. Nothing is charged if the cancellation is approved before pickup."
        onCancel={() => setCancelling(false)}
        onConfirm={async (reason) => {
          setCancelling(false); setError(null);
          try { await api(`/v1/seller/shipments/${trackingNumber}/cancel-request`, { method: 'POST', body: { reason } }); toast.ok('Cancellation requested', d.tracking_number); await load(); }
          catch (e) { setError(e); }
        }}
      />
      {!d.label_ready ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>The label is not printable yet.</strong> {d.label_pending_reason}
        </div>
      ) : null}
      {cancelPending ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>Cancellation requested.</strong> “{d.cancel_request?.reason}” — our team is confirming it with the courier. Hold the parcel until you hear back.
        </div>
      ) : null}
      {d.cancel_request?.status === 'REJECTED' ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>Cancellation refused.</strong> {d.cancel_request.decision_note ?? 'The parcel is already with the courier.'}
        </div>
      ) : null}
      {params.get('created') ? (
        <div className="note" style={{ marginBottom: 16 }}>
          <strong>Booked.</strong> Give the parcel this tracking number —{' '}
          <span className="mono">{d.tracking_number}</span> — on the label and in any message to the customer.
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: 14 }}>
        <Stepper status={d.status} events={d.timeline.map((e) => ({ status: e.status, at: e.at }))} />
      </div>

      <div className="grid g2">
        <div className="card">
          <h3>Status</h3>
          <div className="row" style={{ marginBottom: 10 }}>
            <Badge tone={statusTone(d.status)}>{d.status_label}</Badge>
            {d.booking_state !== 'BOOKED' ? <Badge tone="warn">Booking {d.booking_state.toLowerCase()}</Badge> : null}
            {d.attempts > 0 ? <Badge tone="warn">{d.attempts} attempt{d.attempts === 1 ? '' : 's'}</Badge> : null}
          </div>
          <dl className="kv">
            <dt>Created</dt><dd>{when(d.created_at)}</dd>
            <dt>Expected</dt><dd>{when(d.eta_at)}</dd>
            {d.delivered_at ? <><dt>Delivered</dt><dd>{when(d.delivered_at)}</dd></> : null}
            <dt>Carrier</dt><dd>{d.courier ?? 'Not yet assigned'}{d.service ? ` · ${d.service}` : ''}</dd>
            {d.external_awb ? <><dt>Carrier AWB</dt><dd className="mono">{d.external_awb}</dd></> : null}
          </dl>
        </div>

        <div className="card">
          <h3>Recipient</h3>
          <dl className="kv">
            <dt>Name</dt><dd>{d.recipient.name}</dd>
            <dt>Phone</dt><dd className="mono">{d.recipient.phone}</dd>
            <dt>Address</dt><dd>{d.recipient.address}</dd>
            <dt>Customer</dt><dd>{d.customer
              ? <>{d.customer.name}<div className="hint mono">{d.customer.phone}</div></>
              : <span className="hint">Not recorded</span>}</dd>
            <dt>Parcel</dt><dd>{grams(d.parcel.weight_grams)} · {d.parcel.pieces} piece{d.parcel.pieces === 1 ? '' : 's'}{d.parcel.is_fragile ? ' · fragile' : ''}</dd>
            <dt>Size</dt>
            <dd>{d.parcel.dimensions_cm
              ? <>{dimsText(d.parcel.dimensions_cm)}
                {volumetricGrams(d.parcel.dimensions_cm)
                  ? <div className="hint">volumetric {grams(volumetricGrams(d.parcel.dimensions_cm))}</div>
                  : null}</>
              : <span className="hint">Not measured</span>}</dd>
            <dt>Declared value</dt>
            <dd>{!d.parcel.declared_value_minor || d.parcel.declared_value_minor === '0'
              ? <span className="hint">Not declared</span>
              : money(d.parcel.declared_value_minor)}</dd>
            <dt>Rider collects</dt><dd>{d.parcel.cod_minor === '0' ? 'Nothing at the door' : money(d.parcel.cod_minor)}</dd>
            {d.delivery_payer ? (
              <>
                <dt>Delivery paid by</dt>
                <dd>{d.delivery_payer === 'SENDER' ? 'Sender, at your counter' : 'Receiver, at the door'}</dd>
              </>
            ) : null}
          </dl>
        </div>
      </div>

      <div className="grid g2 mt">
        <div className="card">
          <h3>Charges</h3>
          <div className="tablewrap" style={{ border: 0 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>Charge</th><th>Who pays</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
              <tbody>
                {d.charges.map((c, i) => (
                  <tr key={i}>
                    <td>{c.description ?? c.type.replace(/_/g, ' ').toLowerCase()}</td>
                    <td><span className="hint">{c.payer.toLowerCase()}</span></td>
                    <td className="num">{money(c.amount_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            These were fixed when you confirmed the order. A later price change cannot alter them.
          </p>
        </div>

        <div className="card">
          <h3>Timeline</h3>
          {d.timeline.length === 0 ? (
            <p className="hint">No movement recorded yet.</p>
          ) : (
            <ol className="tl">
              {d.timeline.map((e, i) => (
                <li key={i}>
                  <div className="t">{e.label}</div>
                  {e.description ? <div className="d">{e.description}</div> : null}
                  <div className="w">{when(e.at)}{e.location ? ` · ${e.location}` : ''}</div>
                  <StatusPhotos photos={e.photos} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Page>
  );
}
