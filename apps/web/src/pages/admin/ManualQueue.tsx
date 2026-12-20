import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, grams, money, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Pager, Spinner } from '../../components/ui';
import { FormModal, RowActions } from '../../components/Form';
import { useToast } from '../../components/Toast';
import { CopyAll, CopyField, CopyRow } from '../../components/CopyField';
import { human } from '../../components/human';

interface Delivery {
  name: string; phone: string; email: string | null;
  line1: string; line2: string | null; city: string; district: string | null;
  postal_code: string | null; address_full: string;
  notes: string | null; seller_reference: string | null;
}
interface Row {
  id: string; tracking_number: string; courier: string; seller: string;
  recipient: string; recipient_phone: string; destination: string;
  cod_minor: string; weight_grams: number; status: string;
  sla_due_at: string | null; overdue: boolean; assigned_to?: string | null; assignee?: string | null;
  delivery: Delivery;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }

interface Pending {
  total: number;
  carriers: { courier_id: number; courier: string; integration_type: string; sendable: boolean; waiting: number }[];
}
interface DexPreview {
  sender: string; senders: string[];
  rows: { tracking_number: string; seller: string; recipient: string; destination: string;
    district: string | null; ward: string | null; cod: number | null; problems: string[]; blocking: boolean }[];
}
interface BookResult {
  attempted: number; booked: number;
  results: { tracking_number: string; carrier: string; outcome: string; detail: string | null; awb?: string }[];
}

