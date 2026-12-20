import { useEffect, useMemo, useRef, useState } from 'react';
import { api, day, when } from '../../api';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner, useDebounced } from '../../components/ui';
import { human } from '../../components/human';

interface Seller {
  id: number; business_name: string; owner_name: string; phone: string; status: string; is_test: boolean;
  districts: string[]; joined_at: string; orders: number; last_order_at: string | null; phone_ok: boolean;
}
interface Audience { districts: string[]; sellers: Seller[] }
interface SendResult { campaign: string; queued: number; segments: number; invalid: { sellerId: number; businessName: string; phone: string }[]; duplicates: number; unknown_sellers: number }
interface Campaign { campaign: string; at: string; by_name: string | null; message: string | null; total: number; sent: number; failed: number; waiting: number; unknown: number; segments: number }
interface CampaignDetail {
  campaign: string; total: number; sent: number; failed: number; waiting: number; unknown: number;
  messages: { id: string; seller_id: number | null; business_name: string | null; phone: string; body: string; state: 'SENT' | 'FAILED' | 'WAITING' | 'UNKNOWN'; error: string | null; segments: number | null }[];
}

const STATUSES = ['APPROVED', 'PENDING', 'SUSPENDED', 'REJECTED', 'DISABLED'];
const ACTIVITY = [
  { value: 'ANY', label: 'Any' },
  { value: 'NEVER', label: 'Never booked a parcel' },
  { value: 'BOOKED', label: 'Booked at least one parcel' },
  { value: 'ACTIVE', label: 'Booked in the last … days' },
  { value: 'IDLE', label: 'Booked before, but nothing in the last … days' },
];

// Same counting as apps/api/src/modules/notifications/bulk-sms.ts (smsSize).
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';
function smsSize(text: string) {
  const chars = [...text];
  const unicode = chars.some((c) => !GSM.includes(c) && !GSM_EXT.includes(c));
  const units = unicode ? text.length : chars.reduce((n, c) => n + (GSM_EXT.includes(c) ? 2 : 1), 0);
  const [one, many] = unicode ? [70, 67] : [160, 153];
  return { unicode, units, segments: units === 0 ? 0 : units <= one ? 1 : Math.ceil(units / many), limit: units <= one ? one : many };
}
const render = (t: string, s: Seller) => t.replace(/\{\s*business\s*\}/gi, s.business_name.replace(/\s+/g, ' ').trim()).replace(/\{\s*owner\s*\}/gi, s.owner_name.replace(/\s+/g, ' ').trim());

