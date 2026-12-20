import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Pager, Spinner } from '../../components/ui';
import { downloadCsv } from '../../components/csv';

interface Row {
  tracking_number: string; recipient: string; courier: string;
  expected_minor: string; collected_minor: string; status: string;
  collected_at: string | null; remitted_at: string | null;
}
interface Res {
  data: Row[];
  meta: { page: number; per_page: number; total: number };
  summary: { status: string; count: number; expected_minor: string; collected_minor: string }[];
}

const TONE: Record<string, string> = {
  PENDING: '', COLLECTED: 'info', IN_REMITTANCE: 'info',
  REMITTED: 'go', SETTLED: 'go', DISPUTED: 'bad', FAILED: 'bad',
  RETURNED: 'warn', WRITTEN_OFF: 'bad',
};

/** A parcel whose sender paid the delivery charge across the counter. */
interface TillRow {
  tracking_number: string; recipient: string | null; city: string | null;
  collected_minor: string; yours_minor: string; owed_minor: string;
  status: string; created_at: string;
}

export default function SellerCod() {
  const [res, setRes] = useState<Res | null>(null);
  const [till, setTill] = useState<TillRow[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    api<Res>(`/v1/seller/cod?page=${page}&per_page=25`).then(setRes).catch(setError);
  }, [page]);
  // A side section, so a failure here must not take the COD list down with it.
  useEffect(() => { api<TillRow[]>('/v1/seller/counter-cash').then(setTill).catch(() => setTill([])); }, []);

  const tillTotals = till.reduce((acc, r) => ({
    collected: acc.collected + BigInt(r.collected_minor),
    yours: acc.yours + BigInt(r.yours_minor),
    owed: acc.owed + BigInt(r.owed_minor),
  }), { collected: 0n, yours: 0n, owed: 0n });

  if (error) return <Page title="Cash on delivery"><ErrorNote error={error} /></Page>;
  if (!res) return <Page title="Cash on delivery"><Spinner /></Page>;

  return (
    <Page title="Cash on delivery" actions={<button className="btn" disabled={!res.data.length} onClick={() => downloadCsv(res.data as unknown as Record<string, unknown>[], 'cod')}>Export CSV</button>}>
      <div className="note" style={{ marginBottom: 16 }}>
        Money becomes payable to you only once the carrier has <strong>remitted and it has been
        reconciled</strong> — not when the parcel is delivered. That gap is normal and is what stops
        a carrier paying late from becoming your problem.
      </div>

      {res.summary.length ? (
        <div className="grid g4" style={{ marginBottom: 18 }}>
          {res.summary.map((s) => (
            <div className="stat" key={s.status}>
              <div className="k">{s.status.replace(/_/g, ' ')}</div>
              <div className="v sm">{money(s.expected_minor)}</div>
              <div className="s">{s.count} parcel{s.count === 1 ? '' : 's'}</div>
            </div>
          ))}
        </div>
      ) : null}

      {till.length > 0 ? (
        <div className="card" style={{ marginBottom: 18, borderColor: 'var(--amber)' }} id="counter-cash">
          <h3>Cash you are holding <span className="hint">{till.length} parcel{till.length === 1 ? '' : 's'}</span></h3>
          <p className="hint" style={{ marginTop: -2 }}>
            Delivery charges your senders paid over the counter. You already have this money — your own margin inside it
            is yours to keep, and the rest is netted off your next settlement. This is usually the whole explanation for
            an outstanding balance on an account that never asked for credit.
          </p>
          <div className="grid g3" style={{ marginTop: 12, marginBottom: 12 }}>
            <div className="stat"><div className="k">You took</div><div className="v sm">{money(tillTotals.collected.toString())}</div></div>
            <div className="stat"><div className="k">Your margin</div><div className="v sm">{money(tillTotals.yours.toString())}</div><div className="s">yours to keep</div></div>
            <div className="stat"><div className="k">Held for us</div><div className="v sm">{money(tillTotals.owed.toString())}</div><div className="s">settled next payout</div></div>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Tracking number</th><th>Recipient</th><th>Town</th>
                  <th style={{ textAlign: 'right' }}>You took</th>
                  <th style={{ textAlign: 'right' }}>Ours</th>
                  <th>Booked</th></tr>
              </thead>
              <tbody>
                {till.map((r) => (
                  <tr key={r.tracking_number}>
                    <td><Link className="mono" to={`/seller/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                    <td>{r.recipient ?? <span className="hint">—</span>}</td>
                    <td>{r.city ?? <span className="hint">—</span>}</td>
                    <td className="num">{money(r.collected_minor)}</td>
                    <td className="num">{money(r.owed_minor)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Tracking number</th><th>Recipient</th><th>Carrier</th>
              <th style={{ textAlign: 'right' }}>Expected</th>
              <th style={{ textAlign: 'right' }}>Collected</th>
              <th>Status</th><th>Collected at</th>
            </tr>
          </thead>
          <tbody>
            {res.data.length === 0 ? (
              <tr><td colSpan={7} className="empty">No cash-on-delivery parcels yet.</td></tr>
            ) : res.data.map((r) => (
              <tr key={r.tracking_number}>
                <td><Link className="mono" to={`/seller/shipments/${r.tracking_number}`}>{r.tracking_number}</Link></td>
                <td>{r.recipient}</td>
                <td>{r.courier}</td>
                <td className="num">{money(r.expected_minor)}</td>
                <td className="num">{r.collected_minor === '0' ? '—' : money(r.collected_minor)}</td>
                <td><Badge tone={TONE[r.status] ?? ''}>{r.status.replace(/_/g, ' ')}</Badge></td>
                <td className="mono" style={{ fontSize: 12 }}>{when(r.collected_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total} onPage={setPage} />
    </Page>
  );
}
