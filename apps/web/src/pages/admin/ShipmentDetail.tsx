import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, type Dims, dimsText, grams, money, statusTone, volumetricGrams, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { ReceiptActions } from '../../components/ReceiptActions';
import { FormModal, useOptions } from '../../components/Form';
import { useToast } from '../../components/Toast';
import { Stepper } from '../../components/Stepper';
import { StatusPhotos } from '../../components/StatusPhotos';
import { openPrintable } from '../../components/printable';
import { human } from '../../components/human';

interface Detail {
  tracking_number: string; status: string; status_label: string;
  booking_state: string; booking_error: string | null;
  cancel_request: { id: string; status: string; reason: string; requested_at: string; decision_note: string | null } | null;
  created_at: string; eta_at: string | null; delivered_at: string | null; attempts: number;
  parcel: {
    weight_grams: number; pieces: number; cod_minor: string; is_fragile: boolean;
    dimensions_cm: Dims | null; declared_value_minor: string;
  };
  seller: { id: number; name: string; phone: string; branch: string | null; reference: string | null };
  recipient: { name: string; phone: string; address: string };
  customer: { id: string; name: string; phone: string; nic: string | null; address: string | null } | null;
  courier: { id: number; name: string; integration: string; service?: string } | null;
  external_refs: { type: string; awb: string; active: boolean }[];
  charges: { type: string; amount_minor: string; payer: string; payee: string; description: string | null; rule_id: string | null }[];
  cod: { expected_minor: string; collected_minor: string; status: string } | null;
  manual_task: { status: string; sla_due_at: string | null } | null;
  timeline: { id: string; status: string; label: string; description: string | null; location: string | null; at: string; source: string; photos: StatusPhoto[]; superseded_at: string | null }[];
}

interface StatusPhoto { id: string; url: string; taken_at: string }

/** The API's own limit per status; more than this is refused there. */
const MAX_STATUS_PHOTOS = 6;

const SETTABLE = [
  'PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY',
  'DELIVERY_ATTEMPTED', 'DELIVERED', 'FAILED', 'RETURNING', 'RETURNED',
];

