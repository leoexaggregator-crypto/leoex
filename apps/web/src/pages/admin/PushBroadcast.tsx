import { useState, type FormEvent } from 'react';
import { api, when } from '../../api';
import { useResource } from '../../components/DataPage';
import { useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { human } from '../../components/human';

interface Result { audience: string; label: string; users: number; push: { ok: boolean; error: string | null; recipients: number | null }; sms: { attempted: number; sent: number } | null }
interface Row { key: string; subject: string | null; body: string | null; status: string; users: number; error: string | null; at: string; audience: string | null; label: string | null; image: string | null }

const AUDIENCES = [
  { value: 'ALL_SELLERS', label: 'All approved sellers' },
  { value: 'SELLER', label: 'One seller (all of their logins)' },
  { value: 'ADMINS', label: 'Platform staff' },
  { value: 'USER', label: 'One user by id' },
];

/** Super Admin's megaphone: a push (and optionally an SMS) to sellers or staff. */
export function PushBroadcast() {
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200', (s) => ({ value: String(s.id), label: s.business_name }));
  const history = useResource<Row[]>('/v1/admin/notifications/broadcasts');
  const [form, setForm] = useState({ audience: 'ALL_SELLERS', sellerId: '', userId: '', title: '', body: '', url: '', alsoSms: false, onlyApproved: true });
  const [image, setImage] = useState<{ url: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (form.audience === 'ALL_SELLERS' && !confirm) { setConfirm(true); return; }
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api<Result>('/v1/admin/notifications/broadcast', {
        method: 'POST',
        body: {
          audience: form.audience, sellerId: form.sellerId ? Number(form.sellerId) : undefined, userId: form.userId || undefined,
          title: form.title, body: form.body, url: form.url || undefined, imageUrl: image?.url, alsoSms: form.alsoSms, onlyApproved: form.onlyApproved,
        },
      });
      setResult(r); setConfirm(false); setForm((f) => ({ ...f, title: '', body: '', url: '' })); setImage(null); history.reload();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <Page title="Send a push notification" description="Reaches every phone and browser where the recipients are signed in and have allowed notifications. Tick SMS to also text the seller's registered number — that costs money per message, so use it for things that matter.">
      <div className="grid" style={{ gridTemplateColumns: 'minmax(320px, 520px) 1fr', alignItems: 'start' }}>
        <form className="card" onSubmit={send}>
          <h3>Message</h3>
          <label className="f"><span>To</span>
            <select value={form.audience} onChange={(e) => { set('audience')(e); setConfirm(false); }}>{AUDIENCES.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
          </label>
          {form.audience === 'SELLER' ? (
            <label className="f"><span>Seller</span>
              <select value={form.sellerId} onChange={set('sellerId')} required><option value="">Choose…</option>{sellers.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>
            </label>
          ) : null}
          {form.audience === 'USER' ? (
            <label className="f"><span>User id</span><input className="mono" value={form.userId} onChange={set('userId')} required placeholder="e.g. 12 — from the seller's Logins card" /></label>
          ) : null}
          {form.audience === 'ALL_SELLERS' ? (
            <label className="row" style={{ gap: 8, fontSize: 13, marginBottom: 12 }}>
              <input type="checkbox" checked={form.onlyApproved} onChange={(e) => setForm((f) => ({ ...f, onlyApproved: e.target.checked }))} /> Approved sellers only (untick to include pending and suspended)
            </label>
          ) : null}
          <label className="f"><span>Title</span><input value={form.title} onChange={set('title')} required maxLength={80} placeholder="Poya day pickups" /></label>
          <label className="f"><span>Message</span><textarea value={form.body} onChange={set('body')} required maxLength={400} rows={4} placeholder="No pickups on Monday 1 Sept. Book by Saturday 3 pm to ship before the holiday." /><span className="hint">{form.body.length}/400</span></label>
          <label className="f"><span>Open this link when tapped (optional)</span><input className="mono" value={form.url} onChange={set('url')} placeholder="https://leoex.lk/seller/rates" /></label>
          <label className="f"><span>Picture (optional) — shows as a big image in the notification, like a ride-app promo</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={async (e) => {
              const f = e.target.files?.[0]; if (!f) return;
              setUploading(true); setError(null);
              try { const body = new FormData(); body.append('file', f); const r = await api<{ url: string }>('/v1/admin/notifications/media', { method: 'POST', body }); setImage({ url: r.url, name: f.name }); }
              catch (err) { setError(err); } finally { setUploading(false); e.target.value = ''; }
            }} />
            <span className="hint">JPG / PNG / WEBP up to 3 MB. Landscape about 2:1 (e.g. 1200×600) looks best on phones.</span>
          </label>
          {image ? (
            <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 14, maxWidth: 360 }}>
              <img src={image.url} alt="" style={{ display: 'block', width: '100%', maxHeight: 180, objectFit: 'cover' }} />
              <div style={{ padding: '10px 12px' }}>
                <div className="row" style={{ gap: 8 }}><img src="/img/favicon-32.png" alt="" style={{ width: 18, height: 18, borderRadius: 4 }} /><strong style={{ fontSize: 13 }}>{form.title || 'Title'}</strong><span className="hint" style={{ marginLeft: 'auto' }}>now</span></div>
                <div className="hint" style={{ marginTop: 3 }}>{form.body || 'Message text appears here'}</div>
                <div className="row" style={{ marginTop: 8, gap: 8 }}><span className="hint mono" style={{ fontSize: 11 }}>{image.name}</span><button type="button" className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={() => setImage(null)}>Remove</button></div>
              </div>
            </div>
          ) : null}
          {uploading ? <div className="row" style={{ marginBottom: 12 }}><Spinner /><span className="hint">Uploading picture…</span></div> : null}
          <label className="row" style={{ gap: 8, fontSize: 13, marginBottom: 14 }}>
            <input type="checkbox" checked={form.alsoSms} onChange={(e) => setForm((f) => ({ ...f, alsoSms: e.target.checked }))} /> Also send as SMS to the registered phone numbers
          </label>
          {confirm ? <div className="note warn" style={{ marginBottom: 12 }}><strong>This goes to every approved seller.</strong>Press Send again to confirm.</div> : null}
          {error ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}
          <button className="btn primary" disabled={busy || !form.title.trim() || !form.body.trim()}>{busy ? <Spinner /> : confirm ? 'Send to everyone' : 'Send'}</button>
          {result ? (
            <div className={`note ${result.push.ok ? '' : 'bad'}`} style={{ marginTop: 14 }}>
              <strong>{result.push.ok ? `Push sent to ${result.push.recipients ?? '?'} device(s)` : `Push failed: ${result.push.error}`}</strong>
              <span className="hint">{result.label} · {result.users} login(s){result.sms ? ` · SMS ${result.sms.sent}/${result.sms.attempted} sent` : ''}</span>
              {result.push.ok && (result.push.recipients ?? 0) === 0 ? <div className="hint" style={{ marginTop: 4 }}>Nobody in this audience has a subscribed device yet — they subscribe the first time they sign in on the app or allow browser notifications.</div> : null}
            </div>
          ) : null}
        </form>

        <div className="card">
          <h3>Recent sends</h3>
          {history.error ? <ErrorNote error={history.error} /> : !history.data ? <Spinner /> : history.data.length === 0 ? <p className="hint">Nothing sent yet.</p> : (
            <div className="tablewrap" style={{ border: 0 }}>
              <table style={{ minWidth: 0 }}>
                <thead><tr><th>When</th><th>To</th><th>Message</th><th style={{ textAlign: 'right' }}>Logins</th><th>Status</th></tr></thead>
                <tbody>
                  {history.data.map((r) => (
                    <tr key={r.key}>
                      <td className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{when(r.at)}</td>
                      <td>{r.label ?? r.audience ?? '—'}</td>
                      <td>{r.image ? <img src={r.image} alt="" style={{ width: 64, height: 36, objectFit: 'cover', borderRadius: 6, float: 'left', marginRight: 8 }} /> : null}<strong style={{ fontSize: 13 }}>{r.subject}</strong><div className="hint">{r.body}</div></td>
                      <td className="num">{r.users}</td>
                      <td><Badge tone={r.status === 'SENT' ? 'go' : 'bad'}>{human(r.status)}</Badge>{r.error ? <div className="hint" style={{ color: 'var(--rust)' }}>{r.error}</div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
