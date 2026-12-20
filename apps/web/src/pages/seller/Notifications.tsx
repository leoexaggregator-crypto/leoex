import { Link } from 'react-router-dom';
import { api, when } from '../../api';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface N { id: string; event: string; subject: string | null; body: string | null; read: boolean; created_at: string; link?: string | null; tracking_number?: string | null; image?: string | null }

export default function SellerNotifications() {
  const { data, error, reload } = useResource<{ unread: number; data: N[] }>('/v1/seller/notifications');
  if (error) return <Page title="Notifications"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Notifications"><Spinner /></Page>;
  return (
    <Page title="Notifications" description="Deliveries, failed attempts, settlements and support replies — everything the platform told you."
      actions={data.unread > 0 ? <button className="btn" onClick={async () => { await api('/v1/seller/notifications/read', { method: 'POST' }); reload(); }}>Mark all read</button> : null}>
      {data.data.length === 0 ? (
        <div className="empty"><strong style={{ display: 'block', color: 'var(--ink)' }}>Nothing yet</strong>You will see delivery and payment updates here as they happen.</div>
      ) : (
        <div className="stack" style={{ maxWidth: 760 }}>
          {data.data.map((n) => (
            <div className="card" key={n.id} style={{ opacity: n.read ? 0.75 : 1, borderLeft: n.read ? undefined : '3px solid var(--pine)' }}>
              <div className="spread"><strong style={{ fontSize: 13.5 }}>{n.subject ?? n.event.replace(/[._]/g, ' ')}</strong>
                <span className="row" style={{ gap: 8 }}>{!n.read ? <Badge tone="go" plain>new</Badge> : null}<span className="hint mono">{when(n.created_at)}</span></span></div>
              {n.image ? <img src={n.image} alt="" style={{ display: 'block', width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, marginTop: 8 }} /> : null}
              {n.body ? <p style={{ fontSize: 13, marginTop: 6 }}>{n.body}</p> : null}
              {n.link ? <div style={{ marginTop: 10 }}><Link className="btn sm primary" to={n.link}>View{n.tracking_number ? ` ${n.tracking_number}` : ''}</Link></div> : null}
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}
