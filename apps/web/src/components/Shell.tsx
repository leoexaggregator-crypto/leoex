import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { Icon } from './icons';
import { CommandPalette } from './CommandPalette';
import { NotificationBell, PaletteTrigger, ThemeToggle } from './Topbar';
import { HelpBox, helpFor } from './help';
import { Spinner } from './ui';

export interface NavItem {
  to: string; label: string; permission?: string; badge?: number; group?: string;
  /** Leaves the React app entirely — the seller app bundle at /app, for one. */
  external?: boolean;
  hint?: string;
}

const GROUP_ICON: Record<string, () => JSX.Element> = {
  Overview: Icon.grid, 'Orders & delivery': Icon.truck, Partners: Icon.users,
  'Delivery network': Icon.globe, Finance: Icon.coins, Pricing: Icon.tag,
  'Delivery company money': Icon.wallet, People: Icon.users,
  Customers: Icon.user, Analytics: Icon.chart, System: Icon.cog, Money: Icon.coins,
  Manage: Icon.cog, 'Desktop tools': Icon.grid, General: Icon.grid,
  // Admin menu groups (main.tsx ADMIN_NAV).
  Home: Icon.home, Parcels: Icon.package, Merchants: Icon.users, 'Merchant payments': Icon.wallet,
  'Courier payments': Icon.truck, Books: Icon.layers, Couriers: Icon.globe, Reports: Icon.chart,
  Settings: Icon.cog, Technical: Icon.activity,
};
const OPEN_KEY = 'leoex.nav.open';
const RAIL_KEY = 'leoex.nav.rail';
const OPEN_SET_KEY = 'leoex.nav.open.admin';

/**
 * The panel's shell: a grouped sidebar with every screen in it, a slim top
 * bar, and the page.
 *
 * Every destination is visible from the sidebar on purpose. A tab bar with a
 * menu behind it was tried and rejected — an operator working through the
 * day wants to see "Manual queue", "Pickup requests" and "Failed deliveries"
 * as three lines they can click, not one tab and two taps. Groups collapse
 * so the list stays scannable, and the whole sidebar collapses to an icon
 * rail when the page needs the width.
 */
/** A phone tab: the five places a day is spent. Shown only below 900px. */
export interface TabItem { to: string; label: string; icon: () => JSX.Element; permission?: string; match?: string; }

