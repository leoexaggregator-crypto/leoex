import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, tokens } from '../api';
import { Icon } from './icons';

type Theme = 'system' | 'light' | 'dark';
const KEY = 'leoex.theme';

export function applyTheme(t: Theme): void {
  const root = document.documentElement;
  if (t === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
  try { localStorage.setItem(KEY, t); } catch { /* private mode */ }
}
export function loadTheme(): Theme {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; }
}

export function ThemeToggle() {
  const [t, setT] = useState<Theme>(loadTheme);
  const next: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
  const label: Record<Theme, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };
  return (
    <button className="iconbtn" title={`${label[t]} — click to change`} aria-label={label[t]}
      onClick={() => { const n = next[t]; setT(n); applyTheme(n); }}>
      {t === 'dark' ? <Icon.moon /> : t === 'light' ? <Icon.sun /> : <Icon.auto />}
    </button>
  );
}

/** Unread count polled gently; the page never depends on it. */
interface BellItem { id: string; subject: string | null; body: string | null; read: boolean; link?: string | null; event: string; image?: string | null }

/**
 * Unread badge plus an in-page popup for anything new since the last poll,
 * with a View button straight to the shipment. Polls every 30 s; the first
 * poll never pops so a page load does not replay old news.
 */
export function NotificationBell({ endpoint, href }: { endpoint: string; href: string }) {
  const [unread, setUnread] = useState(0);
  const [popup, setPopup] = useState<BellItem | null>(null);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      if (!tokens.access && !tokens.refresh) return; // a signed-out tab must not keep polling — that is the 401 storm
      api<{ unread?: number; data?: BellItem[] }>(`${endpoint}?per_page=5`).then((r) => {
      if (!alive) return;
      setUnread(r.unread ?? 0);
      const newest = r.data?.[0];
      if (newest && seen.current !== null && newest.id !== seen.current && !newest.read) {
        setPopup(newest);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => setPopup(null), 12_000);
      }
      if (newest) seen.current = newest.id; else seen.current = '';
      }).catch(() => undefined);
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => { alive = false; clearInterval(id); if (timer) clearTimeout(timer); };
  }, [endpoint]);
  return (
    <>
      <Link to={href} className="iconbtn" title={unread ? `${unread} unread` : 'Notifications'} aria-label="Notifications">
        <Icon.bell />
        {unread > 0 ? <span className="pip">{unread > 99 ? '99+' : unread}</span> : null}
      </Link>
      {popup ? (
        <div role="status" style={{ position: 'fixed', right: 18, bottom: 18, zIndex: 120, maxWidth: 360, background: 'var(--surface)', border: '1px solid var(--rule-hard)', borderLeft: '4px solid var(--pine)', borderRadius: 12, boxShadow: 'var(--shadow)', padding: '12px 14px', overflow: 'hidden' }}>
          {popup.image ? <img src={popup.image} alt="" style={{ display: 'block', width: 'calc(100% + 28px)', margin: '-12px -14px 10px', maxHeight: 170, objectFit: 'cover' }} /> : null}
          <div className="spread" style={{ gap: 10 }}>
            <strong style={{ fontSize: 13.5 }}>{popup.subject ?? popup.event.replace(/[._]/g, ' ')}</strong>
            <button className="btn ghost sm" aria-label="Dismiss" onClick={() => setPopup(null)}>✕</button>
          </div>
          {popup.body ? <div className="hint" style={{ marginTop: 4 }}>{popup.body}</div> : null}
          <div className="row" style={{ marginTop: 10, gap: 8 }}>
            {popup.link && /^\/(?![\/\\])/.test(popup.link) ? <Link className="btn sm primary" to={popup.link} onClick={() => setPopup(null)}>View</Link> : null}
            <Link className="btn sm" to={href} onClick={() => setPopup(null)}>All notifications</Link>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function PaletteTrigger({ onOpen }: { onOpen: () => void }) {
  return (
    <button className="palette-trigger" onClick={onOpen} aria-label="Open search">
      <Icon.search /> <span>Search or jump to…</span> <kbd>⌘K</kbd>
    </button>
  );
}
