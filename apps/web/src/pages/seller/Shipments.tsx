import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money, statusTone, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Pager, Spinner, useDebounced } from '../../components/ui';
import { downloadCsv } from '../../components/csv';
import { useToast } from '../../components/Toast';

interface Row {
  tracking_number: string; status: string; status_label: string;
  recipient: string; recipient_phone: string; destination: string;
  courier: string | null; cod_minor: string; my_margin_minor: string;
  label_ready: boolean; cancel_requested: boolean;
  reference: string | null; created_at: string; eta_at: string | null;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }

/** A booking taken in but not priced yet — no tracking number, so not a Row. */
interface Draft {
  id: string; reference: string; status: string; note: string;
  recipient_name: string; recipient_phone: string;
  city_label: string | null; tracking_number: string | null; created_at: string;
}

const STATUSES = [
  'CONFIRMED', 'PICKUP_REQUESTED', 'PICKED_UP', 'IN_TRANSIT', 'AT_HUB',
  'OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'DELIVERED', 'RETURNING', 'RETURNED', 'FAILED',
];

export default function SellerShipments() {
  const [params, setParams] = useSearchParams();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [nonce, setNonce] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const toast = useToast();
  const debounced = useDebounced(search);

  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? 1);

  useEffect(() => {
    const query = new URLSearchParams({ page: String(page), per_page: '25' });
    if (status) query.set('status', status);
    if (debounced.trim()) query.set('q', debounced.trim());
    setLoading(true);
    api<Res>(`/v1/seller/shipments?${query}`)
      .then(setRes).catch(setError).finally(() => setLoading(false));
  }, [status, page, debounced, nonce]);

  useEffect(() => { api<Draft[]>('/v1/seller/order-drafts').then(setDrafts).catch(() => setDrafts([])); }, [nonce]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  return (
    <Page title="Shipments" actions={<>
      <button className="btn" disabled={!res?.data.length} onClick={() => downloadCsv((res?.data ?? []) as unknown as Record<string, unknown>[], 'shipments')}>Export CSV</button>
      <Link className="btn primary" to="/seller/new">New delivery</Link>
    </>}>
      {drafts.length > 0 ? (
        <div className="card" style={{ borderColor: 'var(--amber)', marginBottom: 16 }}>
          <h3>Pending bookings <span className="hint">{drafts.filter((d) => d.status === 'OPEN').length} waiting</span></h3>
          <p className="hint" style={{ marginTop: -2 }}>
            Taken in at the counter but not priced yet — the delivery town is not on our zone list. Nothing needs to be
            re-entered; the sender is texted the tracking number the moment our team confirms the charge.
          </p>
          <div className="tablewrap" style={{ marginTop: 10 }}>
            <table>
              <thead><tr><th>Reference</th><th>Recipient</th><th>Town</th><th>Status</th><th>Taken</th></tr></thead>
              <tbody>
                {drafts.map((d) => (
                  <tr key={d.id}>
                    <td className="mono">{d.reference}</td>
                    <td>{d.recipient_name}<div className="hint mono">{d.recipient_phone}</div></td>
                    <td>{d.city_label ?? <span className="hint">—</span>}</td>
                    <td>
                      {d.tracking_number
                        ? <Link className="mono" to={`/seller/shipments/${d.tracking_number}`}>{d.tracking_number}</Link>
                        : <Badge tone="warn">waiting</Badge>}
                      <div className="hint">{d.note}</div>
                    </td>
                    <td className="hint">{when(d.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="filters">
        <input
          style={{ maxWidth: 300 }}
          placeholder="Tracking number, recipient, phone, your reference"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search shipments"
        />
        <select style={{ maxWidth: 200 }} value={status} onChange={(e) => update('status', e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
        </select>
        {loading ? <Spinner /> : null}
      </div>

      {error ? <ErrorNote error={error} /> : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Tracking number</th><th>Status</th><th>Recipient</th><th>Destination</th>
              <th>Courier</th><th style={{ textAlign: 'right' }}>COD</th>
              <th style={{ textAlign: 'right' }}>Your margin</th><th>Created</th><th></th>
            </tr>
          </thead>
          <tbody>
            {!res?.data.length ? (
              <tr><td colSpan={9} className="empty">
                {loading ? 'Loading…' : 'No shipments match this filter.'}
              </td></tr>
            ) : res.data.map((r) => (
              <tr key={r.tracking_number}>
                <td><Link className="mono" to={`/seller/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                <td><Badge tone={statusTone(r.status)}>{r.status_label}</Badge></td>
                <td>{r.recipient}<div className="hint mono">{r.recipient_phone}</div></td>
                <td>{r.destination}</td>
                <td>{r.courier ?? '—'}
                  {r.label_ready === false ? <div className="hint">waybill pending</div> : null}</td>
                <td className="num">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                <td className="num">{money(r.my_margin_minor)}</td>
                <td className="mono" style={{ fontSize: 12 }}>{when(r.created_at)}</td>
                <td>{r.cancel_requested
                  ? <span className="hint">Cancellation requested</span>
                  : ['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'].includes(r.status)
                    ? <button className="btn sm danger" onClick={() => setCancelling(r)}>Request cancel</button>
                    : ['DELIVERY_ATTEMPTED', 'FAILED'].includes(r.status) ? <Link className="btn sm primary" to="/seller/returns">Decide</Link> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Confirm
        open={Boolean(cancelling)} requireReason confirmLabel="Send request"
        title={`Ask us to cancel ${cancelling?.tracking_number ?? ''}?`}
        body="Our team confirms it with the courier and answers you here. Nothing is charged if the cancellation is approved before pickup."
        onCancel={() => setCancelling(null)}
        onConfirm={async (reason) => {
          const row = cancelling!; setCancelling(null); setError(null);
          try { await api(`/v1/seller/shipments/${row.tracking_number}/cancel-request`, { method: 'POST', body: { reason } }); toast.ok('Cancellation requested', row.tracking_number); setNonce((n) => n + 1); }
          catch (e) { setError(e); }
        }}
      />

      {res ? (
        <Pager
          page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total}
          onPage={(p) => update('page', String(p))}
        />
      ) : null}
    </Page>
  );
}
