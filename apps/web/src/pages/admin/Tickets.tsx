import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, when } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { human } from '../../components/human';

const PRIORITY_TONE: Record<string, string> = { URGENT: 'bad', HIGH: 'warn', NORMAL: '', LOW: '' };
const STATUS_TONE = (s: string) => (s === 'RESOLVED' || s === 'CLOSED' ? 'go' : s === 'OPEN' ? 'warn' : 'info');
const CATEGORIES = ['DELIVERY_ISSUE', 'COURIER_ISSUE', 'PAYMENT_ISSUE', 'COD_ISSUE', 'SELLER_ISSUE', 'TECHNICAL_ISSUE', 'OTHER']
  .map((v) => ({ value: v, label: human(v) }));

export function SupportTickets() {
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState(false);

  const columns: Column<Record<string, string | number>>[] = [
    { key: 'ref', header: 'Ticket', render: (r) => <><Link className="mono" to={`/admin/tickets/${r.id}`}>{r.reference}</Link><div className="hint">{r.subject}</div></> },
    { key: 'cat', header: 'Category', render: (r) => <Badge plain>{human(String(r.category))}</Badge> },
    { key: 'pri', header: 'Priority', render: (r) => <Badge tone={PRIORITY_TONE[String(r.priority)] ?? ''}>{human(String(r.priority))}</Badge> },
    { key: 'contact', header: 'Raised by', render: (r) => String(r.contact ?? '—') },
    { key: 'assigned', header: 'Assigned', render: (r) => <span className="hint">{r.assigned_to ?? 'Unassigned'}</span> },
    { key: 'age', header: 'Age', numeric: true, render: (r) => <span style={{ color: Number(r.age_hours) > 48 ? 'var(--rust)' : undefined }}>{r.age_hours} h</span> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={STATUS_TONE(String(r.status))}>{human(String(r.status))}</Badge> },
    { key: 'a', header: '', width: 80, render: (r) => <RowActions><Link className="btn sm" to={`/admin/tickets/${r.id}`}>Open</Link></RowActions> },
  ];

  return (
    <>
      <DataPage
        title="Support tickets"
        description="Urgent first, then oldest."
        endpoint="/v1/admin/tickets"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        searchPlaceholder="Reference or subject"
        filters={[
          { key: 'status', label: 'All statuses', options: ['OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'RESOLVED', 'CLOSED'].map((v) => ({ value: v, label: human(v) })) },
          { key: 'priority', label: 'Any priority', options: ['URGENT', 'HIGH', 'NORMAL', 'LOW'].map((v) => ({ value: v, label: human(v) })) },
          { key: 'category', label: 'Any category', options: CATEGORIES },
        ]}
        actions={<button className="btn primary" onClick={() => setCreating(true)}>New ticket</button>}
        banner={(raw) => {
          const summary = (raw.summary as { status: string; count: number }[]) ?? [];
          if (!summary.length) return null;
          return (
            <div className="grid g4" style={{ marginBottom: 14 }}>
              {summary.map((s) => (
                <div className="stat" key={s.status}><div className="k">{human(s.status)}</div><div className="v">{s.count}</div></div>
              ))}
            </div>
          );
        }}
        emptyTitle="No tickets" emptyHint="Support requests raised by sellers, customers or staff appear here."
      />
      <FormModal
        open={creating}
        title="New ticket"
        fields={[
          { name: 'category', label: 'Category', type: 'select', required: true, half: true, options: CATEGORIES },
          { name: 'priority', label: 'Priority', type: 'select', half: true, options: ['LOW', 'NORMAL', 'HIGH', 'URGENT'].map((v) => ({ value: v, label: human(v) })) },
          { name: 'subject', label: 'Subject', required: true },
          { name: 'trackingNumber', label: 'Tracking number', half: true, placeholder: 'LEO-2026-000001', hint: 'Optional — links the parcel' },
          { name: 'contactName', label: 'Contact name', half: true },
          { name: 'contactPhone', label: 'Contact phone', half: true },
          { name: 'body', label: 'Details', type: 'textarea', required: true },
        ]}
        initial={{ priority: 'NORMAL' }}
        endpoint="/v1/admin/tickets"
        onClose={() => setCreating(false)} onSaved={() => setRefresh((n) => n + 1)}
      />
    </>
  );
}

interface Ticket {
  id: string; reference: string; category: string; priority: string; status: string;
  subject: string; body: string; contact: { name: string | null; phone: string | null; email: string | null };
  tracking_number: string | null; created_at: string; resolved_at: string | null;
  messages: { id: string; author: string; is_internal: boolean; body: string; created_at: string }[];
}

export function TicketDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload } = useResource<Ticket>(`/v1/admin/tickets/${id}`);
  const [reply, setReply] = useState('');
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const admins = useOptions<{ id: string; name: string }>('/v1/admin/users?per_page=100', (u) => ({ value: u.id, label: u.name }));

  if (error) return <Page title="Ticket"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Ticket"><Spinner /></Page>;

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true); setActionError(null);
    try { await fn(); toast.ok(okMsg); reload(); } catch (e) { setActionError(e); } finally { setBusy(false); }
  };
  const setStatus = (status: string) => act(() => api(`/v1/admin/tickets/${id}`, { method: 'PATCH', body: { status } }), `Marked ${status.replace(/_/g, ' ').toLowerCase()}`);

  return (
    <Page title={data.reference} crumb={[{ label: 'Support tickets', to: '/admin/tickets' }, { label: data.reference }]}
      description={data.subject}
      actions={can('ticket.manage') ? (
        <>
          {data.status !== 'RESOLVED' && data.status !== 'CLOSED' ? <button className="btn primary" disabled={busy} onClick={() => setStatus('RESOLVED')}>Resolve</button> : null}
          {data.status === 'RESOLVED' ? <button className="btn" disabled={busy} onClick={() => setStatus('CLOSED')}>Close</button> : null}
          {data.status === 'RESOLVED' || data.status === 'CLOSED' ? <button className="btn" disabled={busy} onClick={() => setStatus('OPEN')}>Reopen</button> : null}
        </>
      ) : null}>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(260px,1fr)' }}>
        <div className="stack">
          <div className="card">
            <div className="row" style={{ gap: 8, marginBottom: 10 }}>
              <Badge tone={STATUS_TONE(data.status)}>{human(data.status)}</Badge>
              <Badge tone={PRIORITY_TONE[data.priority] ?? ''}>{human(data.priority)}</Badge>
              <Badge plain>{human(data.category)}</Badge>
              <span className="hint" style={{ marginLeft: 'auto' }}>{when(data.created_at)}</span>
            </div>
            <p style={{ fontSize: 14, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{data.body}</p>
          </div>

          {data.messages.map((m) => (
            <div className="card" key={m.id} style={{ borderLeft: m.is_internal ? '3px solid var(--amber)' : '3px solid var(--pine)' }}>
              <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                <strong style={{ fontSize: 13 }}>{m.author}</strong>
                {m.is_internal ? <Badge tone="warn">internal note</Badge> : <Badge tone="go">reply</Badge>}
                <span className="hint" style={{ marginLeft: 'auto' }}>{when(m.created_at)}</span>
              </div>
              <p style={{ fontSize: 13.5, whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{m.body}</p>
            </div>
          ))}

          {can('ticket.manage') ? (
            <div className="card">
              <h3>{internal ? 'Internal note' : 'Reply to the person'}</h3>
              <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)}
                placeholder={internal ? 'Visible to staff only' : 'Sent to the person who raised this'} />
              <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                <label className="row" style={{ gap: 7, fontSize: 13 }}>
                  <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
                </label>
                <button className="btn primary" disabled={busy || reply.trim().length < 2} onClick={() => act(async () => {
                  await api(`/v1/admin/tickets/${id}/reply`, { method: 'POST', body: { body: reply.trim(), isInternal: internal } });
                  setReply('');
                }, internal ? 'Note added' : 'Reply sent')}>{internal ? 'Add note' : 'Send reply'}</button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="stack">
          <div className="card">
            <h3>Details</h3>
            <dl className="kv">
              <dt>Raised by</dt><dd>{data.contact.name ?? '—'}{data.contact.phone ? <div className="hint mono">{data.contact.phone}</div> : null}{data.contact.email ? <div className="hint">{data.contact.email}</div> : null}</dd>
              <dt>Parcel</dt><dd>{data.tracking_number ? <Link className="mono" to={`/admin/shipments/${data.tracking_number}`}>{data.tracking_number}</Link> : '—'}</dd>
              <dt>Resolved</dt><dd>{when(data.resolved_at)}</dd>
            </dl>
          </div>
          {can('ticket.manage') ? (
            <div className="card">
              <h3>Assign</h3>
              <select disabled={busy} defaultValue="" onChange={(e) => e.target.value && act(() => api(`/v1/admin/tickets/${id}/assign`, { method: 'POST', body: { userId: e.target.value } }), 'Assigned')}>
                <option value="">Choose a colleague…</option>
                {admins.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </select>
              <h3 style={{ marginTop: 16 }}>Priority</h3>
              <select disabled={busy} value={data.priority} onChange={(e) => act(() => api(`/v1/admin/tickets/${id}`, { method: 'PATCH', body: { priority: e.target.value } }), 'Priority updated')}>
                {['LOW', 'NORMAL', 'HIGH', 'URGENT'].map((p) => <option key={p} value={p}>{human(p)}</option>)}
              </select>
            </div>
          ) : null}
        </div>
      </div>
    </Page>
  );
}
