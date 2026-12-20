import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';

interface Setting {
  key: string; value: unknown; is_secret: boolean;
  type: string; description: string | null; updated_at: string;
}

/** Settings whose change is effectively permanent or platform-wide. */
const HIGH_RISK = new Set(['tracking.prefix', 'tracking.pad', 'tracking.checkDigit', 'currency.base']);

export default function AdminSettings() {
  const { can } = useAuth();
  const [rows, setRows] = useState<Setting[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Setting | null>(null);
  const [busy, setBusy] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; error: string | null; sender_id: string; endpoint: string; enabled: boolean; token_configured: boolean } | null>(null);
  const [pushResult, setPushResult] = useState<{ ok: boolean; error: string | null; recipients: number | null; app_id: string; enabled: boolean; key_configured: boolean } | null>(null);

  const load = useCallback(() => {
    api<Setting[]>('/v1/admin/settings').then(setRows).catch(setError);
  }, []);
  useEffect(load, [load]);

  const save = async (setting: Setting) => {
    const raw = drafts[setting.key];
    if (raw === undefined) return;
    setBusy(true); setError(null);
    try {
      let value: unknown = raw;
      if (setting.type === 'number') value = Number(raw);
      else if (setting.type === 'boolean') value = raw === 'true';
      await api(`/v1/admin/settings/${encodeURIComponent(setting.key)}`, { method: 'PATCH', body: { value } });
      setDrafts((d) => { const next = { ...d }; delete next[setting.key]; return next; });
      setPending(null);
      load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (error && !rows) return <Page title="System settings"><ErrorNote error={error} /></Page>;
  if (!rows) return <Page title="System settings"><Spinner /></Page>;

  const editable = can('system_setting.manage');

  return (
    <Page title="System settings">
      {!editable ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          You can read these but not change them. Editing system settings is reserved for Super Admin.
        </div>
      ) : null}
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      <MaintenanceCard rows={rows} editable={editable} busy={busy} onSave={async (key, value) => {
        setBusy(true); setError(null);
        try { await api(`/v1/admin/settings/${encodeURIComponent(key)}`, { method: 'PATCH', body: { value } }); load(); }
        catch (e) { setError(e); } finally { setBusy(false); }
      }} />

      {can('admin.manage') ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div>
              <h3 style={{ margin: 0 }}>App home banner</h3>
              <p className="hint" style={{ margin: '4px 0 0' }}>The picture at the top of the app's home screen, in the phone app and the web app. Size: <strong>1200 × 500 px</strong>.</p>
            </div>
            <Link className="btn primary" to="/admin/app-banner">Set the banner</Link>
          </div>
        </div>
      ) : null}
      <AppUpdateCard rows={rows} editable={editable} busy={busy} onSave={async (key, value) => {
        setBusy(true); setError(null);
        try { await api(`/v1/admin/settings/${encodeURIComponent(key)}`, { method: 'PATCH', body: { value } }); load(); }
        catch (e) { setError(e); } finally { setBusy(false); }
      }} />

      <DesktopAppsCard />

      {editable ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3>SMS gateway test</h3>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="f" style={{ marginBottom: 0, maxWidth: 220 }}><span>Send a test SMS to</span>
              <input className="mono" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="0771234567" inputMode="tel" /></label>
            <button className="btn primary" disabled={busy || testPhone.replace(/\D/g, '').length < 9} onClick={async () => {
              setBusy(true); setTestResult(null); setError(null);
              try { setTestResult(await api('/v1/admin/notifications/test-sms', { method: 'POST', body: { phone: testPhone } })); }
              catch (e) { setError(e); } finally { setBusy(false); }
            }}>Send test</button>
          </div>
          {testResult ? (
            <div className={`note ${testResult.ok ? '' : 'bad'}`} style={{ marginTop: 12 }}>
              <strong>{testResult.ok ? 'Sent — check the phone.' : `Failed: ${testResult.error ?? 'unknown error'}`}</strong>
              <span className="hint">sender {testResult.sender_id} · {testResult.endpoint} · token {testResult.token_configured ? 'configured' : 'missing'} · sending {testResult.enabled ? 'on' : 'off (sms.enabled)'}</span>
            </div>
          ) : null}
          <p className="hint" style={{ marginTop: 10 }}>Uses the <span className="mono">sms.*</span> settings below. Customer and seller messages are edited on Templates; which events send is on the same page.</p>
          <div className="row" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--rule)', alignItems: 'center' }}>
            <strong style={{ fontSize: 13.5 }}>Push (OneSignal)</strong>
            <button className="btn" disabled={busy} onClick={async () => {
              setBusy(true); setPushResult(null); setError(null);
              try { setPushResult(await api('/v1/admin/notifications/test-push', { method: 'POST', body: {} })); }
              catch (e) { setError(e); } finally { setBusy(false); }
            }}>Send a test push to me</button>
            <span className="hint">Arrives on every browser or phone where this account is signed in and allowed notifications.</span>
          </div>
          {pushResult ? (
            <div className={`note ${pushResult.ok ? '' : 'bad'}`} style={{ marginTop: 12 }}>
              <strong>{pushResult.ok ? `Sent to ${pushResult.recipients ?? '?'} device(s).` : `Failed: ${pushResult.error ?? 'unknown error'}`}</strong>
              <span className="hint">app {pushResult.app_id || 'not set'} · REST key {pushResult.key_configured ? 'configured' : 'missing (push.apiKey)'} · sending {pushResult.enabled ? 'on' : 'off'}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="tablewrap">
        <table>
          <thead><tr><th>Setting</th><th>Value</th><th>What it does</th><th></th></tr></thead>
          <tbody>
            {rows.map((s) => {
              const current = s.is_secret ? '' : String(s.value ?? '');
              const draft = drafts[s.key];
              const dirty = draft !== undefined && draft !== current;
              return (
                <tr key={s.key}>
                  <td>
                    <span className="mono" style={{ fontSize: 12 }}>{s.key}</span>
                    {HIGH_RISK.has(s.key) ? <div><Badge tone="warn">permanent</Badge></div> : null}
                  </td>
                  <td style={{ minWidth: 170 }}>
                    {s.is_secret ? (
                      <span className="hint">hidden</span>
                    ) : s.type === 'boolean' ? (
                      <select value={draft ?? current} disabled={!editable}
                        onChange={(e) => setDrafts((d) => ({ ...d, [s.key]: e.target.value }))}>
                        <option value="true">true</option><option value="false">false</option>
                      </select>
                    ) : (
                      <input className="mono" value={draft ?? current} disabled={!editable}
                        onChange={(e) => setDrafts((d) => ({ ...d, [s.key]: e.target.value }))} />
                    )}
                  </td>
                  <td className="hint">{s.description}</td>
                  <td>
                    {editable && dirty ? (
                      <button className="btn sm primary"
                        onClick={() => (HIGH_RISK.has(s.key) ? setPending(s) : save(s))}
                        disabled={busy}>Save</button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Confirm
        open={Boolean(pending)}
        danger
        title={`Change ${pending?.key ?? ''}?`}
        body={
          pending?.key === 'tracking.prefix'
            ? 'Every tracking number already issued keeps its old prefix — it is immutable. Only new parcels get the new one, so your parcels will be split across two formats forever.'
            : 'This affects how identifiers or money are recorded platform-wide. Existing records are not rewritten.'
        }
        confirmWord="CHANGE"
        onCancel={() => setPending(null)}
        onConfirm={() => pending && save(pending)}
      />
    </Page>
  );
}

/**
 * The maintenance switch. One tick puts the website, tracking, seller portal
 * and both mobile apps behind a "we'll be back soon" page; only platform staff
 * (super admin, admin, staff) can sign in and keep working, which is what makes
 * it possible to turn the switch back off from here.
 */
function MaintenanceCard({ rows, editable, busy, onSave }: { rows: Setting[]; editable: boolean; busy: boolean; onSave: (key: string, value: unknown) => Promise<void> }) {
  const val = (key: string) => rows.find((r) => r.key === key)?.value;
  const [draft, setDraft] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  if (!rows.some((r) => r.key === 'maintenance.enabled')) return null;
  const on = val('maintenance.enabled') === true;
  // `maintenance.page` arrived later than the switch; until its row exists the
  // picker stays hidden and the site shows the ordinary maintenance page.
  const hasPage = rows.some((r) => r.key === 'maintenance.page');
  const page = val('maintenance.page') === 'down' ? 'down' : 'maintenance';
  const saved = String(val('maintenance.message') ?? '');
  const msg = draft ?? saved;
  return (
    <div className="card" style={{ marginBottom: 16, borderColor: on ? 'var(--warn, #ffb020)' : undefined }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>Maintenance mode</h3>
        {on ? <Badge tone="warn">ON — customers and sellers are locked out</Badge> : <Badge tone="ok">off — everything is live</Badge>}
      </div>
      <p className="hint" style={{ margin: '8px 0 12px' }}>While on, the website, parcel tracking, the seller portal and both mobile apps show a full-screen "We'll be back soon" page with the message below, and every seller or customer request is refused by the API. Sign-in keeps working for <strong>super admin, admin and staff</strong> only, so you can finish the work and untick this. Courier status webhooks are still accepted so nothing in transit is lost.</p>
      <label className="row" style={{ gap: 10, alignItems: 'center', cursor: editable ? 'pointer' : 'default', marginBottom: 12 }}>
        <input type="checkbox" checked={on} disabled={!editable || busy} onChange={(e) => { if (e.target.checked) setConfirm(true); else void onSave('maintenance.enabled', false); }} style={{ width: 18, height: 18 }} />
        <span><strong>Under maintenance</strong> — lock the website and the apps and show the page chosen below</span>
      </label>
      {hasPage ? (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 12px' }}>
          <legend className="hint" style={{ marginBottom: 6 }}>Page to show {on ? '(changes straight away)' : ''}</legend>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {([
              ['maintenance', 'Maintenance', '"We\u2019ll be back soon" — planned update'],
              ['down', 'Server down', 'Sad face + broken-down lorry — something broke'],
            ] as const).map(([v, title, sub]) => (
              <label key={v} className="card" style={{ margin: 0, padding: '10px 14px', flex: '1 1 220px', cursor: editable ? 'pointer' : 'default', borderColor: page === v ? 'var(--brand, #E8A621)' : undefined, borderWidth: page === v ? 2 : undefined }}>
                <span className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <input type="radio" name="maintenance-page" value={v} checked={page === v} disabled={!editable || busy} onChange={() => void onSave('maintenance.page', v)} />
                  <strong>{title}</strong>
                </span>
                <span className="hint" style={{ display: 'block', marginTop: 2 }}>{sub}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <label className="f" style={{ marginBottom: 0 }}><span>Message shown on the page (leave the standard text to get each page's own wording)</span>
        <textarea rows={2} value={msg} disabled={!editable} onChange={(e) => setDraft(e.target.value)} /></label>
      {editable && draft !== null && draft !== saved ? (
        <div style={{ marginTop: 10 }}><button className="btn sm primary" disabled={busy} onClick={async () => { await onSave('maintenance.message', draft.trim()); setDraft(null); }}>Save message</button></div>
      ) : null}
      <Confirm
          open={confirm}
          title={page === 'down' ? 'Show the "Server down" page?' : 'Turn maintenance mode on?'}
          body="Every customer and seller — on the website and in the apps — will see the maintenance page immediately and be unable to sign in, book or track until you turn it off. Staff logins keep working."
          confirmLabel="Turn on"
          danger
          onCancel={() => setConfirm(false)}
          onConfirm={async () => { setConfirm(false); await onSave('maintenance.enabled', true); }}
        />
    </div>
  );
}

/**
 * The "update required" switch for each mobile app. While on, every install
 * shows a full-screen wall with the message and a button to the link — the
 * app checks on launch and every few minutes, so turning it off releases them
 * just as quickly. The rows live in system settings (apps.<app>.*); this is a
 * friendlier face on the same PATCH.
 */
/**
 * The two Windows shells. They are not on the public download page: the seller
 * one is (sellers need it), but the admin one is a staff tool and belongs
 * where staff already are.
 *
 * There is no version wall here and no auto-update. The shell is a window onto
 * the live site, so what these two open updates with the site itself — the
 * installer only changes when the window around it does.
 */
function DesktopAppsCard() {
  const apps = [
    {
      label: 'LEOEX Admin', what: 'Opens the admin panel in its own window. Same login, no address bar.',
      win: 'LEOEX-Admin-Setup-1.0.0.exe', mac: 'LEOEX-Admin-1.0.0-arm64.zip',
    },
    {
      label: 'LEOEX Seller', what: 'The seller app for a counter machine, with receipt printing over USB or Bluetooth.',
      win: 'LEOEX-Seller-Setup-1.0.0.exe', mac: 'LEOEX-Seller-1.0.0-arm64.zip',
    },
  ];
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3>Desktop apps</h3>
      <p className="hint" style={{ marginBottom: 12 }}>
        Windows 10/11 64-bit, and macOS 11+ on Apple Silicon. Both are a window onto this
        site, so they follow every deploy — an installer only changes when the window does.
        The Windows installer puts the app in Program Files for every user of that PC; the
        Mac download is a <span className="mono">.app</span> to drag into Applications.
      </p>
      {apps.map((a) => (
        <div key={a.win} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 200px) 1fr', gap: '10px 16px', alignItems: 'center', padding: '12px 0', borderTop: '1px solid var(--rule)' }}>
          <div>
            <strong style={{ fontSize: 13.5 }}>{a.label}</strong>
            <div className="hint" style={{ marginTop: 4 }}>v1.0.0</div>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="hint">{a.what}</span>
            <span className="row" style={{ gap: 8 }}>
              <a className="btn sm" href={`/downloads/${a.win}`} download={a.win}>Windows · 80 MB</a>
              <a className="btn sm" href={`/downloads/${a.mac}`} download={a.mac}>Mac · 94 MB</a>
            </span>
          </div>
        </div>
      ))}
      <p className="hint" style={{ marginTop: 12, marginBottom: 0 }}>
        Neither is signed with a bought certificate yet, so the first launch is held back once:
        Windows shows “More info → Run anyway”, and macOS needs System Settings → Privacy &amp;
        Security → “Open Anyway”. Signing and notarising with the Apple Developer account
        removes the Mac one — see <span className="mono">apps/desktop/README.md</span>.
      </p>
    </div>
  );
}

function AppUpdateCard({ rows, editable, busy, onSave }: { rows: Setting[]; editable: boolean; busy: boolean; onSave: (key: string, value: unknown) => Promise<void> }) {
  const apps = [{ id: 'customer', label: 'LeoEx app (customers and sellers) — Google Play' }, { id: 'seller', label: 'Old seller app (APK)' }, { id: 'staff', label: 'Staff app (internal)' }] as const;
  const val = (key: string) => rows.find((r) => r.key === key)?.value;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // What a phone is told right now — the answer of the same endpoint the apps ask.
  const [live, setLive] = useState<Record<string, { latest_version: string | null; update_url: string }>>({});
  const stamp = rows.filter((r) => r.key.startsWith('apps.')).map((r) => `${r.key}=${String(r.value)}`).join('|');
  useEffect(() => {
    let off = false;
    Promise.all(apps.map((a) => api<{ latest_version: string | null; update_url: string }>(`/v1/public/app-config?app=${a.id}`).then((r) => [a.id, r] as const).catch(() => null)))
      .then((all) => { if (!off) setLive(Object.fromEntries(all.filter((x): x is NonNullable<typeof x> => x != null))); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  if (!apps.some((a) => rows.some((r) => r.key === `apps.${a.id}.update_required`))) return null;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3>Mobile app updates</h3>
      <p className="hint" style={{ marginBottom: 12 }}>The apps compare their own version with the newest APK published in <span className="mono">public/downloads</span> (or the override below). Tick <strong>Update required</strong> and every phone running an <em>older</em> version shows a full-screen "update" page with the link (checked on launch and every few minutes); phones already on the newest version are never blocked, and an updated phone is released automatically. Untick it and the page disappears everywhere.</p>
      {apps.map((a) => {
        const kReq = `apps.${a.id}.update_required`; const kUrl = `apps.${a.id}.update_url`; const kMsg = `apps.${a.id}.update_message`; const kVer = `apps.${a.id}.latest_version`;
        const ver = drafts[kVer] ?? String(val(kVer) ?? '');
        const on = String(val(kReq)) === 'true';
        const url = drafts[kUrl] ?? String(val(kUrl) ?? ''); const msg = drafts[kMsg] ?? String(val(kMsg) ?? '');
        const dirty = (drafts[kUrl] !== undefined && drafts[kUrl] !== String(val(kUrl) ?? '')) || (drafts[kMsg] !== undefined && drafts[kMsg] !== String(val(kMsg) ?? '')) || (drafts[kVer] !== undefined && drafts[kVer] !== String(val(kVer) ?? ''));
        return (
          <div key={a.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 200px) 1fr', gap: '10px 16px', alignItems: 'start', padding: '12px 0', borderTop: '1px solid var(--rule)' }}>
            <div>
              <strong style={{ fontSize: 13.5 }}>{a.label}</strong>
              <div className="hint" style={{ marginTop: 4 }}><a href={`/downloads/leoex-${a.id}.apk`} download>Download newest APK</a></div>
              <label className="row" style={{ marginTop: 8, gap: 8, alignItems: 'center', cursor: editable ? 'pointer' : 'default' }}>
                <input type="checkbox" checked={on} disabled={!editable || busy} onChange={(e) => onSave(kReq, e.target.checked)} style={{ width: 18, height: 18 }} />
                <span>Update required</span>
                {on ? <Badge tone="warn">wall is ON</Badge> : <Badge tone="ok">off</Badge>}
              </label>
            </div>
            <div className="stack" style={{ gap: 8 }}>
              <div className="hint">Phones are told the newest version is <strong className="mono">{live[a.id]?.latest_version ?? '…'}</strong>. Any phone on an older one sees "A new version is ready".{a.id === 'customer' ? ' Set this to the version that is live on Google Play — if it is ahead of Play, people are sent to Play and find nothing to update.' : ''}</div>
              <label className="f" style={{ marginBottom: 0 }}><span>Newest version (leave empty to use the newest APK on the site)</span>
                <input className="mono" value={ver} disabled={!editable} onChange={(e) => setDrafts((d) => ({ ...d, [kVer]: e.target.value }))} placeholder="e.g. 3.6.1" /></label>
              {a.id === 'customer' ? (
                <div className="f" style={{ marginBottom: 0 }}><span>Link the "Update" button opens</span>
                  <div className="mono" style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{live.customer?.update_url ?? 'https://play.google.com/store/apps/details?id=lk.leoex&pcampaignid=web_share'}</div>
                  <span className="hint">Always the Google Play page — a phone that installed the app from Play can only update it there.</span>
                </div>
              ) : (
              <label className="f" style={{ marginBottom: 0 }}><span>Link the "Update now" button opens (empty = the newest APK)</span>
                <input className="mono" value={url} disabled={!editable} onChange={(e) => setDrafts((d) => ({ ...d, [kUrl]: e.target.value }))} placeholder={`https://leoex.lk/downloads/leoex-${a.id}.apk`} /></label>
              )}
              <label className="f" style={{ marginBottom: 0 }}><span>Message shown on the page</span>
                <input value={msg} disabled={!editable} onChange={(e) => setDrafts((d) => ({ ...d, [kMsg]: e.target.value }))} /></label>
              {editable && dirty ? (
                <div><button className="btn sm primary" disabled={busy} onClick={async () => {
                  if (drafts[kUrl] !== undefined) await onSave(kUrl, drafts[kUrl].trim());
                  if (drafts[kMsg] !== undefined) await onSave(kMsg, drafts[kMsg].trim());
                  if (drafts[kVer] !== undefined) await onSave(kVer, drafts[kVer].trim());
                  setDrafts((d) => { const n = { ...d }; delete n[kUrl]; delete n[kMsg]; delete n[kVer]; return n; });
                }}>Save</button></div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
