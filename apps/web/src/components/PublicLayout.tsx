import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../api';

/** Admin-entered links are rendered only when they are real http(s) URLs — never javascript: or data:. */
const httpUrl = (v: string | null | undefined): string | null => (v && /^https?:\/\/[^\s]+$/i.test(v) ? v : null);

export interface SiteInfo {
  company: {
    name: string; tagline: string; email: string; phone: string; address: string;
    whatsapp: string; facebook: string; instagram: string; linkedin: string;
  };
  stats: { couriers: number; shipments: number; sellers: number; countries: number };
}

/** Cached across route changes so navigating the site does not refetch chrome. */
let cached: SiteInfo | null = null;

export function useSite(): SiteInfo | null {
  const [site, setSite] = useState<SiteInfo | null>(cached);
  useEffect(() => {
    if (cached) return;
    api<SiteInfo>('/v1/public/site')
      .then((s) => { cached = s; setSite(s); })
      .catch(() => undefined);
  }, []);
  return site;
}

const NAV = [
  { to: '/how-it-works', label: 'How it works' },
  { to: '/services', label: 'Services' },
  { to: '/for-sellers', label: 'For sellers' },
  { to: '/pricing', label: 'Pricing' },
  { to: '/track', label: 'Track' },
  { to: '/contact', label: 'Contact' },
];

/**
 * Brand lockup. The master logo is drawn on black (white LEO, red EX, gold
 * mark), so on light surfaces we show the gold mark as an image and set the
 * wordmark in type; `dark` surfaces get the full artwork.
 */
export function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <Link to="/" className={`logo ${dark ? 'dark' : ''}`} aria-label="LEOEX Delivery — home">
      <img src={dark ? '/img/logo-176.webp' : '/img/logo-lockup.png'} alt="LeoEx — Fast, Safe, Trust" className={dark ? 'logo-full' : 'logo-lockup'} />
    </Link>
  );
}

