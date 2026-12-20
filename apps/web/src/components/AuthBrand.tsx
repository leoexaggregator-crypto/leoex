import { Link } from 'react-router-dom';
import { useSite } from './PublicLayout';

/**
 * The left half of the sign-in and reset pages: photo, logo, a line of
 * reassurance, and the hotline — the same brand as the public site, so
 * landing here from an SMS does not feel like a different company.
 */
export default function AuthBrand({ title, text }: { title: string; text: string }) {
  const site = useSite();
  const c = site?.company;
  const fmt = (n: number) => (n >= 1000 ? `${Math.floor(n / 1000)}K+` : n > 0 ? `${n}+` : '—');
  return (
    <section className="auth-brand">
      <div className="ab-bg" aria-hidden="true"><img src="/img/hero-warehouse.webp" alt="" /></div>
      <Link to="/" className="ab-logo" aria-label="LEOEX Delivery — home">
        <img src="/img/logo-176.webp" alt="LeoEx — Fast, Safe, Trust" />
      </Link>
      <div className="ab-main">
        <span className="ab-k">Fast. Safe. Trust.</span>
        <h1>{title}</h1>
        <p>{text}</p>
        <div className="kpis">
          <div><b>{fmt(site?.stats.shipments ?? 0)}</b><span>parcels delivered</span></div>
          <div><b>{fmt(site?.stats.sellers ?? 0)}</b><span>sellers on board</span></div>
          <div><b>25</b><span>districts covered</span></div>
        </div>
      </div>
      {c?.phone ? (
        <div className="ab-help">
          <div><small>Hotline</small><a href={`tel:${c.phone.replace(/\s+/g, '')}`}>{c.phone}</a></div>
          {c.whatsapp ? <div><small>WhatsApp</small><a href={`https://wa.me/${c.whatsapp.replace(/\D/g, '').replace(/^0/, '94')}`} target="_blank" rel="noreferrer">{c.whatsapp}</a></div> : null}
        </div>
      ) : null}
    </section>
  );
}
