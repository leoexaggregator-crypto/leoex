import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Dims, dimsText, grams, money, statusStripe, statusTone, when } from '../../api';
import { Page } from '../../components/Shell';
import { Avatar, Badge, ErrorNote, Pager, Spinner, useDebounced } from '../../components/ui';
import { useAuth } from '../../auth';
import { downloadCsv } from '../../components/csv';
import { applyDays, daysFileName, describeDays, ExportRangeDialog, type ExportDays } from '../../components/ExportRange';
import { CopyAll, CopyField, CopyRow } from '../../components/CopyField';
import { human } from '../../components/human';

interface Delivery {
  name: string; phone: string; email: string | null;
  line1: string; line2: string | null; city: string; district: string | null;
  postal_code: string | null; address_full: string;
  notes: string | null; seller_reference: string | null;
}
interface Row {
  id: string; tracking_number: string | null; status: string; status_label: string;
  booking_state: string; seller: string; recipient: string; recipient_phone: string;
  destination: string; courier: string | null; cod_minor: string; weight_grams: number; created_at: string;
  pieces: number; dimensions_cm: Dims | null;
  declared_value_minor: string; is_fragile: boolean;
  awb: string | null; delivery: Delivery;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }
interface BulkResult {
  attempted: number; applied: number;
  results: { tracking_number: string; applied: string; reason: string | null }[];
}

const STATUSES = [
  'CREATED', 'CONFIRMED', 'PICKUP_REQUESTED', 'PICKED_UP', 'PROCESSING', 'IN_TRANSIT',
  'AT_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'DELIVERED',
  'RETURN_REQUESTED', 'RETURNING', 'RETURNED', 'FAILED', 'CANCELLED',
];
// Cancelling and requesting a return have their own actions (they move money),
// so the bulk status change does not offer them — the API refuses them anyway.
const SETTABLE = STATUSES.filter((s) => s !== 'CANCELLED' && s !== 'RETURN_REQUESTED');

// The API caps per_page at 200 and rejects anything larger outright, so an
// export that asks for 500 gets a 400 and downloads nothing. 50 pages of 200
// is 10,000 parcels in one file — past that the answer is a tighter filter.
const EXPORT_PER_PAGE = 200;
const EXPORT_MAX_PAGES = 50;

/**
 * One flat record per parcel. The API nests the delivery block, and a nested
 * object lands in a spreadsheet as a wall of JSON in a single cell — so the
 * address is spread across real columns that can be sorted, filtered and
 * mail-merged into a carrier's own upload sheet.
 */
function exportRow(r: Row): Record<string, unknown> {
  return {
    tracking_number: r.tracking_number,
    carrier_awb: r.awb,
    status: r.status,
    status_label: r.status_label,
    booking_state: r.booking_state,
    seller: r.seller,
    courier: r.courier,
    // *_minor goes out as rupees and cents (cod_rs: 1250.00) — see moneyColumns.
    cod_minor: r.cod_minor,
    weight_grams: r.weight_grams,
    pieces: r.pieces,
    // One column per side rather than "30x20x10": a carrier's upload sheet
    // asks for three numbers, and a spreadsheet cannot split them back apart.
    length_cm: r.dimensions_cm?.l ?? null,
    width_cm: r.dimensions_cm?.w ?? null,
    height_cm: r.dimensions_cm?.h ?? null,
    declared_value_minor: r.declared_value_minor,
    is_fragile: r.is_fragile,
    created_at: r.created_at,
    // The address contact where it overrides the order's recipient; both are
    // carried so a mismatch stays visible in the sheet.
    deliver_to: r.delivery.name,
    deliver_to_phone: r.delivery.phone,
    deliver_to_email: r.delivery.email,
    order_recipient: r.recipient,
    order_recipient_phone: r.recipient_phone,
    address_line1: r.delivery.line1,
    address_line2: r.delivery.line2,
    city: r.delivery.city,
    district: r.delivery.district,
    postal_code: r.delivery.postal_code,
    address_full: r.delivery.address_full,
    seller_reference: r.delivery.seller_reference,
    notes: r.delivery.notes,
  };
}