export function Shell({ items, tabs = [], title, searchEndpoint, notificationsHref, notificationsEndpoint = '/v1/admin/notifications', surface = 'seller' }: {
  items: NavItem[]; tabs?: TabItem[]; title: string; searchEndpoint?: string; notificationsHref?: string; notificationsEndpoint?: string;
  /**
   * Which chrome to draw. `admin` is the Ops theme (ops.css): brand bar
   * across the top, every screen visible in the sidebar, no group folding.
   */
  surface?: 'admin' | 'seller';
}) {
  const admin = surface === 'admin';
  // The theme is scoped by this attribute so dialogs and toasts, which
  // render outside .shell, pick it up too.
  useEffect(() => {
    if (!admin) return;
    document.documentElement.setAttribute('data-surface', 'admin');
    return () => document.documentElement.removeAttribute('data-surface');
  }, [admin]);
  const { me, logout, can } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [palette, setPalette] = useState(false);
  const [rail, setRail] = useState(() => { try { return localStorage.getItem(RAIL_KEY) === '1'; } catch { return false; } });
  const [drawer, setDrawer] = useState(false);

  const visible = items.filter((i) => !i.permission || can(i.permission));
  // Route guard: the menu entry that owns this address (longest matching
  // path wins, so /admin/shipments/LX123 belongs to All parcels). If it needs
  // a permission this user lacks, the page is not rendered at all — the
  // server would refuse every call anyway; this just says so in one place.
  const denied = items
    .filter((i) => !i.external && i.permission && !can(i.permission))
    .filter((i) => location.pathname === i.to || location.pathname.startsWith(`${i.to}/`))
    .sort((a, b) => b.to.length - a.to.length)
    .find((i) => !items.some((o) => (!o.permission || can(o.permission)) && o.to.length > i.to.length
      && (location.pathname === o.to || location.pathname.startsWith(`${o.to}/`))));
  const groups: { name: string; items: NavItem[] }[] = [];
  for (const item of visible) {
    const name = item.group ?? 'General';
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.items.push(item); else groups.push({ name, items: [item] });
  }
  const isActiveItem = (i: NavItem) =>
    location.pathname === i.to || (i.to !== '/admin' && i.to !== '/seller' && location.pathname.startsWith(i.to + '/'));
  const activeGroup = groups.find((g) => g.items.some(isActiveItem))?.name;

  const [openGroup, setOpenGroup] = useState<string | null>(() => {
    try { return localStorage.getItem(OPEN_KEY); } catch { return null; }
  });
  useEffect(() => { if (activeGroup) setOpenGroup(activeGroup); }, [activeGroup]);
  // Admin: several groups may stand open at once. Clicking a group name
  // folds or unfolds its pages; the group holding the current page always
  // unfolds so the highlighted item is never hidden.
  const [openSet, setOpenSet] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(OPEN_SET_KEY) ?? '[]') as string[]); } catch { return new Set(); }
  });
  useEffect(() => {
    if (!admin || !activeGroup) return;
    setOpenSet((prev) => { if (prev.has(activeGroup)) return prev; const next = new Set(prev); next.add(activeGroup); return next; });
  }, [admin, activeGroup]);
  const toggleAdmin = (name: string) => {
    if (rail) { setRailState(false); }
    setOpenSet((prev) => {
      const next = new Set(prev);
      if (next.has(name) && !rail) next.delete(name); else next.add(name);
      try { localStorage.setItem(OPEN_SET_KEY, JSON.stringify([...next])); } catch { /* private mode */ }
      return next;
    });
  };
  // A navigation on a phone closes the drawer; leaving it open over the new
  // page is the single most common "the site is broken" report.
  useEffect(() => { setDrawer(false); }, [location.pathname]);

  const toggle = (name: string) => {
    if (rail) { setRailState(false); setOpenGroup(name); return; }
    const next = openGroup === name ? null : name;
    setOpenGroup(next);
    try { if (next) localStorage.setItem(OPEN_KEY, next); else localStorage.removeItem(OPEN_KEY); } catch { /* private mode */ }
  };
  const setRailState = (v: boolean) => { setRail(v); try { localStorage.setItem(RAIL_KEY, v ? '1' : '0'); } catch { /* */ } };

  // ⌘K / Ctrl-K anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const visibleTabs = tabs.filter((t) => !t.permission || can(t.permission));
  // Longest match wins, so a parcel's detail page still lights "Parcels".
  const activeTab = visibleTabs
    .filter((t) => { const b = t.match ?? t.to; return location.pathname === b || location.pathname.startsWith(`${b}/`); })
    .sort((a, b) => (b.match ?? b.to).length - (a.match ?? a.to).length)[0];

  const roleLabel = me?.roles.map((r) => r.replace(/_/g, ' ')).join(', ') ?? '';
  const initials = (me?.roles[0] ?? 'U').split('_').map((w) => w[0]?.toUpperCase()).join('').slice(0, 2);

  const signOut = async () => { await logout(); navigate('/login'); };
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const rightTools = (
    <>
      {notificationsHref ? <NotificationBell endpoint={notificationsEndpoint} href={notificationsHref} /> : null}
      <ThemeToggle />
    </>
  );

  return (
    <div className={`shell ${admin ? 'admin' : ''} ${rail ? 'rail' : ''} ${drawer ? 'drawer-open' : ''}`}>
      <div className="drawer-bg" onClick={() => setDrawer(false)} aria-hidden />
      <aside className="side">
        {admin ? (
          <NavLink to="/admin" className="sbrand" aria-label="LEOEX admin home">
            <img src="/img/logo-mark-128.png" alt="" />
            <div className="w"><b>LEO<em>EX</em></b><span>{title}</span></div>
          </NavLink>
        ) : null}
        {admin ? null : <div className="brand">
          <img className="mark" src="/img/logo-mark-128.png" alt="" style={{ objectFit: 'contain', padding: 5, background: '#681914' }} />
          <div className="txt"><b>LeoEx</b><span>{title}</span></div>
          <button className="rail-btn" title={rail ? 'Expand sidebar' : 'Collapse sidebar'} aria-label="Toggle sidebar"
            onClick={() => setRailState(!rail)}><Icon.rail /></button>
        </div>}
        <nav className="nav">
          {groups.map((g) => {
            const single = groups.length === 1;
            // Admin: groups never fold — a heading over its screens. The
            // only time a group is a button is the icon rail, where clicking
            // it opens the sidebar again.
            const isOpen = single || (admin ? !rail && openSet.has(g.name) : openGroup === g.name);
            const GIcon = GROUP_ICON[g.name] ?? Icon.grid;
            return (
              <div key={g.name} className={`nav-grp ${isOpen ? 'open' : ''} ${activeGroup === g.name ? 'active' : ''}`}>
                {admin && !single ? (
                  <button className="nav-h" onClick={() => toggleAdmin(g.name)} aria-expanded={isOpen} title={rail ? g.name : undefined}>
                    <GIcon /><span>{g.name}</span><Icon.chev />
                  </button>
                ) : !single ? (
                  <button onClick={() => toggle(g.name)} aria-expanded={isOpen} title={rail ? g.name : undefined}>
                    <GIcon /><span>{g.name}</span><Icon.chev />
                  </button>
                ) : null}
                <div className="nav-items">
                  {g.items.map((item) => (item.external ? (
                    <a key={item.to} href={item.to}><span>{item.label}</span></a>
                  ) : (
                    <NavLink key={item.to} to={item.to} end={item.to === '/admin' || item.to === '/seller'}
                      className={({ isActive }) => (isActive ? 'on' : '')}>
                      <span>{item.label}</span>
                      {item.badge ? <span className="cnt">{item.badge}</span> : null}
                    </NavLink>
                  )))}
                </div>
              </div>
            );
          })}
        </nav>
        {admin ? (
          <div className="side-foot">
            <div className="av" title={roleLabel}>{initials}</div>
            <div className="who"><b>{roleLabel}</b><span>Platform staff</span></div>
            <button className="rail-btn" title={rail ? 'Expand sidebar' : 'Collapse sidebar'} aria-label="Toggle sidebar"
              onClick={() => setRailState(!rail)}><Icon.rail /></button>
            <button className="out" title="Sign out" aria-label="Sign out" onClick={signOut}><Icon.logout /></button>
          </div>
        ) : (
          <div className="side-foot">
            <div className="av" title={roleLabel}>{initials}</div>
            <div className="who">
              <b>{roleLabel}</b>
              <span>{me?.type === 'ADMIN' ? 'Platform staff' : 'Seller account'}</span>
            </div>
            <button title="Sign out" aria-label="Sign out" onClick={signOut}><Icon.logout /></button>
          </div>
        )}
      </aside>

      <div className="main">
        {admin ? (
          <header className="opsbar">
            <button className="iconbtn menu-btn" aria-label="Open menu" onClick={() => setDrawer(true)}><Icon.rail /></button>
            {/* Phone only: the sidebar with the brand is a drawer there. */}
            <NavLink to="/admin" className="obrand" aria-label="LEOEX admin home"><b>LEO<em>EX</em></b></NavLink>
            <div className="osearch"><PaletteTrigger onOpen={() => setPalette(true)} /></div>
            <div className="oright">
              <span className="oday"><i />{today}</span>
              {rightTools}
            </div>
          </header>
        ) : (
          <div className="topsearch">
            <button className="iconbtn menu-btn" aria-label="Open menu" onClick={() => setDrawer(true)}><Icon.rail /></button>
            <PaletteTrigger onOpen={() => setPalette(true)} />
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>{rightTools}</div>
          </div>
        )}
        {/* Keyed on the path so every navigation gets the enter animation. */}
        <div key={location.pathname} style={{ display: 'contents' }}>
          {/* Pages load on demand; only the page area waits, not the menu. */}
          <Suspense fallback={<div style={{ display: 'grid', placeItems: 'center', minHeight: '40vh' }}><Spinner /></div>}>
            {denied ? <NoAccess item={denied} /> : <Outlet />}
          </Suspense>
        </div>
      </div>

      {/* The phone's bottom bar — the app's own navigation, on the panel. On a
          desktop it is display:none and the sidebar does this job. "More"
          opens the drawer, which is every screen in the panel. */}
      {visibleTabs.length ? (
        <nav className="app-tabs" aria-label="Sections">
          {visibleTabs.map((t) => {
            const TIcon = t.icon;
            return (
              <NavLink key={t.to} to={t.to} className={activeTab?.to === t.to ? 'on' : ''} end={false}>
                <TIcon /><span>{t.label}</span>
              </NavLink>
            );
          })}
          <button type="button" className={drawer ? 'on' : ''} onClick={() => setDrawer(true)}>
            <Icon.grid /><span>More</span>
          </button>
        </nav>
      ) : null}

      <CommandPalette open={palette} onClose={() => setPalette(false)} nav={visible.filter((i) => !i.external)} searchEndpoint={searchEndpoint} />
    </div>
  );
}

