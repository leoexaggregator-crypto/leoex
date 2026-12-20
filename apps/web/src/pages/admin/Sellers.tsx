import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, day } from '../../api';
import { useAuth } from '../../auth';
import { FormModal, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Avatar, Badge, Confirm, ErrorNote, Pager, Spinner, useDebounced } from '../../components/ui';

interface Row {
  id: number; business_name: string; owner_name: string; phone: string; email: string | null;
  status: string; plan: string | null; branches: number; orders: number; created_at: string; is_test?: boolean;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }

const TONE: Record<string, string> = {
  APPROVED: 'go', PENDING: 'warn', REJECTED: 'bad', SUSPENDED: 'bad', DISABLED: '',
};

export default function AdminSellers() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const debounced = useDebounced(search);
  const [pending, setPending] = useState<{ row: Row; status: string } | null>(null);
  const [approving, setApproving] = useState<Row | null>(null);
  const plans = useOptions<{ id: number; name: string; is_default?: boolean }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));

  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';

  // The typed text lives in the address, so a new search starts on page 1
  // (page 3 of a two-row result is an empty table) and coming back from a
  // seller's page returns to the same search.
  useEffect(() => {
    const typed = debounced.trim();
    if (typed === q) return;
    const next = new URLSearchParams(params);
    if (typed) next.set('q', typed); else next.delete('q');
    next.delete('page');
    setParams(next, { replace: true });
    // Only the settled text moves the address; `params` changing must not re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  // Answers can arrive out of order while someone is typing; only the latest one is shown.
  const latest = useRef(0);
  const load = useCallback(() => {
    const query = new URLSearchParams({ page: String(page), per_page: '25' });
    if (status) query.set('status', status);
    if (q) query.set('q', q);
    const ticket = ++latest.current;
    setError(null);
    api<Res>(`/v1/admin/sellers?${query}`)
      .then((r) => { if (ticket === latest.current) setRes(r); })
      .catch((e) => { if (ticket === latest.current) setError(e); });
  }, [status, page, q]);

  useEffect(load, [load]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  const apply = async (reason: string) => {
    if (!pending) return;
    setBusy(true); setError(null);
    try {
      await api(`/v1/admin/sellers/${pending.row.id}/status`, {
        method: 'POST', body: { status: pending.status, reason: reason || undefined },
      });
      setPending(null);
      load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="Sellers">
      <div className="filters">
        <input style={{ maxWidth: 280 }} placeholder="Business name, owner, phone or email"
          value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search sellers" />
        <select style={{ maxWidth: 180 }} value={status} onChange={(e) => update('status', e.target.value)}>
          <option value="">All statuses</option>
          {['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DISABLED'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        {busy ? <Spinner /> : null}
      </div>

      {error ? <ErrorNote error={error} /> : null}

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Business</th><th>Owner</th><th>Contact</th><th>Plan</th>
              <th style={{ textAlign: 'right' }}>Branches</th>
              <th style={{ textAlign: 'right' }}>Orders</th>
              <th>Status</th><th>Joined</th><th></th></tr>
          </thead>
          <tbody>
            {!res?.data.length ? (
              <tr><td colSpan={9} className="empty">{q ? `No seller matches “${q}”.` : 'No sellers match this filter.'}</td></tr>
            ) : res.data.map((r) => (
              <tr key={r.id}>
                <td><span className="who"><Avatar name={r.business_name} /><strong><Link to={`/admin/sellers/${r.id}`}>{r.business_name}</Link></strong>{r.is_test ? <Badge tone="warn">test</Badge> : null}</span></td>
                <td>{r.owner_name}</td>
                <td className="mono" style={{ fontSize: 12 }}>{r.phone}<div className="hint">{r.email}</div></td>
                <td>{r.plan ?? <span className="hint">none</span>}</td>
                <td className="num">{r.branches}</td>
                <td className="num">{r.orders}</td>
                <td><Badge tone={TONE[r.status] ?? ''}>{r.status}</Badge></td>
                <td className="mono" style={{ fontSize: 12 }}>{day(r.created_at)}</td>
                <td>
                  {can('seller.approve') ? (
                    <div className="row" style={{ gap: 5, flexWrap: 'nowrap' }}>
                      {r.status !== 'APPROVED' ? (
                        <button className="btn sm" onClick={() => setApproving(r)}>Approve</button>
                      ) : (
                        <button className="btn sm danger" onClick={() => setPending({ row: r, status: 'SUSPENDED' })}>Suspend</button>
                      )}
                      {r.status === 'PENDING' ? (
                        <button className="btn sm danger" onClick={() => setPending({ row: r, status: 'REJECTED' })}>Reject</button>
                      ) : null}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {res ? <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total}
        onPage={(p) => update('page', String(p))} /> : null}

      <FormModal
        open={Boolean(approving)}
        title={`Approve ${approving?.business_name ?? ''}`}
        description="They can book deliveries the moment you save. Pick the pricing plan they signed up for — it decides every rate they see."
        fields={[{ name: 'planId', label: 'Pricing plan', type: 'select', required: true, options: plans, hint: 'Can be changed later from the seller page' }]}
        initial={{ planId: plans[0]?.value ?? '' }}
        endpoint={`/v1/admin/sellers/${approving?.id}/status`}
        submitLabel="Approve seller"
        transform={(v) => ({ status: 'APPROVED', planId: Number(v.planId) })}
        onClose={() => setApproving(null)} onSaved={() => { setApproving(null); load(); }}
      />

      <Confirm
        open={Boolean(pending)}
        danger={pending?.status !== 'APPROVED'}
        title={`${pending?.status === 'APPROVED' ? 'Approve' : pending?.status === 'REJECTED' ? 'Reject' : 'Suspend'} ${pending?.row.business_name ?? ''}`}
        body={
          pending?.status === 'APPROVED'
            ? 'They will be able to create shipments immediately. If no pricing plan is assigned, the default plan is applied.'
            : 'They will not be able to create new shipments. Existing shipments continue. The reason is recorded and is what you will be asked about later.'
        }
        requireReason={pending?.status !== 'APPROVED'}
        onCancel={() => setPending(null)}
        onConfirm={apply}
      />
    </Page>
  );
}