export default function AdminShipments() {
  const [params, setParams] = useSearchParams();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const { can } = useAuth();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const debounced = useDebounced(search);

  // Bulk tracking update. Selection is per page on purpose: "select all" over
  // a filter of nine thousand parcels is not a thing anyone means to do.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkLocation, setBulkLocation] = useState('');
  const [bulkNote, setBulkNote] = useState('');
  const [bulkForce, setBulkForce] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  // Which parcel's details are open for copying. One at a time: the point is
  // to work through a carrier's booking form, and two open rows is two places
  // to lose your place.
  const [openCopy, setOpenCopy] = useState<string | null>(null);

  const status = params.get('status') ?? '';
  const sellerId = params.get('seller_id') ?? '';
  const page = Number(params.get('page') ?? 1);
  // Reserved for Super Admin: forty parcels forced to delivered releases COD
  // into settlement in one click.
  const bulkAllowed = can('shipment.status.bulk_update');

  useEffect(() => {
    const query = new URLSearchParams({ page: String(page), per_page: '25' });
    if (status) query.set('status', status);
    if (sellerId) query.set('seller_id', sellerId);
    if (debounced.trim()) query.set('q', debounced.trim());
    setLoading(true);
    api<Res>(`/v1/admin/shipments?${query}`).then(setRes).catch(setError).finally(() => setLoading(false));
    // A tick that survives onto a different page of results would apply the
    // update to a parcel nobody is looking at.
    setSelected(new Set());
    setBulkResult(null);
  }, [status, sellerId, page, debounced]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  const toggle = (tn: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(tn)) next.delete(tn); else next.add(tn);
    return next;
  });

  const pageNumbers = (res?.data ?? []).map((r) => r.tracking_number).filter((t): t is string => Boolean(t));
  const allOnPage = pageNumbers.length > 0 && pageNumbers.every((t) => selected.has(t));

  const applyBulk = async () => {
    if (!bulkStatus || selected.size === 0) return;
    setBulkBusy(true); setError(null); setBulkResult(null);
    try {
      const r = await api<BulkResult>('/v1/admin/shipments/bulk-status', {
        method: 'POST',
        body: {
          trackingNumbers: [...selected], status: bulkStatus,
          location: bulkLocation.trim() || undefined,
          note: bulkNote.trim() || undefined,
          force: bulkForce || undefined,
        },
      });
      setBulkResult(r);
      setSelected(new Set());
      // Re-read rather than patch the rows in place: a status change has side
      // effects — a delivery posts to the ledger — and the list should show
      // what actually happened, not what we hoped would.
      const query = new URLSearchParams({ page: String(page), per_page: '25' });
      if (status) query.set('status', status);
      if (debounced.trim()) query.set('q', debounced.trim());
      api<Res>(`/v1/admin/shipments?${query}`).then(setRes).catch(setError);
    } catch (e) { setError(e); } finally { setBulkBusy(false); }
  };

  const exportAll = async (days: ExportDays) => {
    setExporting(true);
    setError(null);
    setExportError(null);
    try {
      const all: Row[] = [];
      let truncated = false;
      for (let p = 1; p <= EXPORT_MAX_PAGES; p += 1) {
        // real_only: test shops stay out of exported files (still on screen).
        const query = new URLSearchParams({ page: String(p), per_page: String(EXPORT_PER_PAGE), real_only: '1' });
        if (status) query.set('status', status);
        if (debounced.trim()) query.set('q', debounced.trim());
        applyDays(query, days); // by booking date
        const r = await api<Res>(`/v1/admin/shipments?${query}`);
        all.push(...r.data);
        if (r.meta.page * r.meta.per_page >= r.meta.total) break;
        // Ran out of pages before running out of parcels. Still give them the
        // file, but say so — a silently short export is a wrong export.
        if (p === EXPORT_MAX_PAGES) truncated = true;
      }
      if (all.length === 0) {
        setExportError(new Error(`No shipments booked in ${describeDays(days)}${status || debounced.trim() ? ' with these filters' : ''}.`));
        return;
      }
      downloadCsv(all.map(exportRow), daysFileName('shipments', days));
      setExportOpen(false);
      if (truncated) {
        setError(new Error(`Exported the newest ${all.length} shipments only — pick fewer days to export the rest.`));
      }
    } catch (e) { setExportError(e); } finally { setExporting(false); }
  };

  return (
    <Page title="Shipments" description="Every parcel on the platform, newest first. Search by our tracking number, the carrier's AWB, or the recipient."
      actions={<>
        <button className="btn" onClick={() => { setExportError(null); setExportOpen(true); }} disabled={exporting || !res?.data.length}>Export CSV</button>
        {can('order.create') ? <Link className="btn primary" to="/admin/shipments/new">New shipment</Link> : null}
      </>}>
      <div className="filters">
        <input style={{ maxWidth: 340 }}
          placeholder="Our tracking number, carrier AWB, recipient name or phone"
          value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search shipments" />
        <select style={{ maxWidth: 200 }} value={status} onChange={(e) => update('status', e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
        </select>
        {sellerId ? (
          <button type="button" className="btn" onClick={() => update('seller_id', '')} title="Show every seller's parcels">
            One seller only ✕
          </button>
        ) : null}
        {loading ? <Spinner /> : null}
      </div>

      {error ? <ErrorNote error={error} /> : null}

      {bulkAllowed && selected.size > 0 ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="spread">
            <h3 style={{ margin: 0, fontSize: 14 }}>Update {selected.size} parcel{selected.size === 1 ? '' : 's'}</h3>
            <button className="btn sm" onClick={() => setSelected(new Set())}>Clear selection</button>
          </div>
          <p className="hint" style={{ marginTop: 4 }}>
            One status, one location, one note, applied to every parcel ticked. Each still goes through
            the same checks as a single update — a parcel that cannot legally move says so and the rest
            still move.
          </p>
          <div className="row" style={{ gap: 10, marginTop: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="f" style={{ marginBottom: 0, minWidth: 200 }}><span>New status</span>
              <select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)}>
                <option value="">Choose…</option>
                {SETTABLE.map((x) => <option key={x} value={x}>{human(x)}</option>)}
              </select>
            </label>
            <label className="f" style={{ marginBottom: 0, minWidth: 220 }}><span>Location</span>
              <input value={bulkLocation} maxLength={160} placeholder="e.g. Gampaha hub"
                onChange={(e) => setBulkLocation(e.target.value)} />
            </label>
            <label className="f" style={{ marginBottom: 0, flex: 1, minWidth: 240 }}><span>Note</span>
              <input value={bulkNote} maxLength={500} placeholder="Shown on the tracking page"
                onChange={(e) => setBulkNote(e.target.value)} />
            </label>
          </div>
          <label className="row" style={{ gap: 6, marginTop: 10, alignItems: 'center' }}>
            <input type="checkbox" checked={bulkForce} onChange={(e) => setBulkForce(e.target.checked)} />
            <span className="hint">Force parcels the state machine would refuse — recorded in the audit log</span>
          </label>
          <button className="btn primary" style={{ marginTop: 12 }} disabled={bulkBusy || !bulkStatus} onClick={() => void applyBulk()}>
            {bulkBusy ? <Spinner /> : `Update ${selected.size} parcel${selected.size === 1 ? '' : 's'}`}
          </button>
        </div>
      ) : null}

      {bulkResult ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className={`note ${bulkResult.applied === bulkResult.attempted ? '' : 'warn'}`}>
            <strong>{bulkResult.applied} of {bulkResult.attempted} updated.</strong>
          </div>
          {bulkResult.results.some((r) => r.applied !== 'APPLY') ? (
            <div className="tablewrap" style={{ border: 0, marginTop: 10 }}>
              <table style={{ minWidth: 0 }}>
                <thead><tr><th>Parcel</th><th>Result</th><th>Why</th></tr></thead>
                <tbody>
                  {bulkResult.results.filter((r) => r.applied !== 'APPLY').map((r) => (
                    <tr key={r.tracking_number}>
                      <td className="mono" style={{ fontSize: 12 }}>{r.tracking_number}</td>
                      <td><Badge tone="bad">{human(r.applied)}</Badge></td>
                      <td className="hint">{r.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              {bulkAllowed ? (
                <th style={{ width: 34 }}>
                  <input type="checkbox" aria-label="Select every parcel on this page" checked={allOnPage}
                    onChange={(e) => setSelected(e.target.checked ? new Set(pageNumbers) : new Set())} />
                </th>
              ) : null}
              <th>Tracking number</th><th>Status</th><th>Seller</th><th>Recipient</th>
              <th>Destination</th><th>Carrier</th>
              <th style={{ textAlign: 'right' }}>COD</th><th>Created</th>
              <th style={{ width: 40 }} aria-label="Copy details" /></tr>
          </thead>
          <tbody>
            {!res?.data.length ? (
              <tr><td colSpan={bulkAllowed ? 10 : 9} className="empty">{loading ? 'Loading…' : 'No shipments match.'}</td></tr>
            ) : res.data.map((r) => ([
              <tr key={r.id} data-tone={statusStripe(r.status)}>
                {bulkAllowed ? (
                  <td>
                    <input type="checkbox" aria-label={`Select ${r.tracking_number}`}
                      checked={Boolean(r.tracking_number && selected.has(r.tracking_number))}
                      disabled={!r.tracking_number}
                      onChange={() => r.tracking_number && toggle(r.tracking_number)} />
                  </td>
                ) : null}
                <td data-label="Tracking number">
                  <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link>
                  {r.booking_state !== 'BOOKED' ? (
                    <div><Badge tone="warn">{human(r.booking_state)}</Badge></div>
                  ) : null}
                </td>
                <td data-label="Status"><Badge tone={statusTone(r.status)}>{r.status_label}</Badge></td>
                <td data-label="Seller"><span className="who"><Avatar name={r.seller} />{r.seller}</span></td>
                <td data-label="Recipient">{r.recipient}<div className="hint mono">{r.recipient_phone}</div></td>
                <td data-label="Destination">{r.destination}
                  <div className="hint">
                    {grams(r.weight_grams)}
                    {r.dimensions_cm ? ` · ${dimsText(r.dimensions_cm, '×')}` : ''}
                    {r.declared_value_minor === '0' ? '' : ` · value ${money(r.declared_value_minor)}`}
                    {r.is_fragile ? ' · fragile' : ''}
                  </div>
                </td>
                <td data-label="Carrier">{r.courier ?? '—'}</td>
                <td className="num" data-label="COD">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                <td className="mono" data-label="Created" style={{ fontSize: 12 }}>{when(r.created_at)}</td>
                <td>
                  <button className="btn sm" aria-expanded={openCopy === r.id}
                    title="Everything a carrier's booking form asks for"
                    onClick={() => setOpenCopy(openCopy === r.id ? null : r.id)}>
                    {openCopy === r.id ? '×' : '⧉'}
                  </button>
                </td>
              </tr>,
              openCopy === r.id ? (
                <tr key={`${r.id}-copy`}>
                  <td colSpan={bulkAllowed ? 10 : 9} style={{ background: 'var(--bg2)', padding: '14px 16px' }}>
                    <div className="spread" style={{ marginBottom: 10 }}>
                      <span className="hint">
                        Click any field to copy it. Paste straight into the carrier's own booking form —
                        the same colour is the same kind of field on every parcel.
                      </span>
                      <CopyAll label="Copy the whole address block" lines={[
                        r.delivery.name,
                        r.delivery.phone,
                        r.delivery.address_full,
                        r.cod_minor === '0' ? 'Prepaid' : `COD ${money(r.cod_minor)}`,
                        `${r.weight_grams} g`,
                        r.dimensions_cm ? dimsText(r.dimensions_cm, 'x') : null,
                        r.declared_value_minor === '0' ? null : `Declared ${money(r.declared_value_minor)}`,
                        r.tracking_number,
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
                      <CopyField label="Pieces" value={String(r.pieces)} tone="money" mono />
                      <CopyField label="Size (cm)"
                        value={r.dimensions_cm ? dimsText(r.dimensions_cm, 'x').replace(' cm', '') : ''}
                        tone="money" mono />
                      <CopyField label="Declared value"
                        value={r.declared_value_minor === '0' ? '' : (Number(r.declared_value_minor) / 100).toFixed(2)}
                        tone="money" mono />
                      <CopyField label="Our tracking no." value={r.tracking_number} tone="ref" mono />
                      <CopyField label="Carrier AWB" value={r.awb} tone="ref" mono />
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

      {res ? <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total}
        onPage={(p) => update('page', String(p))} /> : null}
      <ExportRangeDialog open={exportOpen} dateLabel="booking date" busy={exporting} error={exportError}
        onCancel={() => setExportOpen(false)} onExport={(d) => void exportAll(d)} />
    </Page>
  );
}