/** Shown in place of a page whose menu entry needs a permission this login does not hold. */
function NoAccess({ item }: { item: NavItem }) {
  return (
    <>
      <header className="topbar"><div className="tt"><h1>No access</h1>
        <p className="desc">Your role does not include <strong>{item.label}</strong>. Ask an administrator to add the <span className="mono">{item.permission}</span> permission to your role if you need this screen.</p>
      </div></header>
      <div className="content"><NavLink className="btn" to={item.to.startsWith('/admin') ? '/admin' : '/seller'}>Back to the dashboard</NavLink></div>
    </>
  );
}

export function Page({ title, description, crumb, actions, guide, children }: {
  title: string; description?: ReactNode; crumb?: { label: string; to?: string }[]; actions?: ReactNode;
  /** A plain-language "how to read this page" box, shown under the header. */
  guide?: ReactNode;
  children: ReactNode;
}) {
  // Plain-language words for this address, if help.tsx has them: they win
  // over what the page passed, so the wording lives in one place.
  const { pathname } = useLocation();
  const help = pathname.startsWith('/admin') ? helpFor(pathname) : null;
  if (help?.title) title = help.title;
  if (help?.desc) description = help.desc;
  if (!guide && help?.tips?.length) {
    guide = <HelpBox id={pathname}><ul>{help.tips.map((t, i) => <li key={i}>{t}</li>)}</ul></HelpBox>;
  }
  return (
    <>
      <header className="topbar">
        <div className="tt">
          {crumb?.length ? (
            <div className="crumb">
              {crumb.map((c, i) => (
                <span key={i} style={{ display: 'contents' }}>
                  {i > 0 ? <span>›</span> : null}
                  {c.to ? <NavLink to={c.to}>{c.label}</NavLink> : <span>{c.label}</span>}
                </span>
              ))}
            </div>
          ) : null}
          <h1>{title}</h1>
          {description ? <p className="desc">{description}</p> : null}
        </div>
        {actions ? <div className="actions">{actions}</div> : null}
      </header>
      <div className="content">{guide}{children}</div>
    </>
  );
}
