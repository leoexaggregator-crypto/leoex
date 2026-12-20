import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { RowActions } from '../../components/Form';
import { useToast } from '../../components/Toast';

/**
 * Taking in the waybills a carrier issued.
 *
 * Daraz Express prints its own waybill and its hub will not act on anything
 * else, so a seller cannot print ours and be done. Staff drop the PDFs here;
 * each page is read, matched to the parcel whose order number it carries,
 * split out and filed against it. The waybill number on the page is recorded
 * at the same time, which is what lifts the seller's label gate — so this
 * screen replaces reading a number off the Daraz portal and typing it in once
 * per parcel.
 *
 * Both shapes of upload work: one PDF per parcel, named by our tracking
 * number, or a single bulk print of fifty.
 */

interface PageResult {
  page: number;
  tracking_number: string | null;
  awb: string | null;
  routing_code: string | null;
  status: 'stored' | 'replaced' | 'unmatched' | 'failed';
  message: string | null;
  awb_recorded: boolean;
}
interface FileResult { filename: string; pages: number; stored: number; unmatched: number; results: PageResult[] }
interface UploadResult { files: FileResult[]; stored: number; unmatched: number }

interface Row {
  tracking_number: string | null;
  awb: string | null;
  routing_code: string | null;
  is_cod: boolean | null;
  courier: string | null;
  seller: string;
  recipient: string;
  status: string;
  source: string | null;
  page: number | null;
  uploaded_at: string;
}

const TONE: Record<PageResult['status'], 'ok' | 'warn' | 'err' | 'neutral'> = {
  stored: 'ok', replaced: 'ok', unmatched: 'warn', failed: 'err',
};

