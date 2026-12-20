import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, grams, money, when } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Waiting {
  key: string; tracking_number: string | null; status: string; status_label: string;
  seller: string; recipient: string; recipient_phone: string; destination: string;
  courier: string | null; cod_minor: string; weight_grams: number; pieces: number; created_at: string;
}
interface Draft { key: string; reference: string; seller: string; reason: string; created_at: string }
interface Res { now: string; waiting_total: number; drafts_total: number; waiting: Waiting[]; drafts: Draft[] }

const POLL_MS = 8_000;
const REMIND_MS = 120_000;
const LS_SEEN = 'leoex.alerts.seen';
const LS_ARMED = 'leoex.alerts.armed';
const LS_REMIND = 'leoex.alerts.remind';

function readSeen(): Set<string> | null {
  try { const raw = localStorage.getItem(LS_SEEN); return raw ? new Set(JSON.parse(raw) as string[]) : null; } catch { return null; }
}
function writeSeen(seen: Set<string>) {
  try { localStorage.setItem(LS_SEEN, JSON.stringify([...seen].slice(-600))); } catch { /* private mode */ }
}
function readFlag(key: string, fallback: boolean): boolean {
  try { const v = localStorage.getItem(key); return v == null ? fallback : v === '1'; } catch { return fallback; }
}
function writeFlag(key: string, v: boolean) { try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* ignore */ } }

/**
 * The ring itself, synthesised with the Web Audio API so no sound file has to
 * pass the CSP or be downloaded. A rising two-tone chirp, repeated until
 * someone presses "Got it" — the same shape of sound a ride-hailing driver
 * app makes for a new job, loud enough to hear from across a counter.
 */
class Alarm {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;

  /** Must be called from a click: browsers refuse to start audio otherwise. */
  unlock(): boolean {
    try {
      if (!this.ctx) this.ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return true;
    } catch { return false; }
  }
  get ready(): boolean { return this.ctx?.state === 'running'; }
  onState(fn: () => void) { this.ctx?.addEventListener('statechange', fn); return () => this.ctx?.removeEventListener('statechange', fn); }

  private tone(at: number, freq: number, dur: number, gain = 0.5) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(freq, at);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(this.ctx.destination);
    o.start(at); o.stop(at + dur + 0.02);
  }
  /** One "new order" phrase: three quick rising notes and a long high one. */
  phrase() {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const t = this.ctx.currentTime + 0.02;
    this.tone(t, 880, 0.14); this.tone(t + 0.17, 1108, 0.14); this.tone(t + 0.34, 1318, 0.14);
    this.tone(t + 0.56, 1760, 0.42, 0.55);
  }
  /** A quieter two-note reminder, for the "still waiting" nudge. */
  chime() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.02;
    this.tone(t, 1046, 0.16, 0.35); this.tone(t + 0.2, 1568, 0.3, 0.35);
  }
  private siren: { osc: OscillatorNode; lfo: OscillatorNode; gain: GainNode } | null = null;
  /**
   * A continuous siren: one oscillator swept up and down by a slow LFO, with
   * no silence between phrases, until stopLoop(). The dispatcher asked for a
   * ring that does not let up ("digata adinna oona").
   */
  startLoop() {
    if (!this.ctx || this.siren) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1100, t);
    // LFO wobbles the pitch ±350 Hz about 3 times a second: the classic siren.
    const lfo = this.ctx.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.setValueAtTime(2.8, t);
    const depth = this.ctx.createGain();
    depth.gain.setValueAtTime(350, t);
    lfo.connect(depth).connect(osc.frequency);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.05);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(t); lfo.start(t);
    this.siren = { osc, lfo, gain };
  }
  stopLoop() {
    if (this.timer != null) { window.clearInterval(this.timer); this.timer = null; }
    const s = this.siren; this.siren = null;
    if (!s || !this.ctx) return;
    const t = this.ctx.currentTime;
    s.gain.gain.cancelScheduledValues(t);
    s.gain.gain.setValueAtTime(s.gain.gain.value || 0.5, t);
    s.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    s.osc.stop(t + 0.2); s.lfo.stop(t + 0.2);
  }
  get looping(): boolean { return this.siren != null || this.timer != null; }
}

const alarm = new Alarm();

/**
 * Order alerts: the screen a dispatcher leaves open on a second monitor or a
 * phone. It polls for parcels booked and not yet collected, and when a parcel
 * appears that this browser has not seen before it rings, flashes the tab
 * title and (if allowed) raises a system notification — and keeps ringing
 * until someone presses "Got it". Nothing is changed from here; the rows link
 * to the ordinary parcel and pending-booking screens.
 */
