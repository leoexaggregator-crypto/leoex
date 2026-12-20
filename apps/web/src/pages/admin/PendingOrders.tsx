import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, grams, money, newIdempotencyKey, when } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Pager, Spinner } from '../../components/ui';
import { CityPicker } from '../../components/CityPicker';
import { RowActions } from '../../components/Form';
import { useToast } from '../../components/Toast';

interface Row {
  id: string; reference: string; status: string;
  reason_code: string; reason: string;
  seller: string; seller_id: number; branch: string | null;
  recipient_name: string; recipient_phone: string;
  city_label: string | null; dest_city_id: number | null; city_has_zone: boolean;
  weight_grams: number; cod_minor: string;
  converted_tracking_number: string | null; resolution_note: string | null;
  created_at: string; resolved_at: string | null;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }
interface City { id: number; name: string; district: string | null }
interface QuoteOption {
  service_id: number; courier_name: string; service_name: string;
  customer_charge_minor: string;
}

/** What actually stopped the booking, in the words staff use for it. */
const REASON: Record<string, { label: string; tone: string }> = {
  CREDIT_LIMIT_EXCEEDED: { label: 'over credit limit', tone: 'bad' },
  SERVICE_UNAVAILABLE_FOR_ROUTE: { label: 'no carrier', tone: 'warn' },
  DESTINATION_REQUIRED: { label: 'town not listed', tone: 'warn' },
  CITY_NOT_FOUND: { label: 'town not listed', tone: 'warn' },
  COUNTRY_NOT_SERVED: { label: 'country not served', tone: 'warn' },
  NO_PRICING_PLAN: { label: 'no pricing plan', tone: 'bad' },
  BRANCH_ADDRESS_MISSING: { label: 'branch has no address', tone: 'bad' },
};

const TABS = [
  { key: 'OPEN', label: 'Waiting' },
  { key: 'CONVERTED', label: 'Booked' },
  { key: 'DISCARDED', label: 'Dropped' },
] as const;

/**
 * Bookings the counter could not price, and the one screen that finishes them.
 *
 * Almost every row is the same story: a town that is not mapped to a zone, so
 * no carrier quoted and the booking was parked rather than lost. The fix is to
 * map the city on the Geo screen (or pick the right one here, when the counter
 * typed a spelling we do not carry), price it, and release it. The customer was
 * already texted a PND reference and is waiting on the tracking number.
 */