export default function AdminShipmentDetail() {
  const { trackingNumber } = useParams();
  const { can, me } = useAuth();
  const superAdmin = !!me?.roles.includes('super_admin');
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [location, setLocation] = useState('');
  const [force, setForce] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoBusy, setPhotoBusy] = useState<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [fixing, setFixing] = useState<{ id: string; was: string; status: string; note: string; location: string } | null>(null);
  const [awb, setAwb] = useState('');
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sendingToCarrier, setSendingToCarrier] = useState(false);
  const [rebooking, setRebooking] = useState(false);
  const [rebookOptions, setRebookOptions] = useState<{ options: { service_id: number; courier_name: string; service_name: string; customer_charge_minor: string; breakdown: { courier_cost_minor: string } }[]; excluded: { courierName: string; reason: string }[] } | null>(null);
  const [rebookService, setRebookService] = useState('');
  const [rebookReason, setRebookReason] = useState('');
  const toast = useToast();

  const openLabel = () => {
    const w = window.open('', '_blank');
    api<string>(`/v1/admin/shipments/${trackingNumber}/label`, { raw: true })
      .then((html) => { openPrintable(w, html, { autoPrint: false }); })
      .catch((e) => { if (w) w.close(); setError(e); });
  };
  const openRebook = async () => {
    setRebooking(true); setRebookOptions(null); setRebookService(''); setRebookReason('');
    try { setRebookOptions(await api(`/v1/admin/shipments/${trackingNumber}/rebook-options`)); } catch (e) { setError(e); setRebooking(false); }
  };
  /**
   * Hands this one parcel to the carrier's API now.
   *
   * The automatic retries stop after five attempts, so a parcel that failed
   * while an API was misconfigured needs asking again once it is fixed. The
   * endpoint clears the attempt counter for exactly that reason.
   */
  const sendToCarrier = async () => {
    setSendingToCarrier(true); setError(null);
    try {
      const r = await api<{ outcome: string; awb?: string; reason?: string }>(
        `/v1/admin/shipments/${trackingNumber}/book`, { method: 'POST', body: {} },
      );
      // Not booked is not an error: the parcel keeps its tracking number and
      // its place in the manual queue. The carrier's own words are what to act
      // on, so they are shown rather than a generic failure.
      if (r.outcome === 'BOOKED') toast.ok('Booked with the carrier', r.awb ? `Waybill ${r.awb}` : undefined);
      else toast.err(`Not booked — ${r.outcome.toLowerCase()}`, r.reason ?? undefined);
      load();
    } catch (e) { setError(e); } finally { setSendingToCarrier(false); }
  };

  const rebook = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api<{ courier: string; service: string }>(`/v1/admin/shipments/${trackingNumber}/rebook`, { method: 'POST', body: { courierServiceId: Number(rebookService), reason: rebookReason } });
      toast.ok('Rebooked', `${r.courier} · ${r.service}`); setRebooking(false); load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));

  const load = useCallback(() => api<Detail>(`/v1/admin/shipments/${trackingNumber}`)
    .then((r) => { setD(r); return r; })
    .catch((e) => { setError(e); return null; }), [trackingNumber]);

  /** Sends photos to one status on the timeline, one at a time so a refusal names its file. */
  const uploadPhotos = async (eventId: string, files: File[]) => {
    let sent = 0;
    for (const f of files) {
      const body = new FormData();
      body.append('event_id', eventId);
      body.append('file', f);
      try { await api(`/v1/admin/shipments/${trackingNumber}/status-photos`, { method: 'POST', body }); sent += 1; }
      catch (e) { toast.err(`${f.name} was not added`, (e as Error)?.message); }
    }
    return sent;
  };

  const addPhotosTo = async (eventId: string, files: File[]) => {
    if (files.length === 0) return;
    setPhotoBusy(eventId);
    const sent = await uploadPhotos(eventId, files);
    if (sent) toast.ok(sent === 1 ? 'Photo added' : `${sent} photos added`);
    await load();
    setPhotoBusy(null);
  };

  useEffect(() => { void load(); }, [load]);

  const pushStatus = async () => {
    if (!status) return;
    setBusy(true); setError(null);
    try {
      const r = await api<{ applied: string; reason: string | null }>(`/v1/admin/shipments/${trackingNumber}/status`, {
        method: 'POST',
        body: { status, note: note || undefined, location: location || undefined, force },
      });
      // Only recorded on the timeline, not applied — say so instead of
      // letting the operator believe the parcel moved.
      if (r.applied === 'RECORD_ONLY') toast.err('Recorded on the timeline only — status not changed', r.reason ?? undefined);
      const fresh = await load();
      // The photos belong to the status just written: the newest one on the
      // timeline that an operator set to this status.
      const mine = fresh?.timeline.find((e) => e.source === 'MANUAL' && e.status === status);
      if (photos.length && mine) {
        const sent = await uploadPhotos(mine.id, photos);
        if (sent) { toast.ok(sent === 1 ? 'Photo added' : `${sent} photos added`); await load(); }
      }
      setStatus(''); setNote(''); setLocation(''); setForce(false); setPhotos([]);
      if (photoInput.current) photoInput.current.value = '';
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  /** Saves a correction to a status that was entered wrongly. */
  const saveFix = async () => {
    if (!fixing) return;
    setBusy(true); setError(null);
    try {
      const r = await api<{ mode: 'TEXT' | 'HISTORY' | 'CURRENT' }>(`/v1/admin/shipments/${trackingNumber}/events/${fixing.id}/correct`, {
        method: 'POST',
        body: { status: fixing.status, note: fixing.note.trim() || undefined, location: fixing.location.trim() || undefined },
      });
      toast.ok('Status corrected', r.mode === 'CURRENT' ? 'The parcel is now at the corrected status.'
        : r.mode === 'HISTORY' ? 'The history was fixed; the parcel stays at its current status.' : undefined);
      setFixing(null);
      await load();
    } catch (e) { setError(e); setFixing(null); } finally { setBusy(false); }
  };

  const saveAwb = async () => {
    if (!awb.trim()) return;
    setBusy(true); setError(null);
    try {
      await api(`/v1/admin/shipments/${trackingNumber}/awb`, { method: 'POST', body: { awb: awb.trim() } });
      setAwb(''); load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (error && !d) return <Page title="Shipment"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Shipment"><Spinner /></Page>;

  const activeAwb = d.external_refs.find((r) => r.type === 'AWB' && r.active);
  const terminal = ['DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED'].includes(d.status);
  const dispatched = !['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'].includes(d.status);

  return (
    <Page title={d.tracking_number} crumb={[{ label: 'Shipments', to: '/admin/shipments' }, { label: d.tracking_number }]}
      actions={
        <>
          <a className="btn" href={`/track/${d.tracking_number}`} target="_blank" rel="noreferrer">Customer view</a>
          {can('label.print') ? <button className="btn" onClick={openLabel}>Print label</button> : null}
          <ReceiptActions base="/v1/admin/shipments" trackingNumber={d.tracking_number} onError={setError} />
          {can('order.update') && !dispatched ? <button className="btn" onClick={() => setEditing(true)}>Edit</button> : null}
          {/* Only when the carrier has not issued a waybill yet: re-sending a
              parcel the carrier already accepted would book it twice. */}
          {can('shipment.assign_awb') && d.booking_state !== 'BOOKED' && !terminal ? (
            <button className="btn" disabled={sendingToCarrier} onClick={() => void sendToCarrier()}>
              {sendingToCarrier ? <Spinner /> : `Send to ${d.courier ?? 'the carrier'}`}
            </button>
          ) : null}
          {can('shipment.rebook') && !dispatched && !terminal ? <button className="btn" onClick={openRebook}>Change carrier</button> : null}
          {can('order.cancel') && !terminal ? <button className="btn danger" onClick={() => setCancelling(true)}>Cancel shipment</button> : null}
        </>
      }>
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      <div className="card" style={{ marginBottom: 16 }}>
        <Stepper status={d.status} events={d.timeline.filter((e) => !e.superseded_at).map((e) => ({ status: e.status, at: e.at }))} />
      </div>

      {d.cancel_request?.status === 'REQUESTED' ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>The seller has asked us to cancel this parcel.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            “{d.cancel_request.reason}” · asked {when(d.cancel_request.requested_at)}.{' '}
            <Link to="/admin/cancellations">Approve or refuse it</Link> — approving reverses the charges and tells the carrier.
          </div>
        </div>
      ) : null}

      {d.manual_task ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>Manual carrier — this parcel needs booking by hand.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            Task {human(d.manual_task.status)}
            {d.manual_task.sla_due_at ? ` · due ${when(d.manual_task.sla_due_at)}` : ''}.
            Book with the carrier, then record their AWB below.
          </div>
        </div>
      ) : null}

      <div className="grid g2">
        <div className="card">
          <h3>Shipment</h3>
          <div className="row" style={{ marginBottom: 10 }}>
            <Badge tone={statusTone(d.status)}>{d.status_label}</Badge>
            <Badge tone={d.booking_state === 'BOOKED' ? 'go' : 'warn'}>{human(d.booking_state)}</Badge>
            {d.attempts > 0 ? <Badge tone="warn">{d.attempts} attempts</Badge> : null}
            {d.parcel.is_fragile ? <Badge tone="bad">fragile</Badge> : null}
          </div>
          <dl className="kv">
            <dt>Created</dt><dd>{when(d.created_at)}</dd>
            <dt>Expected</dt><dd>{when(d.eta_at)}</dd>
            {d.delivered_at ? <><dt>Delivered</dt><dd>{when(d.delivered_at)}</dd></> : null}
            <dt>Parcel</dt><dd>{grams(d.parcel.weight_grams)} · {d.parcel.pieces} pc</dd>
            <dt>Size</dt>
            <dd>{d.parcel.dimensions_cm
              ? <>{dimsText(d.parcel.dimensions_cm)}
                <div className="hint">{volumetricGrams(d.parcel.dimensions_cm)
                  ? `volumetric ${grams(volumetricGrams(d.parcel.dimensions_cm))}`
                  : 'one side was not entered at booking'}</div></>
              : <span className="hint">not measured</span>}</dd>
            <dt>Declared value</dt>
            <dd>{d.parcel.declared_value_minor === '0'
              ? <span className="hint">not declared</span>
              : money(d.parcel.declared_value_minor)}</dd>
            <dt>COD</dt><dd>{d.parcel.cod_minor === '0' ? 'Prepaid' : money(d.parcel.cod_minor)}</dd>
            <dt>Carrier</dt>
            <dd>{d.courier ? `${d.courier.name} (${d.courier.integration})` : 'Not assigned'}</dd>
            <dt>Carrier AWB</dt>
            <dd className="mono">{activeAwb?.awb ?? <span className="hint">not recorded</span>}</dd>
          </dl>
        </div>

        <div className="card">
          <h3>Parties</h3>
          <dl className="kv">
            <dt>Seller</dt><dd>{d.seller.name}<div className="hint mono">{d.seller.phone}</div></dd>
            <dt>Branch</dt><dd>{d.seller.branch ?? '—'}</dd>
            <dt>Their ref</dt><dd className="mono">{d.seller.reference ?? '—'}</dd>
            <dt>Customer</dt><dd>{d.customer
              ? <Link to={`/admin/customers/${d.customer.id}`}>{d.customer.name}<div className="hint mono">{d.customer.phone}</div></Link>
              : <span className="hint">Not recorded</span>}</dd>
            <dt>Recipient</dt><dd>{d.recipient.name}<div className="hint mono">{d.recipient.phone}</div></dd>
            <dt>Address</dt><dd>{d.recipient.address}</dd>
          </dl>
        </div>
      </div>

      {can('shipment.status.update') || can('shipment.assign_awb') ? (
        <div className="grid g2 mt">
          {can('shipment.status.update') && d.status === 'CANCELLED' && !superAdmin ? (
            <div className="card">
              <h3>Update status</h3>
              <p className="hint">This parcel is cancelled. Only a super admin can reopen it and change its status.</p>
            </div>
          ) : can('shipment.status.update') ? (
            <div className="card">
              <h3>{d.status === 'CANCELLED' ? 'Reopen and change status' : 'Update status'}</h3>
              {d.status === 'CANCELLED' ? (
                <p className="note" style={{ marginBottom: 12 }}>
                  This parcel is cancelled. As super admin you can bring it back: the order reopens, its delivery
                  charges stand again and its COD is expected again. Recorded in the audit log against your name.
                </p>
              ) : null}
              <label className="f"><span>New status</span>
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">Choose…</option>
                  {SETTABLE.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
                </select>
              </label>
              <div className="row">
                <label className="f" style={{ flex: 1, minWidth: 130 }}><span>Location</span>
                  <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Kandy hub" />
                </label>
                <label className="f" style={{ flex: 2, minWidth: 160 }}><span>Note</span>
                  <input value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
              </div>
              <label className="f"><span>Photos <span className="hint" style={{ fontWeight: 400 }}>optional — delivery proof, up to {MAX_STATUS_PHOTOS}</span></span>
                <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" multiple
                  onChange={(e) => setPhotos(Array.from(e.target.files ?? []).slice(0, MAX_STATUS_PHOTOS))} />
              </label>
              {d.status === 'CANCELLED' ? null : <>
              <label className="row" style={{ gap: 7, fontSize: 12.5, marginBottom: 10 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={force}
                  onChange={(e) => setForce(e.target.checked)} />
                Force an out-of-sequence transition
              </label>
              <p className="hint" style={{ marginBottom: 10 }}>
                Forcing is permitted and always recorded in the audit log against your name.
              </p>
              </>}
              <button className="btn primary" onClick={pushStatus} disabled={!status || busy}>
                {busy ? <Spinner /> : d.status === 'CANCELLED' ? 'Reopen & apply' : 'Apply'}
              </button>
            </div>
          ) : null}

          {can('shipment.assign_awb') ? (
            <div className="card">
              <h3>{activeAwb ? 'Carrier waybill' : 'Record carrier waybill'}</h3>
              <p className="hint" style={{ marginBottom: 10 }}>
                Our tracking number never changes. The carrier's own waybill — Daraz's, or any third
                party's — is stored alongside it, is never shown to the customer, and is what lets the
                seller print their label. Re-record it if the carrier reissues or you mistyped it.
              </p>
              {activeAwb ? (
                <p className="hint" style={{ marginBottom: 10 }}>
                  Recorded now: <strong className="mono">{activeAwb.awb}</strong>
                </p>
              ) : null}
              <label className="f"><span>{activeAwb ? 'Replace with' : 'Carrier AWB'}</span>
                <input value={awb} onChange={(e) => setAwb(e.target.value)} className="mono"
                  placeholder={activeAwb ? activeAwb.awb : 'e.g. DEX123456789'} />
              </label>
              <button className="btn" onClick={saveAwb} disabled={!awb.trim() || busy}>
                {busy ? <Spinner /> : activeAwb ? 'Replace waybill' : 'Save waybill'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="grid g2 mt">
        <div className="card">
          <h3>Charge lines <span className="hint" style={{ fontWeight: 400 }}>frozen at confirmation</span></h3>
          <div className="tablewrap" style={{ border: 0 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>Type</th><th>Flow</th><th style={{ textAlign: 'right' }}>Amount</th><th>Rule</th></tr></thead>
              <tbody>
                {d.charges.map((c, i) => (
                  <tr key={i}>
                    <td>{human(c.type)}</td>
                    <td className="hint">{human(c.payer)} → {human(c.payee)}</td>
                    <td className="num">{money(c.amount_minor)}</td>
                    <td className="mono hint">{c.rule_id ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.cod ? (
            <p className="hint" style={{ marginTop: 8 }}>
              COD {money(d.cod.expected_minor)} expected · collected {money(d.cod.collected_minor)} · {human(d.cod.status)}
            </p>
          ) : null}
        </div>

        <div className="card">
          <h3>Timeline</h3>
          <ol className="tl">
            {d.timeline.map((e) => (
              <li key={e.id} className={e.superseded_at ? 'tl-void' : undefined}>
                <div className="t">{e.label}
                  {e.superseded_at ? <span className="hint" style={{ fontWeight: 400 }}> · entered by mistake, corrected {when(e.superseded_at)}</span> : null}
                  {can('shipment.status.update') && !e.superseded_at && SETTABLE.includes(e.status) && d.status !== 'CANCELLED' ? (
                    <button type="button" className="tl-add" style={{ marginLeft: 8, marginTop: 0, border: 0, background: 'none', padding: 0 }}
                      onClick={() => setFixing({ id: e.id, was: e.status, status: e.status, note: e.description ?? '', location: e.location ?? '' })}>Edit</button>
                  ) : null}
                </div>
                {e.description ? <div className="d">{e.description}</div> : null}
                <div className="w">{when(e.at)}{e.location ? ` · ${e.location}` : ''} · {human(e.source)}</div>
                <StatusPhotos photos={e.photos} />
                {can('shipment.status.update') && !e.superseded_at && e.photos.length < MAX_STATUS_PHOTOS ? (
                  <label className="tl-add">
                    {photoBusy === e.id ? <Spinner /> : e.photos.length ? '+ Add another photo' : '+ Add photos'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={photoBusy !== null}
                      onChange={(ev) => {
                        const files = Array.from(ev.target.files ?? []).slice(0, MAX_STATUS_PHOTOS - e.photos.length);
                        ev.target.value = '';
                        void addPhotosTo(e.id, files);
                      }} />
                  </label>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      </div>

      <FormModal
        open={editing}
        title="Edit shipment"
        description="Allowed until pickup. After that the carrier is carrying the parcel to the address on the label, and changing our record would make the two disagree."
        fields={[
          { name: 'recipientName', label: 'Recipient name', required: true, half: true },
          { name: 'recipientPhone', label: 'Recipient phone', required: true, half: true },
          { name: 'line1', label: 'Address', required: true },
          { name: 'cityId', label: 'City', type: 'select', required: true, options: cities },
          { name: 'postalCode', label: 'Postal code', half: true },
          { name: 'weightGrams', label: 'Weight (grams)', type: 'number', half: true, min: 1 },
          { name: 'isFragile', label: 'Fragile', type: 'checkbox' },
          { name: 'handlingNotes', label: 'Handling notes', type: 'textarea' },
        ]}
        initial={{
          recipientName: d.recipient.name, recipientPhone: d.recipient.phone,
          line1: d.recipient.address.split(',')[0], weightGrams: d.parcel.weight_grams,
          isFragile: d.parcel.is_fragile,
        }}
        endpoint={`/v1/admin/shipments/${trackingNumber}`} method="PATCH"
        transform={(v) => ({
          recipientName: v.recipientName, recipientPhone: v.recipientPhone, line1: v.line1,
          cityId: Number(v.cityId), postalCode: v.postalCode || undefined,
          weightGrams: v.weightGrams ? Number(v.weightGrams) : undefined,
          isFragile: v.isFragile === 'true', handlingNotes: v.handlingNotes || undefined,
        })}
        onClose={() => setEditing(false)}
        onSaved={() => { load(); toast.ok('Label needs reprinting', 'The previous version is retained.'); }}
      />

      {fixing ? (
        <div className="modal-bg" role="dialog" aria-modal="true" onClick={() => setFixing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Edit status</h3>
            <p className="desc">For a status that was entered wrongly. The wrong entry stays on this timeline struck out, is hidden from the seller and the customer, and the change is recorded in the audit log against your name.</p>
            <label className="f"><span>Correct status</span>
              <select value={fixing.status} onChange={(e) => setFixing({ ...fixing, status: e.target.value })}>
                {SETTABLE.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
              </select>
            </label>
            <label className="f"><span>Location</span>
              <input value={fixing.location} onChange={(e) => setFixing({ ...fixing, location: e.target.value })} />
            </label>
            <label className="f"><span>Note</span>
              <textarea rows={3} value={fixing.note} onChange={(e) => setFixing({ ...fixing, note: e.target.value })} />
            </label>
            {fixing.status !== fixing.was && (fixing.was === 'DELIVERED' || fixing.status === 'DELIVERED') && d.parcel.cod_minor !== '0' ? (
              <div className="note warn" style={{ marginBottom: 12 }}>
                {fixing.was === 'DELIVERED'
                  ? 'This parcel will stop counting as delivered: the COD collection is taken back from the seller’s balance.'
                  : 'This parcel will count as delivered: the COD is recorded as collected for the seller.'}
              </div>
            ) : null}
            <div className="foot">
              <button className="btn" onClick={() => setFixing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={saveFix}>{busy ? <Spinner /> : 'Save correction'}</button>
            </div>
          </div>
        </div>
      ) : null}

      {rebooking ? (
        <div className="modal-bg" role="dialog" aria-modal="true" onClick={() => setRebooking(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Change carrier</h3>
            <p className="desc">Our tracking number stays the same. The old carrier cost is reversed and a fresh one posted from today's rates — the customer's price does not change.</p>
            {!rebookOptions ? <Spinner /> : rebookOptions.options.length === 0 ? (
              <div className="note warn"><strong>No other carrier can take this parcel.</strong>
                <ul style={{ margin: '6px 0 0 16px', fontSize: 12.5 }}>{rebookOptions.excluded.map((x, i) => <li key={i}>{x.courierName}: {x.reason}</li>)}</ul></div>
            ) : (
              <div className="stack" style={{ gap: 8, marginBottom: 12 }}>
                {rebookOptions.options.map((o) => (
                  <button type="button" key={o.service_id} className={`opt ${rebookService === String(o.service_id) ? 'sel' : ''}`} onClick={() => setRebookService(String(o.service_id))}>
                    <div className="spread"><div><strong>{o.courier_name}</strong><div className="hint">{o.service_name}</div></div>
                      <div className="hint">carrier cost <strong className="mono">{money(o.breakdown.courier_cost_minor)}</strong></div></div>
                  </button>
                ))}
              </div>
            )}
            <label className="f"><span>Reason — recorded in the audit log</span>
              <textarea rows={2} value={rebookReason} onChange={(e) => setRebookReason(e.target.value)} placeholder="Carrier declined the route / no rider available today" />
            </label>
            <div className="foot">
              <button className="btn" onClick={() => setRebooking(false)}>Cancel</button>
              <button className="btn primary" disabled={!rebookService || rebookReason.trim().length < 3 || busy} onClick={rebook}>{busy ? <Spinner /> : 'Rebook'}</button>
            </div>
          </div>
        </div>
      ) : null}

      <Confirm
        open={cancelling} danger
        title={`Cancel ${d.tracking_number}?`}
        body={dispatched
          ? 'This parcel has already been collected. The outbound charge stands and a return leg may apply. The tracking number is never reused.'
          : 'Not yet collected, so no delivery charge applies. The tracking number is never reused.'}
        confirmWord="CANCEL" requireReason confirmLabel="Cancel shipment"
        onCancel={() => setCancelling(false)}
        onConfirm={async (reason) => {
          setCancelling(false); setError(null);
          const cancel = (carrierNotCollected: boolean) => api<{ charges: string }>(`/v1/admin/shipments/${trackingNumber}/cancel`, { method: 'POST', body: { reason, ...(carrierNotCollected ? { carrierNotCollected } : {}) } });
          try {
            let r: { charges: string };
            try { r = await cancel(false); } catch (e) {
              // The delivery company holds a waybill: a no-charge cancel needs the desk to say it checked.
              if (!(e instanceof ApiError && e.code === 'CARRIER_HAS_WAYBILL')) throw e;
              if (!window.confirm(`${e.message}\n\nPress OK only if you checked with the delivery company and the parcel was NOT collected.`)) return;
              r = await cancel(true);
            }
            toast.ok('Shipment cancelled', r.charges); load();
          } catch (e) { setError(e); }
        }}
      />
    </Page>
  );
}
