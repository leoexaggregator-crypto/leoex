import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Pager, Spinner, useDebounced } from '../../components/ui';

interface Row {
  id: string; actor: string; actor_email: string | null;
  entity_type: string; entity_id: string | null; action: string;
  is_sensitive: boolean; old_value: unknown; new_value: unknown;
  ip: string | null; at: string;
}
interface Res { data: Row[]; meta: { page: number; per_page: number; total: number } }

export default function AdminAudit() {
  const [params, setParams] = useSearchParams();
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const debounced = useDebounced(search);

  const sensitive = params.get('sensitive') === 'true';
  const page = Number(params.get('page') ?? 1);

  useEffect(() => {
    const query = new URLSearchParams({ page: String(page), per_page: '30' });
    if (sensitive) query.set('sensitive', 'true');
    if (debounced.trim()) query.set('q', debounced.trim());
    api<Res>(`/v1/admin/audit-logs?${query}`).then(setRes).catch(setError);
  }, [sensitive, page, debounced]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  if (error) return <Page title="Audit log"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Audit log">
      <div className="note" style={{ marginBottom: 14 }}>
        Append-only. The database rejects any update or delete on this table, so what is here is what
        happened.
      </div>

      <div className="filters">
        <input style={{ maxWidth: 260 }} placeholder="Filter by action"
          value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Filter audit log" />
        <label className="row" style={{ gap: 6, fontSize: 13 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={sensitive}
            onChange={(e) => update('sensitive', e.target.checked ? 'true' : '')} />
          Sensitive changes only
        </label>
      </div>

      {!res ? <Spinner /> : (
        <>
          <div className="tablewrap">
            <table>
              <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Entity</th><th>IP</th><th></th></tr></thead>
              <tbody>
                {res.data.length === 0 ? (
                  <tr><td colSpan={6} className="empty">Nothing recorded yet.</td></tr>
                ) : res.data.map((r) => (
                  <tr key={r.id}>
                    <td className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{when(r.at)}</td>
                    <td>{r.actor}<div className="hint">{r.actor_email}</div></td>
                    <td>
                      <span className="mono" style={{ fontSize: 12 }}>{r.action}</span>
                      {r.is_sensitive ? <div><Badge tone="warn">sensitive</Badge></div> : null}
                    </td>
                    <td className="hint">{r.entity_type}{r.entity_id ? ` #${r.entity_id}` : ''}</td>
                    <td className="mono hint" style={{ fontSize: 11 }}>{r.ip ?? '—'}</td>
                    <td>
                      <button className="btn sm" onClick={() => setOpen(open === r.id ? null : r.id)}>
                        {open === r.id ? 'Hide' : 'Diff'}
                      </button>
                      {open === r.id ? (
                        <pre style={{
                          marginTop: 8, fontSize: 11, fontFamily: 'var(--mono)',
                          background: 'var(--surface-2)', padding: 10, borderRadius: 6,
                          maxWidth: 420, overflowX: 'auto', whiteSpace: 'pre-wrap',
                        }}>
{`before ${JSON.stringify(r.old_value ?? null)}
after  ${JSON.stringify(r.new_value ?? null)}`}
                        </pre>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={res.meta.page} perPage={res.meta.per_page} total={res.meta.total}
            onPage={(p) => update('page', String(p))} />
        </>
      )}
    </Page>
  );
}