export default function ManualQueue() {
  const { me, can } = useAuth();
  const toast = useToast();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [page, setPage] = useState(1);
  const [booking, setBooking] = useState<Row | null>(null);
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sending, setSending] = useState<number | 'all' | null>(null);
  const [sendResult, setSendResult] = useState<BookResult | null>(null);
  // The parcel whose details are open for copying into the carrier's portal.
  const [openCopy, setOpenCopy] = useState<string | null>(null);
  // The Daraz OMS bulk-import Excel: preview first, then download.
  const [dex, setDex] = useState<DexPreview | null>(null);
  const [dexOpen, setDexOpen] = useState(false);
  const [dexSender, setDexSender] = useState('');
  const [dexBusy, setDexBusy] = useState(false);

  const loadDex = useCallback((sender: string) => {
    setDexBusy(true);
    api<DexPreview>(`/v1/admin/manual-bookings/dex-excel/preview${sender ? `?sender=${encodeURIComponent(sender)}` : ''}`)
      .then((r) => { setDex(r); setDexSender(r.sender); })
      .catch(setError).finally(() => setDexBusy(false));
  }, []);

  const downloadDex = async () => {
    setDexBusy(true); setError(null);
    try {
      const blob = await api<Blob>(`/v1/admin/manual-bookings/dex-excel?sender=${encodeURIComponent(dexSender)}`, { blob: true });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const d = new Date();
      a.href = url;
      a.download = `DEX_Bulk_Orders_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const ready = dex?.rows.filter((r) => !r.blocking).length ?? 0;
      toast.ok(`Excel downloaded with ${ready} parcel${ready === 1 ? '' : 's'} — upload it in the DEX OMS`);
    } catch (e) { setError(e); } finally { setDexBusy(false); }
  };

  const load = useCallback(() => {
    api<Res>(`/v1/admin/manual-bookings?page=${page}&per_page=25`).then(setRes).catch(setError);
    api<Pending>('/v1/admin/shipments/pending-booking').then(setPending).catch(() => setPending(null));
  }, [page]);
  useEffect(load, [load]);

  /**
   * Hand the waiting parcels back to the carrier's API.
   *
   * The sync loop gives up after five attempts, so a parcel that failed while
   * an API was half-configured stays in this queue long after the fix. This is
   * the "try again now" button; the endpoint clears the attempt counter,
   * because the reason they failed has presumably changed.
   */
  const sendToCarrier = async (courierId?: number) => {
    setSending(courierId ?? 'all'); setError(null); setSendResult(null);
    try {
      const r = await api<BookResult>('/v1/admin/shipments/book-pending', { method: 'POST', body: courierId ? { courierId } : {} });
      setSendResult(r);
      if (r.booked > 0) toast.ok(`${r.booked} of ${r.attempted} booked with the carrier`);
      load();
    } catch (e) { setError(e); } finally { setSending(null); }
  };

  const patch = async (id: string, body: Record<string, unknown>, ok: string) => {
    setError(null);
    try { await api(`/v1/admin/manual-bookings/${id}`, { method: 'PATCH', body }); toast.ok(ok); load(); }
    catch (e) { setError(e); }
  };

  if (error && !res) return <Page title="Manual booking queue"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Manual booking queue"><Spinner /></Page>;

  const overdue = res.data.filter((r) => r.overdue).length;
  // "Booked" writes an AWB, which is its own permission.
  const editable = can('shipment.status.update') && can('shipment.assign_awb');
  const myId = String(me?.user_id ?? '');

  return (
    <Page title="Manual booking queue"
      description="Carriers without an API are booked by a person. Each parcel already has a tracking number, a price and a printable label — only the carrier's own waybill is missing.">
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      {/* Only offered when there is actually something an API could take. */}
      {(pending?.carriers ?? []).filter((c) => c.sendable && c.waiting > 0).length > 0 && can('shipment.assign_awb') ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="spread">
            <div>
              <h3 style={{ margin: 0, fontSize: 14 }}>Send to the carrier instead</h3>
              <p className="hint" style={{ marginTop: 4 }}>
                These carriers have an API. Anything still waiting can be handed to them now rather than
                booked by hand — useful after credentials or endpoints have been fixed, because the
                automatic retries give up after five attempts.
              </p>
            </div>
          </div>
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {pending!.carriers.filter((c) => c.sendable && c.waiting > 0).map((c) => (
              <button key={c.courier_id} className="btn" disabled={sending != null}
                onClick={() => void sendToCarrier(c.courier_id)}>
                {sending === c.courier_id ? <Spinner /> : `Send ${c.waiting} to ${c.courier}`}
              </button>
            ))}
          </div>

          {sendResult ? (
            <div style={{ marginTop: 12 }}>
              <div className={`note ${sendResult.booked === sendResult.attempted ? '' : 'warn'}`}>
                <strong>{sendResult.booked} of {sendResult.attempted} booked.</strong>
                {sendResult.booked < sendResult.attempted ? (
                  <div className="hint" style={{ marginTop: 3 }}>
                    The rest stay in this queue with the carrier's own reason below — nothing was lost.
                  </div>
                ) : null}
              </div>
              <div className="tablewrap" style={{ border: 0, marginTop: 10 }}>
                <table style={{ minWidth: 0 }}>
                  <thead><tr><th>Parcel</th><th>Outcome</th><th>What the carrier said</th></tr></thead>
                  <tbody>
                    {sendResult.results.map((r) => (
                      <tr key={r.tracking_number}>
                        <td className="mono" style={{ fontSize: 12 }}>{r.tracking_number}</td>
                        <td>
                          <Badge tone={r.outcome === 'BOOKED' ? 'go' : r.outcome === 'SKIPPED' ? '' : 'bad'}>
                            {human(r.outcome)}
                          </Badge>
                          {r.awb ? <div className="hint mono" style={{ fontSize: 11 }}>{r.awb}</div> : null}
                        </td>
                        <td className="hint">{r.detail ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {can('shipment.read') ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="spread">
            <div>
              <h3 style={{ margin: 0, fontSize: 14 }}>Daraz bulk Excel</h3>
              <p className="hint" style={{ marginTop: 4 }}>
                Every Daraz Express parcel waiting here, filled into Daraz's own "Fulfillment Order Import"
                template. Upload it in the DEX OMS to create them all at once and print the stickers, then
                record each waybill with <strong>Booked</strong>. Test shops and cancelled parcels are left out.
              </p>
            </div>
            <button className="btn" disabled={dexBusy}
              onClick={() => { const next = !dexOpen; setDexOpen(next); if (next && !dex) loadDex(''); }}>
              {dexOpen ? 'Close' : 'Prepare Excel'}
            </button>
          </div>

          {dexOpen ? (
            !dex ? <div style={{ marginTop: 12 }}><Spinner /></div> : (
              <div style={{ marginTop: 12 }}>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <label className="field" style={{ minWidth: 260, margin: 0 }}>
                    <span>Sender address (as registered at DEX)</span>
                    <select value={dexSender} disabled={dexBusy}
                      onChange={(e) => { setDexSender(e.target.value); loadDex(e.target.value); }}>
                      {dex.senders.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>
                  <button className="btn primary" disabled={dexBusy || dex.rows.every((r) => r.blocking)}
                    onClick={() => void downloadDex()}>
                    {dexBusy ? <Spinner /> : `Download Excel (${dex.rows.filter((r) => !r.blocking).length})`}
                  </button>
                  <button className="btn" disabled={dexBusy} onClick={() => loadDex(dexSender)}>Refresh</button>
                </div>
                {dex.rows.some((r) => r.blocking) ? (
                  <div className="note warn" style={{ marginTop: 10 }}>
                    {dex.rows.filter((r) => r.blocking).length} parcel(s) are left out of the file because DEX
                    would refuse them. Fix the parcel (open it from the tracking number), then press Refresh.
                  </div>
                ) : null}
                <div className="tablewrap" style={{ border: 0, marginTop: 10 }}>
                  <table style={{ minWidth: 0 }}>
                    <thead><tr><th>Parcel</th><th>Seller</th><th>Recipient</th><th>DEX district / ward</th><th style={{ textAlign: 'right' }}>COD</th><th>Check</th></tr></thead>
                    <tbody>
                      {dex.rows.length === 0 ? (
                        <tr><td colSpan={6} className="empty">No Daraz Express parcel is waiting.</td></tr>
                      ) : dex.rows.map((r) => (
                        <tr key={r.tracking_number} data-tone={r.blocking ? 'err' : r.problems.length ? 'warn' : undefined}>
                          <td data-label="Parcel"><Link className="mono" style={{ fontSize: 12 }} to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                          <td data-label="Seller">{r.seller}</td>
                          <td data-label="Recipient">{r.recipient}<div className="hint">{r.destination}</div></td>
                          <td data-label="DEX district / ward">{r.district ?? '—'}<div className="hint">{r.ward ?? 'no ward'}</div></td>
                          <td className="num" data-label="COD">{r.cod == null ? '—' : `Rs ${r.cod.toLocaleString()}`}</td>
                          <td data-label="Check">
                            <Badge tone={r.blocking ? 'bad' : r.problems.length ? '' : 'go'}>
                              {r.blocking ? 'left out' : r.problems.length ? 'check' : 'ready'}
                            </Badge>
                            {r.problems.map((x) => <div key={x} className="hint" style={{ fontSize: 11 }}>{x}</div>)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          ) : null}
        </div>
      ) : null}

      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="stat h-amber"><div className="k">Waiting</div><div className="v">{res.meta.total}</div></div>
        <div className={`stat ${overdue ? 'alert' : ''} h-rust`}><div className="k">Past SLA</div><div className="v">{overdue}</div></div>
        <div className="stat h-blue"><div className="k">In progress</div><div className="v">{res.data.filter((r) => r.status === 'IN_PROGRESS').length}</div></div>
        <div className="stat h-violet"><div className="k">Mine</div><div className="v">{res.data.filter((r) => r.assigned_to === myId).length}</div></div>
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Tracking number</th><th>Carrier</th><th>Seller</th><th>Recipient</th>
              <th>Destination</th><th style={{ textAlign: 'right' }}>COD</th>
              <th>Due</th><th>Assignee</th><th style={{ width: 40 }} aria-label="Copy details" /><th></th></tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={10} className="empty">Nothing waiting. Every parcel is booked.</td></tr>
            ) : res.data.map((r) => ([
              <tr key={r.id} data-tone={r.overdue ? 'err' : r.status === 'IN_PROGRESS' ? 'info' : 'warn'}>
                <td data-label="Tracking number"><Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                  {r.status === 'IN_PROGRESS' ? <div><Badge tone="info">in progress</Badge></div> : null}</td>
                <td data-label="Carrier">{r.courier}</td>
                <td data-label="Seller">{r.seller}</td>
                <td data-label="Recipient">{r.recipient}<div className="hint mono">{r.recipient_phone}</div></td>
                <td data-label="Destination">{r.destination}<div className="hint">{grams(r.weight_grams)}</div></td>
                <td className="num" data-label="COD">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                <td data-label="Due">{r.overdue ? <Badge tone="bad">overdue</Badge> : <Badge>{when(r.sla_due_at)}</Badge>}</td>
                <td className="hint" data-label="Assignee">{r.assignee ?? (r.assigned_to ? `#${r.assigned_to}` : '—')}</td>
                <td>
                  <button className="btn sm" aria-expanded={openCopy === r.id}
                    title="Everything the carrier's booking form asks for"
                    onClick={() => setOpenCopy(openCopy === r.id ? null : r.id)}>
                    {openCopy === r.id ? '×' : '⧉'}
                  </button>
                </td>
                <td>{editable ? (
                  <RowActions>
                    {r.assigned_to !== myId
                      ? <button className="btn sm" onClick={() => patch(r.id, { assignedTo: myId, status: 'IN_PROGRESS' }, 'Assigned to you')}>Take</button>
                      : <button className="btn sm" onClick={() => patch(r.id, { assignedTo: null, status: 'OPEN' }, 'Released')}>Release</button>}
                    <button className="btn sm primary" onClick={() => setBooking(r)}>Booked</button>
                    <button className="btn sm danger" onClick={() => setCancelling(r)}>Drop</button>
                  </RowActions>
                ) : <Link className="btn sm" to={`/admin/shipments/${r.tracking_number}`}>View</Link>}</td>
              </tr>,
              openCopy === r.id ? (
                <tr key={`${r.id}-copy`}>
                  <td colSpan={10} style={{ background: 'var(--bg2)', padding: '14px 16px' }}>
                    <div className="spread" style={{ marginBottom: 10 }}>
                      <span className="hint">
                        Click a field to copy it, then paste into {r.courier}'s own booking form.
                        The same colour is the same kind of field on every parcel.
                      </span>
                      <CopyAll label="Copy the whole address block" lines={[
                        r.delivery.name, r.delivery.phone, r.delivery.address_full,
                        r.cod_minor === '0' ? 'Prepaid' : `COD ${money(r.cod_minor)}`,
                        `${r.weight_grams} g`, r.tracking_number,
                      ]} />
                    </div>
                    <CopyRow>
                      <CopyField label="Receiver" value={r.delivery.name} tone="name" />
                      <CopyField label="Phone" value={r.delivery.phone} tone="phone" mono />
                      <CopyField label="Email" value={r.delivery.email} tone="plain" />
                      <CopyField label="Address" value={r.delivery.address_full} tone="address" grow />
                    </CopyRow>
                    <div style={{ height: 10 }} />
                    <CopyRow>
                      <CopyField label="Street" value={r.delivery.line1} tone="address" grow />
                      <CopyField label="Line 2" value={r.delivery.line2} tone="address" />
                      <CopyField label="District" value={r.delivery.district} tone="address" />
                      <CopyField label="City" value={r.delivery.city} tone="address" />
                      <CopyField label="Postcode" value={r.delivery.postal_code} tone="address" mono />
                    </CopyRow>
                    <div style={{ height: 10 }} />
                    <CopyRow>
                      <CopyField label="COD" value={r.cod_minor === '0' ? '' : (Number(r.cod_minor) / 100).toFixed(2)} tone="money" mono />
                      <CopyField label="Weight (g)" value={String(r.weight_grams)} tone="money" mono />
                      <CopyField label="Our tracking no." value={r.tracking_number} tone="ref" mono />
                      <CopyField label="Seller ref" value={r.delivery.seller_reference} tone="ref" mono />
                      <CopyField label="Note" value={r.delivery.notes} tone="plain" grow />
                    </CopyRow>
                  </td>
                </tr>
              ) : null,
            ])).flat()}
          </tbody>
        </table>
      </div>
      <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total} onPage={setPage} />

      <FormModal
        open={Boolean(booking)}
        title={`Record booking for ${booking?.tracking_number ?? ''}`}
        description="Enter the waybill number the carrier gave you. This records the AWB against our tracking number and closes the task in one step."
        fields={[{ name: 'awb', label: 'Carrier AWB', required: true, placeholder: 'As printed on the carrier waybill' }]}
        endpoint={`/v1/admin/shipments/${booking?.tracking_number}/awb`}
        submitLabel="Save AWB and close task"
        onClose={() => setBooking(null)}
        onSaved={async () => { if (booking) await patch(booking.id, { status: 'DONE' }, 'Task closed'); }}
      />

      <Confirm
        open={Boolean(cancelling)} danger
        title={`Drop ${cancelling?.tracking_number ?? ''} from the queue?`}
        body="The shipment itself is not cancelled — only this booking task. Use it when the parcel was rebooked with another carrier or cancelled by the seller. The reason goes in the task notes."
        requireReason
        onCancel={() => setCancelling(null)}
        onConfirm={async (reason) => { const r = cancelling!; setCancelling(null); await patch(r.id, { status: 'CANCELLED', notes: reason }, 'Task dropped'); }}
      />
    </Page>
  );
}