export default function OrderAlerts() {
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [armed, setArmed] = useState(() => readFlag(LS_ARMED, false));
  const [remind, setRemind] = useState(() => readFlag(LS_REMIND, false));
  const [soundReady, setSoundReady] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);
  const [ringing, setRinging] = useState(false);
  const [notifState, setNotifState] = useState<NotificationPermission | 'unsupported'>(
    () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission),
  );
  const seen = useRef<Set<string> | null>(readSeen());
  const lastRemind = useRef(0);
  const armedRef = useRef(armed);
  const remindRef = useRef(remind);
  armedRef.current = armed; remindRef.current = remind;

  const ring = useCallback((count: number, first: Waiting | Draft | undefined) => {
    setRinging(true);
    if (armedRef.current) alarm.startLoop();
    try { navigator.vibrate?.([300, 120, 300, 120, 600]); } catch { /* not a phone */ }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const who = first ? `${first.seller}` : '';
      const n = new Notification(count === 1 ? 'New order' : `${count} new orders`, {
        body: who ? `${who} — open Order alerts to see it` : 'Open Order alerts to see them',
        tag: 'leoex-order-alert', renotify: true,
      } as NotificationOptions);
      n.onclick = () => { window.focus(); n.close(); };
    }
  }, []);

  const acknowledge = useCallback(() => {
    alarm.stopLoop(); setRinging(false); setFresh([]);
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api<Res>('/v1/admin/order-alerts');
      setRes(r); setError(null);
      const keys = [...r.waiting.map((w) => w.key), ...r.drafts.map((d) => d.key)];
      if (seen.current == null) {
        // First ever visit from this browser: the backlog is not "new", so
        // list it quietly and only ring for what arrives from now on.
        seen.current = new Set(keys); writeSeen(seen.current); return;
      }
      const unseen = keys.filter((k) => !seen.current!.has(k));
      if (unseen.length > 0) {
        for (const k of unseen) seen.current.add(k);
        writeSeen(seen.current);
        setFresh((f) => [...unseen, ...f]);
        const first = r.waiting.find((w) => w.key === unseen[0]) ?? r.drafts.find((d) => d.key === unseen[0]);
        ring(unseen.length, first);
      } else if (remindRef.current && armedRef.current && !alarm.looping && r.waiting_total + r.drafts_total > 0
        && Date.now() - lastRemind.current > REMIND_MS) {
        lastRemind.current = Date.now(); alarm.chime();
      }
    } catch (e) { setError(e); }
  }, [ring]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => { void load(); }, POLL_MS);
    return () => { window.clearInterval(t); alarm.stopLoop(); };
  }, [load]);

  // Flash the tab title while ringing so a hidden tab still shows it.
  useEffect(() => {
    if (!ringing) { document.title = 'Order alerts — LEOEX'; return; }
    let on = false;
    const t = window.setInterval(() => { on = !on; document.title = on ? `🔔 ${fresh.length} NEW ORDER${fresh.length === 1 ? '' : 'S'}` : 'Order alerts — LEOEX'; }, 900);
    return () => { window.clearInterval(t); document.title = 'Order alerts — LEOEX'; };
  }, [ringing, fresh.length]);

  // Browsers only start audio after a click. Try at once (a site used every
  // day is often allowed), then let the first click anywhere do it — and if a
  // parcel arrived while we were still muted, start the siren right then,
  // instead of staying silent until the next one.
  const ringingRef = useRef(false);
  ringingRef.current = ringing;
  useEffect(() => {
    if (!armed) return;
    const sync = () => {
      const ok = alarm.ready;
      setSoundReady(ok);
      if (ok && ringingRef.current) alarm.startLoop();
    };
    alarm.unlock(); sync();
    const off = alarm.onState(sync);
    const unlock = () => { alarm.unlock(); window.setTimeout(sync, 50); };
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('keydown', unlock);
    return () => { off(); document.removeEventListener('pointerdown', unlock); document.removeEventListener('keydown', unlock); };
  }, [armed]);

  const toggleArmed = () => {
    const next = !armed;
    setArmed(next); writeFlag(LS_ARMED, next);
    if (next) { alarm.unlock(); setSoundReady(alarm.ready); alarm.chime(); } else { alarm.stopLoop(); setRinging(false); }
  };
  const askNotify = async () => {
    if (typeof Notification === 'undefined') return;
    const p = await Notification.requestPermission(); setNotifState(p);
  };

  const freshSet = new Set(fresh);
  const total = res ? res.waiting_total + res.drafts_total : 0;

  return (
    <Page title="Order alerts"
      crumb={[{ label: 'Parcels', to: '/admin/shipments' }, { label: 'Order alerts' }]}
      description="Leave this open. It rings like a ride-hailing app the moment a merchant books a parcel, and keeps ringing until someone presses Got it."
      actions={
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          {notifState === 'default' ? <button className="btn sm" onClick={askNotify}>Allow desktop notifications</button> : null}
          <button className={`btn ${armed ? 'primary' : ''}`} onClick={toggleArmed}>
            {armed ? '🔔 Alarm on' : '🔕 Alarm off — turn on'}
          </button>
        </div>
      }>
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}

      {!armed ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>The alarm is off in this browser.</strong> Press <b>Alarm off — turn on</b> above. Browsers only play sound after
          you have clicked once, so the switch has to be pressed on each computer that should ring.
        </div>
      ) : !soundReady ? (
        <div className="note warn" style={{ marginBottom: 14 }}>
          <strong>Click anywhere on the page once</strong> so the browser lets the alarm sound play.
        </div>
      ) : null}

      <div className={`alarm-banner ${ringing ? 'ringing' : total > 0 ? 'waiting' : 'clear'}`} role="status" aria-live="assertive">
        {ringing ? (
          <>
            <div className="alarm-big">{fresh.length}</div>
            <div className="alarm-text">
              <div className="alarm-title">New order{fresh.length === 1 ? '' : 's'} just came in</div>
              <div className="alarm-sub">Ringing until someone takes it. The new rows are marked below.</div>
            </div>
            {armed && !soundReady
              ? <button className="btn alarm-ack" onClick={() => { alarm.unlock(); window.setTimeout(() => { setSoundReady(alarm.ready); if (alarm.ready) alarm.startLoop(); }, 50); }}>🔇 Muted by the browser — tap to hear</button>
              : null}
            <button className="btn alarm-ack" onClick={acknowledge}>Got it — stop ringing</button>
          </>
        ) : (
          <>
            <div className="alarm-big">{res ? total : <Spinner />}</div>
            <div className="alarm-text">
              <div className="alarm-title">{total === 0 ? 'Nothing waiting' : `Waiting for a pickup or a price`}</div>
              <div className="alarm-sub">
                {res ? <>{res.waiting_total} parcel{res.waiting_total === 1 ? '' : 's'} booked and not yet collected · {res.drafts_total} counter booking{res.drafts_total === 1 ? '' : 's'} without a price</> : 'Loading…'}
                {' '}· checks every {POLL_MS / 1000} s
              </div>
            </div>
            <label className="alarm-remind">
              <input type="checkbox" checked={remind} onChange={(e) => { setRemind(e.target.checked); writeFlag(LS_REMIND, e.target.checked); }} />
              Chime every 2 min while anything waits
            </label>
          </>
        )}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3>Parcels waiting to be collected <span className="hint">newest first</span></h3>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Tracking</th><th>Merchant</th><th>Recipient</th><th>To</th><th style={{ textAlign: 'right' }}>COD</th><th>Status</th><th>Booked</th></tr>
            </thead>
            <tbody>
              {!res ? <tr><td colSpan={7}><Spinner /></td></tr>
                : res.waiting.length === 0 ? <tr><td colSpan={7} className="empty">Every booked parcel has been collected.</td></tr>
                : res.waiting.map((w) => (
                  <tr key={w.key} className={freshSet.has(w.key) ? 'alarm-fresh' : ''}>
                    <td>{w.tracking_number
                      ? <Link className="mono" to={`/admin/shipments/${w.tracking_number}`}>{w.tracking_number}</Link>
                      : <span className="hint">—</span>}
                      {freshSet.has(w.key) ? <div><Badge tone="bad">NEW</Badge></div> : null}</td>
                    <td><strong>{w.seller}</strong>{w.courier ? <div className="hint">{w.courier}</div> : null}</td>
                    <td>{w.recipient}<div className="hint mono">{w.recipient_phone}</div></td>
                    <td>{w.destination}<div className="hint">{grams(w.weight_grams)}{w.pieces > 1 ? ` · ${w.pieces} pcs` : ''}</div></td>
                    <td className="num">{w.cod_minor === '0' ? '—' : money(w.cod_minor)}</td>
                    <td><Badge tone={w.status === 'PICKUP_REQUESTED' ? 'info' : 'warn'}>{w.status_label}</Badge></td>
                    <td className="hint">{when(w.created_at)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {res && res.waiting_total > res.waiting.length ? (
          <p className="hint" style={{ marginTop: 10 }}>Showing the newest {res.waiting.length} of {res.waiting_total}. <Link to="/admin/shipments?status=CONFIRMED">See all parcels</Link>.</p>
        ) : null}
      </div>

      {res && res.drafts.length > 0 ? (
        <div className="card" style={{ marginTop: 14 }}>
          <h3>Counter bookings that need a price <Link className="hint" to="/admin/pending-orders">open the screen</Link></h3>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Reference</th><th>Merchant</th><th>Held because</th><th>Taken</th></tr></thead>
              <tbody>
                {res.drafts.map((d) => (
                  <tr key={d.key} className={freshSet.has(d.key) ? 'alarm-fresh' : ''}>
                    <td><Link className="mono" to="/admin/pending-orders">{d.reference}</Link>{freshSet.has(d.key) ? <div><Badge tone="bad">NEW</Badge></div> : null}</td>
                    <td><strong>{d.seller}</strong></td>
                    <td className="hint">{d.reason}</td>
                    <td className="hint">{when(d.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <p className="hint" style={{ marginTop: 14 }}>
        Each browser remembers which parcels it has already shown, so refreshing the page does not ring again.
        The alarm only runs while this page is open — keep it in its own tab or on a spare screen.
        <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => { alarm.unlock(); setSoundReady(alarm.ready); alarm.startLoop(); window.setTimeout(() => { if (!ringing) alarm.stopLoop(); }, 2000); }}>Test the sound</button>
      </p>
    </Page>
  );
}
