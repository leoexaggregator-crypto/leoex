import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, grams, money, when } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';

interface Pickup { id: string; status: string; branch: string; courier: string; parcels: number; window_from: string; window_to: string; courier_ref: string | null; rider: string | null; rider_phone: string | null }
interface Ready { tracking_number: string; courier_id: number; courier: string; branch_id: number; recipient: string; destination: string; weight_grams: number; cod_minor: string }

const TONE: Record<string, string> = { REQUESTED: 'warn', SCHEDULED: 'info', COMPLETED: 'go', CANCELLED: 'bad', FAILED: 'bad' };

/** Tomorrow 09:00–17:00 local, the window almost every seller wants. */
function defaultWindow(): [string, string] {
  const d = new Date(); d.setDate(d.getDate() + 1);
  const ymd = d.toISOString().slice(0, 10);
  return [`${ymd}T09:00`, `${ymd}T17:00`];
}

export default function SellerPickups() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload } = useResource<Pickup[]>('/v1/seller/pickups');
  const [ready, setReady] = useState<Ready[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [courierId, setCourierId] = useState<number | ''>('');
  const [[from, to], setWindow] = useState(defaultWindow);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => { if (open) api<Ready[]>('/v1/seller/pickups/ready').then(setReady).catch(setActionError); }, [open]);

  if (error) return <Page title="Pickups"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Pickups"><Spinner /></Page>;

  const couriers = ready ? [...new Map(ready.map((r) => [r.courier_id, r.courier])).entries()] : [];
  const eligible = ready?.filter((r) => courierId === '' || r.courier_id === courierId) ?? [];
  const branchIds = new Set(eligible.filter((r) => selected.has(r.tracking_number)).map((r) => r.branch_id));

  const request = async () => {
    const chosen = eligible.filter((r) => selected.has(r.tracking_number));
    if (!chosen.length || courierId === '') return;
    setBusy(true); setActionError(null);
    try {
      const r = await api<{ parcels: number; skipped: number }>('/v1/seller/pickups', {
        method: 'POST',
        body: { branchId: chosen[0]!.branch_id, courierId, windowFrom: new Date(from).toISOString(), windowTo: new Date(to).toISOString(), trackingNumbers: chosen.map((c) => c.tracking_number), notes: notes || undefined },
      });
      toast.ok('Pickup requested', `${r.parcels} parcel${r.parcels === 1 ? '' : 's'}`);
      setOpen(false); setSelected(new Set()); setNotes(''); reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="Pickups" description="Ask a carrier to collect from your branch. One request covers every parcel you tick — the rider signs for them as one manifest."
      actions={can('pickup.manage') ? <button className="btn primary" onClick={() => setOpen(true)}>Request pickup</button> : null}>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      {open ? (
        <div className="card" style={{ marginBottom: 18, borderColor: 'var(--pine)' }}>
          <div className="spread"><h3 style={{ margin: 0 }}>New pickup request</h3><button className="btn sm" onClick={() => setOpen(false)}>Close</button></div>
          {!ready ? <Spinner /> : ready.length === 0 ? (
            <p className="hint" style={{ marginTop: 10 }}>No confirmed parcels are waiting for collection. <Link to="/seller/new">Book a delivery</Link> first.</p>
          ) : (
            <>
              <div className="row" style={{ marginTop: 12, alignItems: 'flex-start' }}>
                <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Carrier</span>
                  <select value={courierId} onChange={(e) => { setCourierId(e.target.value ? Number(e.target.value) : ''); setSelected(new Set()); }}>
                    <option value="">Choose…</option>
                    {couriers.map(([id, name]) => <option key={id} value={id}>{name} ({ready.filter((r) => r.courier_id === id).length})</option>)}
                  </select>
                </label>
                <label className="f" style={{ flex: 1, minWidth: 170 }}><span>Window from</span>
                  <input type="datetime-local" value={from} onChange={(e) => setWindow([e.target.value, to])} className="mono" />
                </label>
                <label className="f" style={{ flex: 1, minWidth: 170 }}><span>Window to</span>
                  <input type="datetime-local" value={to} onChange={(e) => setWindow([from, e.target.value])} className="mono" />
                </label>
              </div>
              <label className="f"><span>Note for the rider (optional)</span>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Back entrance, ask for Nimal" maxLength={300} />
              </label>
              {courierId !== '' ? (
                <div className="tablewrap" style={{ marginTop: 6 }}>
                  <table style={{ minWidth: 0 }}>
                    <thead><tr>
                      <th style={{ width: 30 }}><input type="checkbox" style={{ width: 'auto' }} checked={eligible.length > 0 && eligible.every((r) => selected.has(r.tracking_number))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(eligible.map((r) => r.tracking_number)) : new Set())} /></th>
                      <th>Tracking number</th><th>Recipient</th><th>To</th><th>Weight</th><th style={{ textAlign: 'right' }}>COD</th></tr></thead>
                    <tbody>
                      {eligible.map((r) => (
                        <tr key={r.tracking_number}>
                          <td><input type="checkbox" style={{ width: 'auto' }} checked={selected.has(r.tracking_number)}
                            onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(r.tracking_number); else n.delete(r.tracking_number); setSelected(n); }} /></td>
                          <td className="mono">{r.tracking_number}</td><td>{r.recipient}</td><td className="hint">{r.destination}</td>
                          <td>{grams(r.weight_grams)}</td><td className="num">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {branchIds.size > 1 ? <div className="note warn" style={{ marginTop: 10 }}><strong>Parcels from more than one branch.</strong> A pickup is from one address — untick the other branch and request it separately.</div> : null}
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn primary" disabled={busy || !selected.size || courierId === '' || branchIds.size > 1} onClick={request}>
                  {busy ? <Spinner /> : `Request pickup for ${selected.size} parcel${selected.size === 1 ? '' : 's'}`}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="tablewrap">
        <table>
          <thead><tr><th>Window</th><th>Branch</th><th>Carrier</th><th style={{ textAlign: 'right' }}>Parcels</th><th>Rider</th><th>Carrier ref</th><th>Status</th></tr></thead>
          <tbody>
            {data.length === 0 ? <tr><td colSpan={7} className="empty">No pickups yet.</td></tr>
              : data.map((p) => (
                <tr key={p.id}>
                  <td className="mono" style={{ fontSize: 12 }}>{when(p.window_from)}<div className="hint">to {when(p.window_to)}</div></td>
                  <td>{p.branch}</td><td>{p.courier}</td><td className="num">{p.parcels}</td>
                  <td>{p.rider ?? '—'}{p.rider_phone ? <div className="hint mono">{p.rider_phone}</div> : null}</td>
                  <td className="mono">{p.courier_ref ?? '—'}</td>
                  <td><Badge tone={TONE[p.status] ?? ''}>{p.status.toLowerCase()}</Badge></td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
