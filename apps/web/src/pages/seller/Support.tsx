import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, when } from '../../api';
import { useResource } from '../../components/DataPage';
import { FormModal } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Ticket { id: string; reference: string; subject: string; category: string; priority: string; status: string; created_at: string; resolved_at: string | null }
interface Detail { id: string; reference: string; subject: string; body: string; category: string; status: string; created_at: string; messages: { id: string; author: string; body: string; created_at: string; mine: boolean }[] }

const TONE: Record<string, string> = { OPEN: 'warn', IN_PROGRESS: 'info', WAITING_ON_USER: 'warn', RESOLVED: 'go', CLOSED: '' };
const CATEGORIES = [
  { value: 'DELIVERY_ISSUE', label: 'A delivery problem' }, { value: 'COURIER_ISSUE', label: 'A carrier or rider' },
  { value: 'COD_ISSUE', label: 'Cash on delivery' }, { value: 'PAYMENT_ISSUE', label: 'A settlement or payment' },
  { value: 'TECHNICAL_ISSUE', label: 'The portal itself' }, { value: 'OTHER', label: 'Something else' },
];

export default function SellerSupport() {
  const [params] = useSearchParams();
  const { data, error, reload } = useResource<Ticket[]>('/v1/seller/tickets');
  const [creating, setCreating] = useState(Boolean(params.get('tracking')));

  if (error) return <Page title="Support"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Support"><Spinner /></Page>;

  return (
    <Page title="Support" description="Raise anything that needs a person. Quote the tracking number and we can see the whole history."
      actions={<button className="btn primary" onClick={() => setCreating(true)}>New ticket</button>}>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Reference</th><th>Subject</th><th>About</th><th>Status</th><th>Raised</th><th>Resolved</th></tr></thead>
          <tbody>
            {data.length === 0 ? <tr><td colSpan={6} className="empty">No tickets. Nothing has needed us yet.</td></tr>
              : data.map((t) => (
                <tr key={t.id}>
                  <td><Link className="mono" to={`/seller/support/${t.id}`}>{t.reference}</Link></td>
                  <td><strong>{t.subject}</strong></td>
                  <td className="hint">{t.category.replace(/_/g, ' ').toLowerCase()}</td>
                  <td><Badge tone={TONE[t.status] ?? ''}>{t.status.replace(/_/g, ' ').toLowerCase()}</Badge></td>
                  <td className="mono" style={{ fontSize: 12 }}>{when(t.created_at)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{when(t.resolved_at)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <FormModal
        open={creating} title="New support ticket"
        fields={[
          { name: 'category', label: 'What is it about?', type: 'select', required: true, options: CATEGORIES, half: true },
          { name: 'trackingNumber', label: 'Tracking number (if any)', half: true },
          { name: 'subject', label: 'Subject', required: true, placeholder: 'One line — what is wrong' },
          { name: 'body', label: 'Details', type: 'textarea', required: true, placeholder: 'What happened, when, and what you have already tried' },
        ]}
        initial={{ category: 'DELIVERY_ISSUE', trackingNumber: params.get('tracking') ?? '' }}
        endpoint="/v1/seller/tickets"
        transform={(v) => ({ category: v.category, subject: v.subject, body: v.body, trackingNumber: v.trackingNumber || undefined })}
        submitLabel="Send" onClose={() => setCreating(false)} onSaved={reload}
      />
    </Page>
  );
}

export function SellerTicketDetail() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api<Detail>(`/v1/seller/tickets/${id}`).then(setD).catch(setError);
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    try { await api(`/v1/seller/tickets/${id}/reply`, { method: 'POST', body: { body: reply } }); setReply(''); await load(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  };

  if (error && !d) return <Page title="Ticket"><ErrorNote error={error} /></Page>;
  if (!d) return <Page title="Ticket"><Spinner /></Page>;

  return (
    <Page title={d.subject} crumb={[{ label: 'Support', to: '/seller/support' }, { label: d.reference }]}>
      <div className="row" style={{ gap: 8, marginBottom: 14 }}>
        <Badge tone={TONE[d.status] ?? ''}>{d.status.replace(/_/g, ' ').toLowerCase()}</Badge>
        <Badge>{d.category.replace(/_/g, ' ').toLowerCase()}</Badge>
        <span className="hint mono">{d.reference} · {when(d.created_at)}</span>
      </div>
      <div className="stack" style={{ maxWidth: 760 }}>
        <div className="card"><p style={{ whiteSpace: 'pre-wrap', fontSize: 13.5 }}>{d.body}</p></div>
        {d.messages.map((m) => (
          <div className="card" key={m.id} style={{ borderLeft: `3px solid ${m.mine ? 'var(--blue)' : 'var(--pine)'}` }}>
            <div className="spread" style={{ marginBottom: 6 }}><strong style={{ fontSize: 13 }}>{m.mine ? 'You' : m.author}</strong><span className="hint mono">{when(m.created_at)}</span></div>
            <p style={{ whiteSpace: 'pre-wrap', fontSize: 13.5 }}>{m.body}</p>
          </div>
        ))}
        {d.status !== 'CLOSED' ? (
          <form className="card" onSubmit={send}>
            <label className="f"><span>Reply</span><textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} /></label>
            {error ? <ErrorNote error={error} /> : null}
            <button className="btn primary" disabled={busy || !reply.trim()}>{busy ? <Spinner /> : 'Send reply'}</button>
          </form>
        ) : <p className="hint">This ticket is closed. Open a new one if the problem comes back.</p>}
      </div>
    </Page>
  );
}
