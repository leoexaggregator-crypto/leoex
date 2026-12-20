import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { useSite } from './components/PublicLayout';

/**
 * Maintenance mode on the website.
 *
 * The admin switch (`maintenance.enabled`, System settings) puts the public
 * site, tracking and the seller portal behind a "we'll be back soon" page.
 * Platform staff see the same page on the public site (so they can tell the
 * switch has taken effect) but keep the /admin console, and /login stays
 * reachable so staff can get in (the API refuses everyone else).
 * The state is polled every minute and re-checked the moment any request
 * comes back 503 MAINTENANCE, so the page appears — and clears — promptly.
 */
/** `page`: which page shows while the switch is on — planned maintenance or "server down". */
export interface MaintenanceState { enabled: boolean; message: string; page: 'maintenance' | 'down' }

const Ctx = createContext<MaintenanceState>({ enabled: false, message: '', page: 'maintenance' });
const POLL_MS = 60_000;

export function MaintenanceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MaintenanceState>({ enabled: false, message: '', page: 'maintenance' });
  const check = useCallback(async () => {
    try {
      const res = await fetch('/v1/public/maintenance', { cache: 'no-store' });
      if (res.ok) { const body = (await res.json()) as MaintenanceState; setState({ enabled: !!body.enabled, message: body.message ?? '', page: body.page === 'down' ? 'down' : 'maintenance' }); }
    } catch { /* offline: keep what we have */ }
  }, []);
  useEffect(() => {
    void check();
    const timer = setInterval(check, POLL_MS);
    const onSignal = () => { void check(); };
    const onVisible = () => { if (!document.hidden) void check(); };
    window.addEventListener('leoex:maintenance', onSignal);
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); window.removeEventListener('leoex:maintenance', onSignal); document.removeEventListener('visibilitychange', onVisible); };
  }, [check]);
  const value = useMemo(() => state, [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMaintenance(): MaintenanceState {
  return useContext(Ctx);
}

/** Paths that stay reachable for everyone so staff can sign in. */
const OPEN = ['/login', '/forgot-password'];

export function MaintenanceGate({ children }: { children: ReactNode }) {
  const { enabled, message, page } = useMaintenance();
  const { me, loading } = useAuth();
  const location = useLocation();
  if (!enabled) return <>{children}</>;
  if (loading) return <>{children}</>;
  const under = (p: string) => location.pathname === p || location.pathname.startsWith(`${p}/`);
  if (OPEN.some(under)) return <>{children}</>;
  // Staff see the same maintenance page as everyone else on the public site,
  // so a super admin can see that the switch has taken effect. Only the admin
  // console stays open to them, which is where the switch is turned back off.
  const staff = me?.type === 'ADMIN';
  if (staff && under('/admin')) return <>{children}</>;
  return page === 'down' ? <ServerDownPage message={message} staff={staff} /> : <MaintenancePage message={message} staff={staff} />;
}

const STYLES = `
.mx{position:fixed;inset:0;overflow:auto;overscroll-behavior:contain;background:#0F1012;color:#fff;font-family:Archivo,Inter,system-ui,-apple-system,sans-serif;display:grid;place-items:center;padding:28px;-webkit-font-smoothing:antialiased}
.mx .mx-bg{position:fixed;inset:0;pointer-events:none;z-index:0}
.mx .mx-bg img{width:100%;height:100%;object-fit:cover;object-position:center 60%;opacity:.5;display:block}
.mx .mx-bg::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(15,16,18,.55),rgba(15,16,18,.86) 55%,rgba(15,16,18,.97))}
.mx .mx-wrap{position:relative;z-index:1;width:100%;max-width:1060px;display:grid;grid-template-columns:1.15fr .85fr;gap:48px;align-items:center;animation:mx-in .7s cubic-bezier(.2,.8,.2,1) both}
.mx .mx-brand{display:inline-block;margin-bottom:30px}
.mx .mx-brand img{height:44px;width:auto;background:#681914;padding:8px 14px;border-radius:10px;display:block}
.mx .mx-chip{display:inline-flex;align-items:center;gap:9px;padding:7px 13px;border-radius:6px;background:#E8A621;color:#0F1012;font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin-bottom:20px}
.mx .mx-chip i{width:8px;height:8px;border-radius:99px;background:#0F1012;animation:mx-blink 1.6s ease-in-out infinite}
.mx h1{font-size:clamp(40px,6vw,72px);line-height:.98;letter-spacing:-.035em;font-weight:800;margin:0 0 18px;color:#fff}
.mx h1 em{font-style:normal;color:#F6C453}
.mx .mx-rule{width:72px;height:5px;background:#D9232E;margin:0 0 22px}
.mx p.mx-msg{font-size:clamp(15.5px,1.5vw,18px);line-height:1.65;color:rgba(255,255,255,.8);margin:0 0 28px;max-width:52ch}
.mx .mx-acts{display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.mx .mx-b1,.mx .mx-b2{height:50px;padding:0 24px;border-radius:8px;font-weight:800;font-size:15px;display:inline-flex;align-items:center;gap:8px;cursor:pointer;text-decoration:none;transition:transform .12s,background .15s,color .15s;border:1.5px solid transparent;font-family:inherit}
.mx .mx-b1{background:#D9232E;color:#fff;box-shadow:0 10px 24px -10px rgba(217,35,46,.8)}
.mx .mx-b1:hover{background:#B4161F;transform:translateY(-1px)}
.mx .mx-b2{background:transparent;color:#fff;border-color:rgba(255,255,255,.55)}
.mx .mx-b2:hover{background:#fff;color:#0F1012}
.mx .mx-auto{font-size:13px;color:rgba(255,255,255,.6);display:flex;align-items:center;gap:8px;width:100%;margin-top:4px}
.mx .mx-auto b{font-variant-numeric:tabular-nums;color:#F6C453}
.mx .mx-ring{width:16px;height:16px;border-radius:50%;border:2px solid rgba(255,255,255,.2);border-top-color:#F6C453;animation:mx-spin 1s linear infinite}
.mx .mx-help{margin-top:34px;display:flex;gap:14px;flex-wrap:wrap}
.mx .mx-help a{display:block;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);border-radius:8px;padding:12px 16px;min-width:180px;text-decoration:none;color:#fff}
.mx .mx-help small{display:block;font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:#F6C453;font-weight:800;margin-bottom:2px}
.mx .mx-help b{font-size:18px;font-weight:800;letter-spacing:-.01em}
.mx .mx-code{margin-top:22px;font-size:12px;color:rgba(255,255,255,.4)}
.mx .mx-code b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:rgba(255,255,255,.6);font-weight:600;letter-spacing:.04em}
.mx .mx-board{background:#fff;color:#151618;border-radius:12px;padding:26px 26px 22px;box-shadow:0 30px 70px -30px rgba(0,0,0,.8);position:relative;overflow:hidden;max-width:440px;width:100%;justify-self:end}
.mx .mx-board::before{content:"";position:absolute;left:0;top:0;right:0;height:6px;background:linear-gradient(90deg,#E8A621 0 60%,#D9232E 60% 100%)}
.mx .mx-board h3{font-size:12px;letter-spacing:.16em;text-transform:uppercase;font-weight:800;color:#D9232E;margin:6px 0 16px}
.mx .mx-row{display:flex;align-items:center;gap:12px;padding:13px 0;border-top:1px solid #E6E6E3}
.mx .mx-row:first-of-type{border-top:0}
.mx .mx-row i{width:12px;height:12px;border-radius:50%;flex:none}
.mx .mx-row i.gold{background:#E8A621;box-shadow:0 0 0 0 rgba(232,166,33,.6);animation:mx-ping 1.8s ease-out infinite}
.mx .mx-row i.go{background:#0F7A5C}
.mx .mx-row i.grey{background:#CFCFCB}
.mx .mx-row b{display:block;font-size:14.5px;font-weight:800;color:#151618}
.mx .mx-row span{display:block;font-size:12.5px;color:#6F7278;margin-top:1px}
.mx .mx-row em{margin-left:auto;font-style:normal;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;padding:4px 8px;border-radius:4px;background:#FBF1D8;color:#8A5A00;white-space:nowrap}
.mx .mx-row em.go{background:#DFF2E8;color:#0B5A44}
.mx .mx-row em.grey{background:#F5F5F3;color:#6F7278}
.mx .mx-bar{margin-top:18px;height:6px;border-radius:99px;background:#F5F5F3;overflow:hidden}
.mx .mx-bar i{display:block;height:100%;width:40%;border-radius:99px;background:linear-gradient(90deg,#E8A621,#D9232E);animation:mx-slide 2.2s ease-in-out infinite}
.mx .mx-note{margin-top:12px;font-size:12.5px;color:#6F7278;line-height:1.5}
@keyframes mx-in{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
@keyframes mx-ping{0%{box-shadow:0 0 0 0 rgba(232,166,33,.55)}100%{box-shadow:0 0 0 10px rgba(232,166,33,0)}}
@keyframes mx-blink{0%,100%{opacity:1}50%{opacity:.25}}
@keyframes mx-spin{to{transform:rotate(360deg)}}
@keyframes mx-slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
@media (max-width:900px){.mx{place-items:start center;padding:22px 18px 40px}.mx .mx-wrap{grid-template-columns:1fr;gap:26px}.mx .mx-board{justify-self:stretch;max-width:none}.mx .mx-brand{margin-bottom:22px}.mx .mx-brand img{height:36px}.mx h1{font-size:clamp(36px,10vw,48px)}.mx .mx-b1,.mx .mx-b2{flex:1 1 auto;justify-content:center}.mx .mx-help a{flex:1 1 auto}}
@media (prefers-reduced-motion:reduce){.mx *{animation:none!important}}
`;

const RETRY_S = 45;
const HOTLINE = '011 727 5335';
const WHATSAPP = '078 727 5335';

/**
 * Full-screen maintenance page in the site's own brand: the warehouse photo
 * under a dark fade, the logo, a plain "We'll be back soon", a status board
 * that says what still works (parcels already on the road keep moving), an
 * automatic re-check countdown, and the hotline for anyone who cannot wait.
 */
/** Seconds to the next automatic re-check; at zero it asks the provider to poll. */
function useRetryCountdown(): number {
  const [left, setLeft] = useState(RETRY_S);
  useEffect(() => {
    const t = setInterval(() => setLeft((n) => {
      if (n <= 1) { window.dispatchEvent(new Event('leoex:maintenance')); return RETRY_S; }
      return n - 1;
    }), 1000);
    return () => clearInterval(t);
  }, []);
  return left;
}

export function MaintenancePage({ message, staff = false }: { message: string; staff?: boolean }) {
  const left = useRetryCountdown();
  const site = useSite();
  const phone = site?.company.phone || HOTLINE;
  const wa = site?.company.whatsapp || WHATSAPP;
  return (
    <main className="mx" role="status" aria-live="polite">
      <style>{STYLES}</style>
      <div className="mx-bg" aria-hidden><img src="/img/hero-warehouse.webp" alt="" /></div>
      <div className="mx-wrap">
        <div>
          <a className="mx-brand" href="/"><img src="/img/logo-lockup.png" alt="LeoEx" /></a>
          <div className="mx-chip"><i /> Scheduled maintenance</div>
          <h1>We&rsquo;ll be<br /><em>back soon.</em></h1>
          <div className="mx-rule" aria-hidden />
          <p className="mx-msg">{message || 'LeoEx is being updated. Booking and tracking are paused for a short while — thank you for your patience.'}</p>
          <div className="mx-acts">
            <button type="button" className="mx-b1" onClick={() => window.location.reload()}>Try again</button>
            {staff ? <Link to="/admin/settings" className="mx-b2">Back to admin</Link> : <Link to="/login" className="mx-b2">Staff sign in</Link>}
            <span className="mx-auto"><span className="mx-ring" /> Checking again in <b>{left}s</b></span>
          </div>
          <div className="mx-help">
            <a href={`tel:${phone.replace(/\s+/g, '')}`}><small>Hotline</small><b>{phone}</b></a>
            <a href={`https://wa.me/${wa.replace(/\D/g, '').replace(/^0/, '94')}`} target="_blank" rel="noreferrer"><small>WhatsApp</small><b>{wa}</b></a>
          </div>
          {staff ? <div className="mx-code">You are signed in as staff — this is what customers and sellers see now. Turn it off in Admin → System settings.</div> : null}
          <div className="mx-code">Error code: <b>LEOEX-503-MAINTENANCE</b></div>
        </div>
        <aside className="mx-board" aria-label="Service status">
          <h3>Service status</h3>
          <div className="mx-row"><i className="gold" /><div><b>Website &amp; apps</b><span>Being updated right now</span></div><em>Maintenance</em></div>
          <div className="mx-row"><i className="go" /><div><b>Parcels on the road</b><span>Riders and couriers keep delivering</span></div><em className="go">Moving</em></div>
          <div className="mx-row"><i className="grey" /><div><b>Tracking &amp; booking</b><span>Resume the moment we are back</span></div><em className="grey">Paused</em></div>
          <div className="mx-row"><i className="go" /><div><b>Hotline</b><span>Call or WhatsApp us any time</span></div><em className="go">Open</em></div>
          <div className="mx-bar" aria-hidden><i /></div>
          <div className="mx-note">This page checks by itself and clears as soon as the update is finished. Nothing you booked is lost.</div>
        </aside>
      </div>
    </main>
  );
}

const DOWN_STYLES = `
.mx .mx-brand.dx-brand{display:block;width:fit-content;margin-bottom:22px}
.mx .mx-chip.dx-chip{background:#D9232E;color:#fff}
.mx .dx-mobile-art{display:none}
.mx .mx-chip.dx-chip i{background:#fff}
.mx .dx-head{display:flex;align-items:center;gap:22px;margin:0 0 18px}
.mx .dx-head h1{margin:0}
.mx .dx-face{width:clamp(78px,10vw,118px);height:auto;flex:none;filter:drop-shadow(0 14px 22px rgba(0,0,0,.45));animation:dx-sway 3.2s ease-in-out infinite;transform-origin:50% 90%}
.mx .dx-tear{animation:dx-tear 2.4s ease-in infinite}
.mx .dx-art{background:linear-gradient(180deg,#FFF6E3 0%,#FDEBC4 100%);border-radius:12px;padding:20px 18px 18px;box-shadow:0 30px 70px -30px rgba(0,0,0,.8);position:relative;overflow:hidden;max-width:460px;width:100%;justify-self:end;color:#151618}
.mx .dx-art::before{content:"";position:absolute;left:0;top:0;right:0;height:6px;background:linear-gradient(90deg,#D9232E 0 60%,#E8A621 60% 100%)}
.mx .dx-art svg{display:block;width:100%;height:auto;margin-top:6px}
.mx .dx-art h3{font-size:12px;letter-spacing:.16em;text-transform:uppercase;font-weight:800;color:#D9232E;margin:6px 0 2px}
.mx .dx-art p{margin:10px 2px 14px;font-size:14px;line-height:1.5;color:#3A3B40}
.mx .dx-art .mx-row{padding:10px 0}
.mx .dx-art .mx-row i.red{background:#D9232E;animation:dx-blink 1.1s ease-in-out infinite}
.mx .dx-art .mx-row em.red{background:#FDE3E4;color:#A3141C}
.mx .dx-smoke circle{animation:dx-puff 2.6s ease-out infinite;transform-box:fill-box;transform-origin:center}
.mx .dx-smoke circle:nth-child(2){animation-delay:.85s}
.mx .dx-smoke circle:nth-child(3){animation-delay:1.7s}
.mx .dx-truck{animation:dx-shake 4s ease-in-out infinite;transform-box:view-box;transform-origin:110px 248px}
.mx .dx-hazard{animation:dx-blink 1.1s ease-in-out infinite}
@keyframes dx-puff{0%{opacity:0;transform:translate(0,0) scale(.4)}15%{opacity:.85}100%{opacity:0;transform:translate(-26px,-84px) scale(1.6)}}
@keyframes dx-shake{0%,86%,100%{transform:rotate(3deg)}89%{transform:rotate(2.2deg)}92%{transform:rotate(3.6deg)}95%{transform:rotate(2.6deg)}}
@keyframes dx-blink{0%,100%{opacity:1}50%{opacity:.3}}
@keyframes dx-tear{0%{opacity:0;transform:translateY(-4px)}20%{opacity:1}80%{opacity:1;transform:translateY(16px)}100%{opacity:0;transform:translateY(20px)}}
@keyframes dx-sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
@media (max-width:900px){.mx .dx-art{justify-self:stretch;max-width:none}.mx .dx-art>svg{display:none}.mx .dx-head{gap:14px}.mx .dx-mobile-art{display:block;margin:0 0 18px;border-radius:12px;overflow:hidden;background:linear-gradient(180deg,#FFF6E3,#FDEBC4)}.mx .dx-mobile-art svg{display:block;width:100%;height:auto}}
`;

/** The big sad face beside the "Server down" heading, with a tear rolling down. */
function SadFace() {
  return (
    <svg className="dx-face" viewBox="0 0 120 120" aria-hidden>
      <circle cx="60" cy="60" r="54" fill="#F6C453" stroke="#E8A621" strokeWidth="5" />
      <path d="M29 50 q9 -11 22 -12" fill="none" stroke="#5A3A00" strokeWidth="6" strokeLinecap="round" />
      <path d="M91 50 q-9 -11 -22 -12" fill="none" stroke="#5A3A00" strokeWidth="6" strokeLinecap="round" />
      <ellipse cx="42" cy="60" rx="6.5" ry="8" fill="#2A1A00" />
      <ellipse cx="78" cy="60" rx="6.5" ry="8" fill="#2A1A00" />
      <path d="M38 92 q22 -20 44 0" fill="none" stroke="#2A1A00" strokeWidth="6.5" strokeLinecap="round" />
      <path className="dx-tear" d="M36 72 q-6 10 0 14 q6 -4 0 -14 z" fill="#5EB8F0" />
    </svg>
  );
}

/**
 * Our maroon LEOEX lorry, broken down at the roadside: front tyre flat so the
 * whole lorry leans forward, smoke out of the bonnet, a hazard triangle behind
 * it, and a sad driver in the cab. Pure SVG + CSS, no image to load while the
 * server is down.
 */
function BrokenLorry() {
  return (
    <svg viewBox="0 60 480 260" role="img" aria-label="A LEOEX delivery lorry broken down at the side of the road, smoke coming out of the bonnet">
      <rect x="0" y="262" width="480" height="58" fill="#2A2B2F" />
      <rect x="0" y="258" width="480" height="6" fill="#4A4B50" />
      {[18, 118, 218, 318, 418].map((x) => <rect key={x} x={x} y="290" width="54" height="6" rx="3" fill="#F6C453" opacity=".85" />)}
      <ellipse cx="220" cy="264" rx="190" ry="9" fill="rgba(0,0,0,.28)" />
      <g className="dx-truck">
        <rect x="36" y="94" width="232" height="134" rx="10" fill="#681914" />
        <rect x="36" y="94" width="232" height="16" rx="8" fill="#7E2219" />
        <rect x="36" y="200" width="232" height="10" fill="#E8A621" />
        <text x="152" y="166" textAnchor="middle" fontFamily="Archivo, Inter, system-ui, sans-serif" fontWeight="800" fontSize="40" letterSpacing="2" fill="#F6C453">LEOEX</text>
        <text x="152" y="188" textAnchor="middle" fontFamily="Archivo, Inter, system-ui, sans-serif" fontWeight="700" fontSize="11" letterSpacing="3" fill="#F3D9B0">COURIER · DELIVERY</text>
        <path d="M268 128 h66 q14 0 22 12 l28 42 q6 9 6 20 v26 h-122 z" fill="#8A2219" />
        <path d="M282 140 h48 q8 0 13 8 l20 30 h-81 z" fill="#CFE3F0" />
        <path d="M290 140 l-8 38" stroke="#fff" strokeWidth="5" opacity=".5" />
        <circle cx="312" cy="164" r="12" fill="#F6C453" />
        <circle cx="308" cy="162" r="1.8" fill="#2A1A00" /><circle cx="317" cy="162" r="1.8" fill="#2A1A00" />
        <path d="M307 171 q5 -4 10 0" fill="none" stroke="#2A1A00" strokeWidth="2" strokeLinecap="round" />
        <rect x="292" y="190" width="18" height="4" rx="2" fill="#5A1610" />
        <rect x="376" y="200" width="12" height="9" rx="2" fill="#FFE9A8" className="dx-hazard" />
        <rect x="374" y="222" width="22" height="10" rx="3" fill="#3A3B40" />
        <rect x="36" y="226" width="350" height="12" fill="#26272B" />
        <g><circle cx="104" cy="242" r="27" fill="#151618" /><circle cx="104" cy="242" r="11" fill="#9A9CA1" /><circle cx="104" cy="242" r="4" fill="#3A3B40" /></g>
        <g><circle cx="166" cy="242" r="27" fill="#151618" /><circle cx="166" cy="242" r="11" fill="#9A9CA1" /><circle cx="166" cy="242" r="4" fill="#3A3B40" /></g>
        <g><path d="M300 250 q0 -28 32 -28 q32 0 32 28 q0 6 -6 6 h-52 q-6 0 -6 -6 z" fill="#151618" /><ellipse cx="332" cy="238" rx="11" ry="9" fill="#9A9CA1" /><circle cx="332" cy="238" r="3.5" fill="#3A3B40" /></g>
      </g>
      <g className="dx-smoke" fill="#B9BBC0">
        <circle cx="362" cy="148" r="14" /><circle cx="370" cy="140" r="17" /><circle cx="356" cy="136" r="12" />
      </g>
      <g transform="translate(424 214)">
        <path d="M0 -36 L22 4 H-22 Z" fill="#FFF6E3" stroke="#D9232E" strokeWidth="6" strokeLinejoin="round" className="dx-hazard" />
        <rect x="-2.5" y="-22" width="5" height="14" rx="2" fill="#151618" /><circle cx="0" cy="-3" r="2.8" fill="#151618" />
        <rect x="-16" y="4" width="32" height="4" rx="2" fill="#3A3B40" />
      </g>
    </svg>
  );
}

/**
 * "Server down" page: same lock-out as maintenance, different face — for when
 * something has broken rather than a planned update. The super admin picks it
 * under Admin → System settings → Maintenance mode.
 */
export function ServerDownPage({ message, staff = false }: { message: string; staff?: boolean }) {
  const left = useRetryCountdown();
  const site = useSite();
  const phone = site?.company.phone || HOTLINE;
  const wa = site?.company.whatsapp || WHATSAPP;
  return (
    <main className="mx" role="status" aria-live="polite">
      <style>{STYLES}{DOWN_STYLES}</style>
      <div className="mx-bg" aria-hidden><img src="/img/hero-warehouse.webp" alt="" /></div>
      <div className="mx-wrap">
        <div>
          <a className="mx-brand dx-brand" href="/"><img src="/img/logo-lockup.png" alt="LeoEx" /></a>
          <div className="dx-mobile-art" aria-hidden><BrokenLorry /></div>
          <div className="mx-chip dx-chip"><i /> Server down</div>
          <div className="dx-head">
            <h1>Oops! Our<br /><em>server is down.</em></h1>
            <SadFace />
          </div>
          <div className="mx-rule" aria-hidden />
          <p className="mx-msg">{message || 'Our server is down right now and our team is already fixing it. Please try again in a little while.'}</p>
          <div className="mx-acts">
            <button type="button" className="mx-b1" onClick={() => window.location.reload()}>Try again</button>
            {staff ? <Link to="/admin/settings" className="mx-b2">Back to admin</Link> : <Link to="/login" className="mx-b2">Staff sign in</Link>}
            <span className="mx-auto"><span className="mx-ring" /> Checking again in <b>{left}s</b></span>
          </div>
          <div className="mx-help">
            <a href={`tel:${phone.replace(/\s+/g, '')}`}><small>Hotline</small><b>{phone}</b></a>
            <a href={`https://wa.me/${wa.replace(/\D/g, '').replace(/^0/, '94')}`} target="_blank" rel="noreferrer"><small>WhatsApp</small><b>{wa}</b></a>
          </div>
          {staff ? <div className="mx-code">You are signed in as staff — this is what customers and sellers see now. Turn it off in Admin → System settings.</div> : null}
          <div className="mx-code">Error code: <b>LEOEX-503-SERVER-DOWN</b></div>
        </div>
        <aside className="dx-art" aria-label="Service status">
          <h3>Broken down</h3>
          <BrokenLorry />
          <p>Even our lorry needs a mechanic sometimes. We are on it — this page clears by itself the moment we are back.</p>
          <div className="mx-row"><i className="red" /><div><b>Website &amp; apps</b><span>Down — being fixed now</span></div><em className="red">Down</em></div>
          <div className="mx-row"><i className="go" /><div><b>Parcels on the road</b><span>Riders and couriers keep delivering</span></div><em className="go">Moving</em></div>
          <div className="mx-row"><i className="go" /><div><b>Hotline</b><span>Call or WhatsApp us any time</span></div><em className="go">Open</em></div>
        </aside>
      </div>
    </main>
  );
}