export default function PendingOrders() {
  const { can } = useAuth();
  const toast = useToast();
  const [status, setStatus] = useState<(typeof TABS)[number]['key']>('OPEN');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cities, setCities] = useState<City[]>([]);
  const [working, setWorking] = useState<Row | null>(null);
  const [dropping, setDropping] = useState<Row | null>(null);

  const load = useCallback(() => {
    api<Res>(`/v1/admin/order-drafts?status=${status}&page=${page}&per_page=25${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)
      .then(setRes).catch(setError);
  }, [status, page, q]);
  useEffect(load, [load]);
  useEffect(() => { api<City[]>('/v1/public/cities').then(setCities).catch(() => setCities([])); }, []);

  if (error && !res) return <Page title="Pending bookings"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Pending bookings"><Spinner /></Page>;

  const editable = can('order.create');

  return (
    <Page title="Pending bookings"
      crumb={[{ label: 'Shipments', to: '/admin/shipments' }, { label: 'Pending' }]}
      description="Parcels taken in at a counter that nothing could price — almost always a delivery town with no zone. The address and the parcel are exactly as they were typed; price one and it becomes an ordinary shipment, and the sender is texted the tracking number.">
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      <div className="row" style={{ marginBottom: 14, gap: 8, alignItems: 'center' }}>
        {TABS.map((t) => (
          <button key={t.key} className={`btn ${status === t.key ? 'primary' : ''}`}
            onClick={() => { setStatus(t.key); setPage(1); }}>{t.label}</button>
        ))}
        <input style={{ marginLeft: 'auto', maxWidth: 260 }} value={q} placeholder="Name, phone or town…"
          onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Reference</th><th>Seller</th><th>Recipient</th><th>Destination</th>
              <th style={{ textAlign: 'right' }}>COD</th><th>Held because</th><th>Taken</th><th></th></tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={8} className="empty">
                {status === 'OPEN' ? 'Nothing waiting. Every booking taken at a counter was priced.' : 'Nothing here yet.'}
              </td></tr>
            ) : res.data.map((r) => (
              <tr key={r.id}>
                <td><span className="mono">{r.reference}</span>
                  {r.converted_tracking_number
                    ? <div><Link className="mono hint" to={`/admin/shipments/${r.converted_tracking_number}`}>{r.converted_tracking_number}</Link></div>
                    : null}</td>
                <td>{r.seller}{r.branch ? <div className="hint">{r.branch}</div> : null}</td>
                <td>{r.recipient_name}<div className="hint mono">{r.recipient_phone}</div></td>
                <td>{r.city_label ?? <span className="hint">—</span>}
                  <div className="hint">{grams(r.weight_grams)}</div>
                  {r.dest_city_id && !r.city_has_zone ? <div><Badge tone="bad">no zone</Badge></div> : null}
                  {!r.dest_city_id ? <div><Badge tone="warn">not on the city list</Badge></div> : null}</td>
                <td className="num">{r.cod_minor === '0' ? '—' : money(r.cod_minor)}</td>
                <td>
                  {REASON[r.reason_code]
                    ? <Badge tone={REASON[r.reason_code]!.tone}>{REASON[r.reason_code]!.label}</Badge>
                    : null}
                  <div className="hint">{r.reason}</div>
                </td>
                <td className="hint">{when(r.created_at)}</td>
                <td>{r.status === 'OPEN' && editable ? (
                  <RowActions>
                    <button className="btn sm primary" onClick={() => setWorking(r)}>Price and book</button>
                    <button className="btn sm danger" onClick={() => setDropping(r)}>Drop</button>
                  </RowActions>
                ) : r.resolution_note ? <span className="hint">{r.resolution_note}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total} onPage={setPage} />

      {working ? (
        <ReleaseModal
          row={working} cities={cities}
          onClose={() => setWorking(null)}
          onBooked={(tn) => { setWorking(null); toast.ok('Booked', tn); load(); }}
        />
      ) : null}

      <Confirm
        open={Boolean(dropping)} danger requireReason
        title={`Drop ${dropping?.reference ?? ''}?`}
        body="The booking is closed without ever becoming a shipment. Everything typed at the counter stays on the record, so it can still be read back — but the sender was told we had their parcel, so tell them why before dropping it."
        onCancel={() => setDropping(null)}
        onConfirm={async (reason) => {
          const r = dropping!; setDropping(null); setError(null);
          try { await api(`/v1/admin/order-drafts/${r.id}/discard`, { method: 'POST', body: { reason } }); toast.ok('Dropped', r.reference); load(); }
          catch (e) { setError(e); }
        }}
      />
    </Page>
  );
}

/**
 * Price it, then release it.
 *
 * The quote is asked for explicitly rather than on open: a draft sitting in
 * the queue for a week is worth nothing until someone has actually mapped the
 * city, and a stale price shown on arrival invites a click that fails.
 */
function ReleaseModal({ row, cities, onClose, onBooked }: {
  row: Row; cities: City[]; onClose: () => void; onBooked: (trackingNumber: string) => void;
}) {
  const [cityId, setCityId] = useState<number | ''>(row.dest_city_id ?? '');
  const [options, setOptions] = useState<QuoteOption[] | null>(null);
  const [excluded, setExcluded] = useState<{ courierName: string; reason: string }[]>([]);
  const [chosen, setChosen] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The convert endpoint is idempotent: a retry or a double click with the
  // same choice replays the first booking instead of making a second one. The
  // server refuses one key reused with a different body, so a new choice of
  // city, carrier or note gets a new key.
  const idemKey = useRef(newIdempotencyKey());
  useEffect(() => { idemKey.current = newIdempotencyKey(); }, [cityId, chosen, note]);

  const quote = async () => {
    setBusy(true); setError(null); setOptions(null); setChosen('');
    try {
      const r = await api<{ options: QuoteOption[]; excluded: { courierName: string; reason: string }[] }>(
        `/v1/admin/order-drafts/${row.id}/quote`, { method: 'POST', body: cityId === '' ? {} : { cityId: Number(cityId) } },
      );
      setOptions(r.options); setExcluded(r.excluded);
      if (r.options.length === 1) setChosen(r.options[0]!.service_id);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const release = async () => {
    if (chosen === '') return;
    setBusy(true); setError(null);
    try {
      const created = await api<{ tracking_number: string }>(`/v1/admin/order-drafts/${row.id}/convert`, {
        method: 'POST', headers: { 'Idempotency-Key': idemKey.current },
        body: { courierServiceId: Number(chosen), ...(cityId === '' ? {} : { cityId: Number(cityId) }), note: note.trim() || undefined },
      });
      onBooked(created.tracking_number);
    } catch (e) { setError(e); setBusy(false); }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
        <h3>{row.reference} — {row.recipient_name}</h3>
        <p className="sub">
          {row.city_label ? <>Typed at the counter as <strong>{row.city_label}</strong>. </> : null}
          Held because: {row.reason}
        </p>

        {row.reason_code === 'CREDIT_LIMIT_EXCEEDED' ? (
          <div className="note warn" style={{ marginTop: 10 }}>
            <strong>Held on credit, not on pricing.</strong> Booking it now goes through the same credit check and will
            be refused again unless the account has been settled or the limit raised. Fix that on the seller first —
            <Link to={`/admin/sellers/${row.seller_id}`}> open {row.seller}</Link>.
          </div>
        ) : null}

        <label className="f" style={{ marginTop: 12 }}><span>Delivery city</span>
          <CityPicker cities={cities} value={cityId} onChange={(id) => { setCityId(id); setOptions(null); setChosen(''); }} />
        </label>
        <p className="hint" style={{ marginTop: -6 }}>
          Map the town to a zone on the Geo screen first if it is missing. Pick a different city here only when the
          counter's spelling was the problem — the address on the parcel is not changed.
        </p>

        <button className="btn" style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
          onClick={quote} disabled={busy || cityId === ''}>
          {busy && !options ? <Spinner /> : 'Get prices'}
        </button>

        {options ? (
          options.length === 0 ? (
            <div className="note warn" style={{ marginTop: 12 }}>
              <strong>Still no carrier for this route.</strong>
              <ul style={{ margin: '6px 0 0 16px', fontSize: 12.5 }}>
                {excluded.map((x, i) => <li key={i}>{x.courierName}: {x.reason}</li>)}
              </ul>
            </div>
          ) : (
            <div className="stack" style={{ gap: 8, marginTop: 12 }}>
              {options.map((o) => (
                <button type="button" key={o.service_id} className={`opt ${chosen === o.service_id ? 'sel' : ''}`}
                  onClick={() => setChosen(o.service_id)}>
                  <div className="spread">
                    <div><div style={{ fontWeight: 700 }}>{o.courier_name}</div><div className="hint">{o.service_name}</div></div>
                    <div className="price">{money(o.customer_charge_minor)}</div>
                  </div>
                </button>
              ))}
            </div>
          )
        ) : null}

        <label className="f" style={{ marginTop: 12 }}><span>Note (optional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Mapped Kotadeniyawa to Gampaha zone" />
        </label>

        {error ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}

        <div className="row" style={{ gap: 8, marginTop: 4 }}>
          <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={onClose}>Cancel</button>
          <button className="btn primary" style={{ flex: 2, justifyContent: 'center' }} onClick={release} disabled={busy || chosen === ''}>
            {busy && options ? <Spinner /> : 'Book it'}
          </button>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>
          The sender is texted the tracking number as soon as this is booked.
        </p>
      </div>
    </div>
  );
}
