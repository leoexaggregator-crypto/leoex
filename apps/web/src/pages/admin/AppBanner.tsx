import { useEffect, useState } from 'react';
import { api } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';

/**
 * The banner at the top of the app's home screen.
 *
 * One picture, chosen here, shown in the phone app and the web app. The page
 * leads with the size because that is the question every designer asks, and
 * checks the picture in the browser before it is sent — a wrong-shaped file
 * is told so at once, with the size it should be.
 */

interface Spec { width: number; height: number; ratio: string; minWidth: number; maxBytes: number; formats: string[]; safeMarginPx: number }
interface View {
  spec: Spec; audiences: string[];
  banner: { enabled: boolean; audience: string; link: string | null; alt: string; image_url: string | null; width: number | null; height: number | null; updated_at: string | null };
}
const AUDIENCE: Record<string, string> = { all: 'Everyone (merchants and customers)', seller: 'Merchants only', customer: 'Customers only' };

/** The picked file's pixel size, read by the browser. */
function readSize(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight }); URL.revokeObjectURL(url); };
    img.onerror = () => { resolve(null); URL.revokeObjectURL(url); };
    img.src = url;
  });
}

function problem(spec: Spec, size: { width: number; height: number } | null, bytes: number): string | null {
  const want = `${spec.width} × ${spec.height} px`;
  if (!size) return `This file is not a picture the app can show. Use a ${spec.formats.join(', ')} of ${want}.`;
  if (bytes > spec.maxBytes) return `This picture is ${(bytes / 1_000_000).toFixed(1)} MB. Keep it under ${(spec.maxBytes / 1_000_000).toFixed(1)} MB — save it as JPG or WEBP.`;
  if (size.width < spec.minWidth) return `This picture is ${size.width} × ${size.height} px — too small. Make it ${want}.`;
  const target = spec.width / spec.height;
  if (Math.abs(size.width / size.height - target) / target > 0.06) return `This picture is ${size.width} × ${size.height} px — the wrong shape. Make it ${want} (${spec.ratio}).`;
  return null;
}