export default function Waybills() {
  const { can } = useAuth();
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState<Row | null>(null);
  const [clearing, setClearing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const mayUpload = can('shipment.assign_awb');

  const load = useCallback(async () => {
    try { setRows(await api<Row[]>('/v1/admin/waybills?take=100')); }
    catch (e) { setError(e); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const send = useCallback(async (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
    if (!list.length) { toast.err('Not a carrier waybill', 'A waybill is the PDF the carrier issued'); return; }
    setBusy(true);
    setResult(null);
    try {
      const form = new FormData();
      for (const f of list) form.append('files', f);
      const res = await api<UploadResult>('/v1/admin/waybills', { method: 'POST', body: form });
      setResult(res);
      if (res.unmatched) toast.err(`${res.unmatched} page${res.unmatched === 1 ? '' : 's'} could not be placed`, `${res.stored} filed. The rest are listed below.`);
      else toast.ok(`${res.stored} waybill${res.stored === 1 ? '' : 's'} filed`, 'Sellers can print them now');
      await load();
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  }, [load, toast]);

  /** Takes one filed waybill off a parcel, PDF and all. */
  const remove = useCallback(async (row: Row) => {
    if (!row.tracking_number) return;
    try {
      await api(`/v1/admin/shipments/${encodeURIComponent(row.tracking_number)}/waybill`, { method: 'DELETE' });
      toast.ok(`${row.tracking_number} cleared`, 'The seller can no longer print that waybill');
      setResult(null);
      await load();
    } catch (e) { setError(e); }
    finally { setRemoving(null); }
  }, [load, toast]);

  /** Clears every filed waybill, for a batch filed against the wrong parcels. */
  const clearAll = useCallback(async () => {
    try {
      const res = await api<{ removed: number }>('/v1/admin/waybills/clear', { method: 'POST', body: { confirm: 'CLEAR' } });
      toast.ok(`${res.removed} waybill${res.removed === 1 ? '' : 's'} cleared`, 'Upload the correct PDFs again');
      setResult(null);
      await load();
    } catch (e) { setError(e); }
    finally { setClearing(false); }
  }, [load, toast]);

  return (
    <Page
      title="Carrier waybills"
      description="Drop the PDFs Daraz gave you. Each page is matched to its parcel by the order number printed on it, and the waybill number is recorded at the same time."
      crumb={[{ label: 'Orders & delivery' }, { label: 'Carrier waybills' }]}
    >
      <ErrorNote error={error} />

      {mayUpload ? (
        <div
          className={`card drop${dragging ? ' on' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void send(e.dataTransfer.files); }}
        >
          <input
            ref={input} type="file" accept="application/pdf" multiple hidden
            onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ''; }}
          />
          <h3>Drop waybill PDFs here</h3>
          <p className="dim">
            One PDF per parcel, or a single bulk print of many — both work. A page is matched by the
            <b> Order Number</b> printed on it; a file named <code>LEO-2026-000035.pdf</code> matches on its name too.
          </p>
          <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? 'Reading…' : 'Choose files'}
          </button>
        </div>
      ) : (
        <div className="note warn">Recording carrier waybills needs the <b>shipment.assign_awb</b> permission.</div>
      )}

      {result ? (
        <div className="card">
          <h3>What happened</h3>
          {result.files.map((f) => (
            <div key={f.filename} className="wb-file">
              <div className="spread">
                <b>{f.filename}</b>
                <span className="dim">{f.pages} page{f.pages === 1 ? '' : 's'} · {f.stored} filed{f.unmatched ? ` · ${f.unmatched} not placed` : ''}</span>
              </div>
              <div className="tablewrap">
                <table>
                  <thead><tr><th>Page</th><th>Parcel</th><th>Waybill</th><th>Result</th></tr></thead>
                  <tbody>
                    {f.results.map((r) => (
                      <tr key={r.page}>
                        <td data-label="Page">{r.page}</td>
                        <td data-label="Parcel">
                          {r.tracking_number
                            ? <Link to={`/admin/shipments/${encodeURIComponent(r.tracking_number)}`}>{r.tracking_number}</Link>
                            : <span className="dim">not identified</span>}
                        </td>
                        <td data-label="Waybill" className="num">{r.awb ?? '—'}{r.awb_recorded ? <Badge tone="ok">recorded</Badge> : null}</td>
                        <td data-label="Result">
                          <Badge tone={TONE[r.status]}>{r.status}</Badge>
                          {r.message ? <div className="dim">{r.message}</div> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="card">
        <div className="spread">
          <h3>Filed waybills</h3>
          {mayUpload && rows?.length ? (
            <button className="btn ghost danger" onClick={() => setClearing(true)}>Clear all</button>
          ) : null}
        </div>
        {rows === null ? <Spinner /> : rows.length === 0 ? (
          <p className="dim">Nothing uploaded yet. Once a waybill is here the seller can print it from their app.</p>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Parcel</th><th>Waybill</th><th>Route</th><th>Seller</th><th>Recipient</th><th>Uploaded</th>{mayUpload ? <th /> : null}</tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.tracking_number}-${r.uploaded_at}`}>
                    <td data-label="Parcel">
                      {r.tracking_number
                        ? <Link to={`/admin/shipments/${encodeURIComponent(r.tracking_number)}`}>{r.tracking_number}</Link>
                        : '—'}
                      {r.is_cod ? <Badge tone="warn">COD</Badge> : null}
                    </td>
                    <td data-label="Waybill" className="num">{r.awb ?? '—'}</td>
                    <td data-label="Route">{r.routing_code ?? '—'}</td>
                    <td data-label="Seller">{r.seller}</td>
                    <td data-label="Recipient">{r.recipient}</td>
                    <td data-label="Uploaded">
                      {when(r.uploaded_at)}
                      {r.source ? <div className="dim">{r.source}{r.page && r.page > 1 ? ` p${r.page}` : ''}</div> : null}
                    </td>
                    {mayUpload ? (
                      <td data-label="">
                        <RowActions>
                          <button className="btn ghost danger sm" onClick={() => setRemoving(r)}>Remove</button>
                        </RowActions>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Confirm
        open={Boolean(removing)}
        danger
        title={`Remove the waybill on ${removing?.tracking_number ?? ''}?`}
        confirmLabel="Remove"
        body={(
          <>
            <p>The stored PDF is deleted. The seller can no longer print that waybill, and a copy already on a parcel stays valid.</p>
            <p className="dim">
              The carrier number {removing?.awb ? <b>{removing.awb}</b> : null} stays recorded against the parcel.
              Upload the PDF again from the carrier if you need it back.
            </p>
          </>
        )}
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) void remove(removing); }}
      />

      <Confirm
        open={clearing}
        danger
        confirmWord="CLEAR"
        confirmLabel="Clear them all"
        title={`Clear all ${rows?.length ?? 0} filed waybills?`}
        body={(
          <>
            <p>Every stored PDF is deleted and no seller can print a carrier waybill until new ones are uploaded.</p>
            <p className="dim">Carrier numbers stay recorded against their parcels. This is for a batch filed against the wrong parcels.</p>
          </>
        )}
        onCancel={() => setClearing(false)}
        onConfirm={() => void clearAll()}
      />
    </Page>
  );
}