/** Super Admin: pick sellers with filters and text them. */
export function SellerSms() {
  const [statuses, setStatuses] = useState<string[]>(['APPROVED']);
  const [districts, setDistricts] = useState<string[]>([]);
  const [joinedFrom, setJoinedFrom] = useState('');
  const [joinedTo, setJoinedTo] = useState('');
  const [activity, setActivity] = useState('ANY');
  const [days, setDays] = useState('30');
  const [q, setQ] = useState('');
  const [includeTest, setIncludeTest] = useState(false);
  const dq = useDebounced(q);
  const dDays = useDebounced(days);

  const [aud, setAud] = useState<Audience | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [unticked, setUnticked] = useState<Set<number>>(new Set());

  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SendResult | null>(null);
  const [live, setLive] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const history = useResource<Campaign[]>('/v1/admin/seller-sms/campaigns');
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let stale = false;
    setLoading(true); setError(null);
    api<Audience>('/v1/admin/seller-sms/audience', {
      method: 'POST',
      body: {
        statuses: statuses.length ? statuses : undefined, districts: districts.length ? districts : undefined,
        joinedFrom: joinedFrom || undefined, joinedTo: joinedTo || undefined, activity,
        days: activity === 'ACTIVE' || activity === 'IDLE' ? Math.min(365, Math.max(1, Number(dDays) || 30)) : undefined,
        q: dq.trim() || undefined, includeTest,
      },
    }).then((r) => { if (!stale) { setAud(r); setUnticked(new Set()); setConfirm(false); } })
      .catch((e) => { if (!stale) setError(e); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [statuses, districts, joinedFrom, joinedTo, activity, dDays, dq, includeTest]);

  const sellers = aud?.sellers ?? [];
  const ticked = sellers.filter((s) => !unticked.has(s.id) && s.phone_ok);
  const size = smsSize(message);
  const perSeller = useMemo(() => ticked.map((s) => smsSize(render(message, s)).segments), [ticked, message]);
  const totalSms = perSeller.reduce((a, b) => a + b, 0);
  const sample = ticked[0];

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const tick = (id: number) => { setConfirm(false); setUnticked((u) => { const n = new Set(u); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const allOn = sellers.length > 0 && sellers.every((s) => !s.phone_ok || !unticked.has(s.id));
  const insert = (token: string) => {
    const el = box.current;
    if (!el) { setMessage((m) => m + token); return; }
    const [a, b] = [el.selectionStart, el.selectionEnd];
    setMessage((m) => m.slice(0, a) + token + m.slice(b));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + token.length, a + token.length); });
  };

  const send = async () => {
    if (!confirm) { setConfirm(true); return; }
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api<SendResult>('/v1/admin/seller-sms/send', { method: 'POST', body: { sellerIds: ticked.map((s) => s.id), message } });
      setResult(r); setLive(r.campaign); setOpen(r.campaign); setConfirm(false); setMessage(''); history.reload();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="SMS to merchants">
      <div className="card" style={{ marginBottom: 14 }}>
        <h3>1. Who gets it</h3>
        <div className="filters" style={{ marginBottom: 10 }}>
          <span className="hint" style={{ minWidth: 70 }}>Status</span>
          {STATUSES.map((s) => (
            <button key={s} type="button" className={`btn sm ${statuses.includes(s) ? 'primary' : ''}`} onClick={() => setStatuses((l) => toggle(l, s))}>{human(s)}</button>
          ))}
          {statuses.length === 0 ? <span className="hint">any status</span> : null}
        </div>
        {aud?.districts.length ? (
          <div className="filters" style={{ marginBottom: 10 }}>
            <span className="hint" style={{ minWidth: 70 }}>District</span>
            {aud.districts.map((d) => (
              <button key={d} type="button" className={`btn sm ${districts.includes(d) ? 'primary' : ''}`} onClick={() => setDistricts((l) => toggle(l, d))}>{d}</button>
            ))}
            {districts.length ? <button type="button" className="btn ghost sm" onClick={() => setDistricts([])}>All districts</button> : <span className="hint">all districts</span>}
          </div>
        ) : null}
        <div className="filters" style={{ marginBottom: 0 }}>
          <label className="row" style={{ gap: 6 }}><span className="hint">Joined from</span><input type="date" style={{ width: 'auto' }} value={joinedFrom} onChange={(e) => setJoinedFrom(e.target.value)} /></label>
          <label className="row" style={{ gap: 6 }}><span className="hint">to</span><input type="date" style={{ width: 'auto' }} value={joinedTo} onChange={(e) => setJoinedTo(e.target.value)} /></label>
          <label className="row" style={{ gap: 6 }}><span className="hint">Parcels</span>
            <select value={activity} onChange={(e) => setActivity(e.target.value)} style={{ maxWidth: 320 }}>{ACTIVITY.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
          </label>
          {activity === 'ACTIVE' || activity === 'IDLE' ? (
            <label className="row" style={{ gap: 6 }}><input type="number" min={1} max={365} style={{ width: 80 }} value={days} onChange={(e) => setDays(e.target.value)} /><span className="hint">days</span></label>
          ) : null}
          <input style={{ maxWidth: 220 }} placeholder="Search name, owner, phone" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" style={{ width: 'auto' }} checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} /> Include test shops</label>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', alignItems: 'start' }}>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>2. Tick the merchants</h3>
            <span className="hint">{loading ? <Spinner /> : `${ticked.length} of ${sellers.length} ticked`}</span>
          </div>
          {error && !aud ? <ErrorNote error={error} /> : !aud ? <Spinner /> : sellers.length === 0 ? <p className="hint">No merchant matches these filters.</p> : (
            <div className="tablewrap" style={{ maxHeight: 560, overflow: 'auto' }}>
              <table style={{ minWidth: 0 }}>
                <thead><tr>
                  <th style={{ width: 32 }}><input type="checkbox" style={{ width: 'auto' }} aria-label="Tick all" checked={allOn} onChange={() => { setConfirm(false); setUnticked(allOn ? new Set(sellers.map((s) => s.id)) : new Set()); }} /></th>
                  <th>Merchant</th><th>Phone</th><th>District</th><th className="num">Parcels</th>
                </tr></thead>
                <tbody>
                  {sellers.map((s) => (
                    <tr key={s.id} style={{ opacity: !s.phone_ok || unticked.has(s.id) ? 0.5 : 1 }}>
                      <td data-label=""><input type="checkbox" style={{ width: 'auto' }} disabled={!s.phone_ok} checked={s.phone_ok && !unticked.has(s.id)} onChange={() => tick(s.id)} aria-label={`Send to ${s.business_name}`} /></td>
                      <td data-label="Merchant">
                        <strong style={{ fontSize: 13 }}>{s.business_name}</strong> <span className="hint mono">#{s.id}</span>
                        <div className="hint">{s.owner_name} · joined {day(s.joined_at)}{s.status !== 'APPROVED' ? <> · <Badge tone="warn">{human(s.status)}</Badge></> : null}{s.is_test ? <> · <Badge>Test shop</Badge></> : null}</div>
                      </td>
                      <td data-label="Phone" className="mono" style={{ fontSize: 12 }}>{s.phone}{s.phone_ok ? null : <div className="hint" style={{ color: 'var(--rust)' }}>not a mobile — skipped</div>}</td>
                      <td data-label="District">{s.districts.join(', ') || '—'}</td>
                      <td data-label="Parcels" className="num">{s.orders}{s.last_order_at ? <div className="hint">last {day(s.last_order_at)}</div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3>3. Message</h3>
          <label className="f"><span>Text (sent from “LeoEx”)</span>
            <textarea ref={box} rows={6} maxLength={600} value={message} onChange={(e) => { setMessage(e.target.value); setConfirm(false); }} placeholder="Hi {owner}, LEOEX pickups for {business} are free this week. Book at leoex.lk" />
          </label>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            <span className="hint">Insert:</span>
            <button type="button" className="btn sm" onClick={() => insert('{business}')}>{'{business}'} shop name</button>
            <button type="button" className="btn sm" onClick={() => insert('{owner}')}>{'{owner}'} owner name</button>
          </div>
          <p className="hint" style={{ marginTop: 0 }}>
            {size.units}/{size.limit} characters · {size.segments} SMS per merchant
            {size.unicode ? ' · Sinhala/Tamil or special characters: 70 per SMS instead of 160' : ''}
          </p>
          {sample && message.trim() ? (
            <div className="note" style={{ marginBottom: 12 }}>
              <strong>Preview for {sample.business_name}</strong>
              <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{render(message, sample)}</div>
            </div>
          ) : null}
          <div className="note" style={{ marginBottom: 12 }}>
            <strong>{ticked.length} merchant(s) · about {totalSms} SMS</strong>
            <span className="hint">Every SMS costs money. The same number with the very same words is sent once; two shops on one number each get their own.</span>
          </div>
          {confirm ? <div className="note warn" style={{ marginBottom: 12 }}><strong>Send {totalSms} SMS to {ticked.length} merchant(s)?</strong>Press the button again to send.</div> : null}
          {error && aud ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || loading || !message.trim() || ticked.length === 0} onClick={send}>{busy ? <Spinner /> : confirm ? 'Yes, send now' : 'Send SMS'}</button>
            {confirm ? <button className="btn ghost" onClick={() => setConfirm(false)}>Cancel</button> : null}
          </div>
          {result ? (
            <div className="note" style={{ marginTop: 14 }}>
              <strong>{result.queued} message(s) are going out now</strong>
              <span className="hint">
                {result.duplicates ? `${result.duplicates} exact repeat(s) left out. ` : ''}
                {result.invalid.length ? `${result.invalid.length} merchant(s) skipped (no mobile number): ${result.invalid.map((i) => i.businessName).join(', ')}.` : ''}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3>Recent SMS sends</h3>
        {history.error ? <ErrorNote error={history.error} /> : !history.data ? <Spinner /> : history.data.length === 0 ? <p className="hint">Nothing sent yet.</p> : (
          <div className="tablewrap" style={{ border: 0 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>When</th><th>Message</th><th className="num">Merchants</th><th>Result</th><th></th></tr></thead>
              <tbody>
                {history.data.map((c) => (
                  <CampaignRow key={c.campaign} c={c} open={open === c.campaign} live={live === c.campaign}
                    onToggle={() => setOpen(open === c.campaign ? null : c.campaign)} onChange={history.reload} onDone={() => setLive(null)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Page>
  );
}

function CampaignRow({ c, open, live, onToggle, onChange, onDone }: { c: Campaign; open: boolean; live: boolean; onToggle: () => void; onChange: () => void; onDone: () => void }) {
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [resuming, setResuming] = useState(false);

  // While a send is running, follow it every two seconds until nothing is left waiting.
  useEffect(() => {
    if (!open && !live) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const d = await api<CampaignDetail>(`/v1/admin/seller-sms/campaigns/${c.campaign}`);
        if (stop) return;
        setDetail(d);
        if (d.waiting > 0 && live) timer = setTimeout(load, 2000);
        else if (live) { onDone(); onChange(); }
      } catch (e) { if (!stop) setError(e); }
    };
    void load();
    return () => { stop = true; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, live, c.campaign]);

  const d = detail ?? c;
  const done = d.sent + d.failed + d.unknown;
  const resume = async () => {
    setResuming(true);
    try { await api(`/v1/admin/seller-sms/campaigns/${c.campaign}/resume`, { method: 'POST' }); onChange(); } catch (e) { setError(e); } finally { setResuming(false); }
  };

  return (
    <>
      <tr>
        <td data-label="When" className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{when(c.at)}{c.by_name ? <div className="hint">{c.by_name}</div> : null}</td>
        <td data-label="Message"><div className="hint" style={{ whiteSpace: 'pre-wrap', maxWidth: 520 }}>{c.message}</div></td>
        <td data-label="Merchants" className="num">{d.total}<div className="hint">{c.segments} SMS</div></td>
        <td data-label="Result">
          <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
            <Badge tone="go">{d.sent} sent</Badge>
            {d.failed ? <Badge tone="bad">{d.failed} failed</Badge> : null}
            {d.waiting ? <Badge tone="info">{d.waiting} waiting</Badge> : null}
            {d.unknown ? <Badge tone="warn">{d.unknown} unknown</Badge> : null}
          </div>
          {d.waiting > 0 ? <div style={{ height: 4, background: 'var(--surface-2)', borderRadius: 4, marginTop: 6, overflow: 'hidden' }}><div style={{ width: `${Math.round((done / Math.max(1, d.total)) * 100)}%`, height: '100%', background: 'var(--pine)' }} /></div> : null}
        </td>
        <td data-label=""><button type="button" className="btn ghost sm" onClick={onToggle}>{open ? 'Hide' : 'Details'}</button></td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={5} data-label="">
            {error ? <ErrorNote error={error} /> : !detail ? <Spinner /> : (
              <div>
                {detail.waiting > 0 && !live ? (
                  <div className="note warn" style={{ marginBottom: 10 }}>
                    <strong>{detail.waiting} message(s) never went out</strong>
                    <span className="hint">Usually the server restarted mid-send. Messages marked “unknown” are not sent again, because they may already have gone.</span>
                    <div><button type="button" className="btn sm" disabled={resuming} onClick={resume}>{resuming ? <Spinner /> : 'Send the rest'}</button></div>
                  </div>
                ) : null}
                <table style={{ minWidth: 0 }}>
                  <tbody>
                    {detail.messages.map((m) => (
                      <tr key={m.id}>
                        <td data-label="Merchant">{m.business_name ?? '—'}{m.seller_id != null ? <span className="hint mono"> #{m.seller_id}</span> : null}</td>
                        <td data-label="Phone" className="mono" style={{ fontSize: 12 }}>{m.phone}</td>
                        <td data-label="Status">
                          <Badge tone={m.state === 'SENT' ? 'go' : m.state === 'FAILED' ? 'bad' : m.state === 'WAITING' ? 'info' : 'warn'}>{human(m.state)}</Badge>
                          {m.error ? <div className="hint" style={{ color: 'var(--rust)' }}>{m.error}</div> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </td>
        </tr>
      ) : null}
    </>
  );
}