export function AppBanner() {
  const toast = useToast();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ width: number; height: number } | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [form, setForm] = useState({ enabled: false, audience: 'all', link: '', alt: '' });
  const [busy, setBusy] = useState(false);

  const take = (v: View) => { setView(v); setForm({ enabled: v.banner.enabled, audience: v.banner.audience, link: v.banner.link ?? '', alt: v.banner.alt }); };
  useEffect(() => { api<View>('/v1/admin/app-banner').then(take).catch(setError); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  if (error && !view) return <Page title="App banner"><ErrorNote error={error} /></Page>;
  if (!view) return <Page title="App banner"><Spinner /></Page>;
  const { spec, banner } = view;

  const choose = async (f: File | null) => {
    setFile(null); setPicked(null); setFileProblem(null); setPreview(null);
    if (!f) return;
    const size = await readSize(f);
    setPicked(size);
    const p = problem(spec, size, f.size);
    setFileProblem(p);
    if (!p) { setFile(f); setPreview(URL.createObjectURL(f)); }
  };

  const save = async (enabled: boolean) => {
    setBusy(true); setError(null);
    try {
      const body = new FormData();
      if (file) body.append('file', file);
      body.append('enabled', String(enabled));
      body.append('audience', form.audience);
      body.append('link', form.link.trim());
      body.append('alt', form.alt.trim());
      take(await api<View>('/v1/admin/app-banner', { method: 'POST', body }));
      setFile(null); setPreview(null); setPicked(null);
      toast.ok(enabled ? 'Banner is live' : 'Saved — banner is off', enabled ? 'It shows on the app home screen within a couple of minutes.' : 'Nothing is shown in the apps.');
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const shown = preview ?? banner.image_url;
  const hasImage = Boolean(file || banner.image_url);

  return (
    <Page title="App banner" description="The picture at the top of the app's home screen — in the phone app and on the web app.">
      <div className="note" style={{ marginBottom: 16 }}>
        <strong>Banner size: {spec.width} × {spec.height} pixels</strong>
        Shape {spec.ratio} (wide). {spec.formats.join(', ')}, under {(spec.maxBytes / 1_000_000).toFixed(1)} MB.
        A larger picture of the same shape is fine (for example {spec.width * 2} × {spec.height * 2}).
        Keep words and logos at least {spec.safeMarginPx} px away from the edges — the corners are rounded on phones.
        A picture of another shape is not accepted, because the sides or the top would be cut off.
      </div>

      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Picture and settings</h3>
          <label className="f"><span>Banner picture</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => { void choose(e.target.files?.[0] ?? null); }} />
            {picked && !fileProblem ? <span className="hint" style={{ color: 'var(--pine)' }}>{picked.width} × {picked.height} px — fits.</span> : null}
            {fileProblem ? <span className="hint" style={{ color: 'var(--rust)' }}>{fileProblem}</span> : null}
            {!picked && !fileProblem ? <span className="hint">{banner.image_url ? 'Leave empty to keep the current picture.' : 'Choose the picture to show.'}</span> : null}
          </label>
          <label className="f"><span>Who sees it</span>
            <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
              {view.audiences.map((a) => <option key={a} value={a}>{AUDIENCE[a] ?? a}</option>)}
            </select>
          </label>
          <label className="f"><span>Open this page when tapped (optional)</span>
            <input className="mono" value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder="https://leoex.lk/…  or  https://wa.me/9478…" />
            <span className="hint">Only a leoex.lk page or a wa.me WhatsApp link. Leave empty and the banner does nothing when tapped.</span>
          </label>
          <label className="f"><span>What the picture says (for screen readers, optional)</span>
            <input value={form.alt} maxLength={120} onChange={(e) => setForm({ ...form, alt: e.target.value })} placeholder="Free pickup this week" />
          </label>
          {error ? <ErrorNote error={error} /> : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
            <button className="btn primary" disabled={busy || !hasImage || Boolean(fileProblem)} onClick={() => save(true)}>{busy ? 'Saving…' : banner.enabled ? 'Save changes' : 'Save and show in the app'}</button>
            {banner.enabled ? <button className="btn danger" disabled={busy} onClick={() => save(false)}>Take the banner off</button>
              : hasImage ? <button className="btn" disabled={busy || Boolean(fileProblem)} onClick={() => save(false)}>Save, keep it off</button> : null}
          </div>
        </div>

        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>{preview ? 'Preview (not saved yet)' : 'In the app now'}</h3>
            <Badge tone={banner.enabled && !preview ? 'go' : 'warn'}>{preview ? 'not saved' : banner.enabled ? 'showing' : 'off'}</Badge>
          </div>
          {/* A phone-width frame, so the picture is judged at the size people see it. */}
          <div style={{ maxWidth: 360, margin: '14px auto 0', padding: 12, borderRadius: 24, background: 'var(--bg, #f1f2f6)', border: '1px solid var(--line, #e3e5ec)' }}>
            {shown
              ? <img src={shown} alt={form.alt} style={{ display: 'block', width: '100%', aspectRatio: `${spec.width} / ${spec.height}`, objectFit: 'cover', borderRadius: 16 }} />
              : <div style={{ aspectRatio: `${spec.width} / ${spec.height}`, borderRadius: 16, border: '2px dashed var(--line, #cfd3dc)', display: 'grid', placeItems: 'center', textAlign: 'center' }} className="hint">{spec.width} × {spec.height}<br />No banner yet</div>}
            <div className="hint" style={{ marginTop: 10, textAlign: 'center' }}>Home screen · about this size on a phone</div>
          </div>
          {banner.updated_at && !preview ? <p className="hint" style={{ marginTop: 12 }}>Last changed {new Date(banner.updated_at).toLocaleString()}{banner.width ? ` · ${banner.width} × ${banner.height} px` : ''}</p> : null}
        </div>
      </div>
    </Page>
  );
}