export default function PublicLayout() {
  const [open, setOpen] = useState(false);
  const site = useSite();
  const location = useLocation();

  // Close the mobile menu on navigation, and put the viewport back at the top —
  // without this, moving between long marketing pages lands mid-page.
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [location.pathname]);
  // Lock body scroll while the mobile menu is open.
  useEffect(() => { document.body.style.overflow = open ? 'hidden' : ''; return () => { document.body.style.overflow = ''; }; }, [open]);

  const year = new Date().getFullYear();
  const c = site?.company;
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on(); window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  const wa = c?.whatsapp ? `https://wa.me/${c.whatsapp.replace(/\D/g, '').replace(/^0/, '94')}` : null;

  return (
    <div className="site">
      <div className="tb">
        <div className="wrap tb-in">
          {c?.phone ? <a href={`tel:${c.phone.replace(/\s+/g, '')}`}>☎ {c.phone}</a> : null}
          {c?.email ? <a href={`mailto:${c.email}`} className="hide-sm">✉ {c.email}</a> : null}
          {wa ? <a href={wa} target="_blank" rel="noreferrer">WhatsApp {c?.whatsapp}</a> : null}
          <span className="sp" />
          <Link to="/track">Track a parcel</Link>
          <Link to="/login">Seller sign in</Link>
        </div>
      </div>
      <header className={`nav-top ${scrolled ? 'scrolled' : ''}`}>
        <div className="wrap nav-in">
          <Logo />
          {c?.phone ? (
            <a className="hotline" href={`tel:${c.phone.replace(/\s+/g, '')}`}>
              <span className="hl-ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1l-2.3 2.2z"/></svg></span>
              <span><small>Hotline</small><b>{c.phone}</b></span>
            </a>
          ) : null}
          <nav className={`nav-links ${open ? 'open' : ''}`} aria-label="Main">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'on' : '')}>
                {n.label}
              </NavLink>
            ))}
            <NavLink to="/login" className="only-sm">Seller sign in</NavLink>
            <Link to="/become-a-seller" className="btn primary only-sm" style={{ justifyContent: 'center', marginTop: 8 }}>Become a seller</Link>
            {c?.phone ? <a className="only-sm nav-hot" href={`tel:${c.phone.replace(/\s+/g, '')}`}>Hotline <b>{c.phone}</b></a> : null}
          </nav>
          <div className="nav-cta">
            <Link to="/track" className="btn hide-sm">Track</Link>
            <Link to="/become-a-seller" className="btn primary">Become a seller</Link>
            <button className="burger" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Close menu' : 'Menu'}>
              {open ? (
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
              )}
            </button>
          </div>
        </div>
        {open ? <div className="nav-scrim" onClick={() => setOpen(false)} aria-hidden="true" /> : null}
      </header>

      <main style={{ flex: 1 }}>
        <Suspense fallback={<div style={{ minHeight: '60vh' }} />}>
          <Outlet />
        </Suspense>
      </main>

      {wa ? (
        <a className="wa-fab" href={wa} target="_blank" rel="noreferrer" aria-label="Chat on WhatsApp">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.5l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2c0 1.3.9 2.6 1.1 2.8.1.2 1.9 2.9 4.6 4 1.7.7 2.3.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2l-.5-.3z"/></svg>
          <span>WhatsApp {c?.whatsapp}</span>
        </a>
      ) : null}
      <footer className="foot">
        <div className="wrap">
          <div className="foot-grid">
            <div className="about">
              <Logo dark />
              <p>{c?.tagline ?? 'One platform. Every courier. Local and worldwide.'}</p>
              <p className="foot-addr">
                {c?.address || 'Colombo, Sri Lanka'}
                {c?.email ? <><br /><a href={`mailto:${c.email}`}>{c.email}</a></> : null}
                {c?.phone ? <><br /><a href={`tel:${c.phone.replace(/\s+/g, '')}`}>{c.phone}</a></> : null}
              </p>
              {c?.phone ? <div className="foot-hot"><small>Hotline</small><a href={`tel:${c.phone.replace(/\s+/g, '')}`}>{c.phone}</a>{c.whatsapp ? <span>WhatsApp {c.whatsapp}</span> : null}</div> : null}
              <div className="foot-apps">
                <Link to="/#app" className="btn sm dark">Customer app</Link>
                <Link to="/#app" className="btn sm dark">Seller app</Link>
              </div>
            </div>
            <div>
              <h4>Company</h4>
              <ul>
                <li><Link to="/about">About</Link></li>
                <li><Link to="/how-it-works">How it works</Link></li>
                <li><Link to="/contact">Contact</Link></li>
                <li><Link to="/faq">FAQ</Link></li>
              </ul>
            </div>
            <div>
              <h4>Services</h4>
              <ul>
                <li><Link to="/services">All services</Link></li>
                <li><Link to="/local-delivery">Local delivery</Link></li>
                <li><Link to="/international-delivery">International</Link></li>
                <li><Link to="/services#cod">Cash on delivery</Link></li>
              </ul>
            </div>
            <div>
              <h4>Sellers</h4>
              <ul>
                <li><Link to="/for-sellers">Why LEOEX</Link></li>
                <li><Link to="/pricing">Pricing</Link></li>
                <li><Link to="/become-a-seller">Register</Link></li>
                <li><Link to="/login">Seller sign in</Link></li>
              </ul>
            </div>
            <div>
              <h4>Legal</h4>
              <ul>
                <li><Link to="/terms">Terms of service</Link></li>
                <li><Link to="/privacy-policy">Privacy policy</Link></li>
                <li><Link to="/delete-account">Delete your account</Link></li>
                <li><Link to="/track">Track a parcel</Link></li>
              </ul>
            </div>
          </div>
          <div className="foot-bot">
            <span>© {year} {c?.name ?? 'LEOEX'}. All rights reserved. <span className="credit">Photography: Unsplash</span></span>
            <span className="foot-social">
              {httpUrl(c?.facebook) ? <a href={httpUrl(c?.facebook)!} target="_blank" rel="noreferrer">Facebook</a> : null}
              {httpUrl(c?.instagram) ? <a href={httpUrl(c?.instagram)!} target="_blank" rel="noreferrer">Instagram</a> : null}
              {httpUrl(c?.linkedin) ? <a href={httpUrl(c?.linkedin)!} target="_blank" rel="noreferrer">LinkedIn</a> : null}
              {wa ? <a href={wa} target="_blank" rel="noreferrer">WhatsApp {c?.whatsapp}</a> : null}
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** Sets the document title and description per page. */
export function useMeta(title: string, description?: string): void {
  useEffect(() => {
    document.title = `${title} · LEOEX`;
    if (description) {
      let tag = document.querySelector('meta[name="description"]');
      if (!tag) {
        tag = document.createElement('meta');
        tag.setAttribute('name', 'description');
        document.head.appendChild(tag);
      }
      tag.setAttribute('content', description);
    }
  }, [title, description]);
}
