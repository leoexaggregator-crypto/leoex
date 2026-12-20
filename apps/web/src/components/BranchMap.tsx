import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useResource } from './DataPage';
import { fanOffsets } from './pin-fan';
import { ErrorNote, Spinner } from './ui';

/**
 * The partner network on a real map of Sri Lanka.
 *
 * Leaflet is served from `/leaflet/` rather than a CDN — the site runs
 * `script-src 'self'`, so a CDN tag would be dropped silently (see the receipt
 * print buttons). Tiles are plain OSM raster images, which the CSP does allow
 * (`img-src … https:`), so the map draws without touching nginx.
 *
 * Every branch gets its own pin. Branches that share a coordinate — four
 * Colombo branches all resolve to the same city centre — are fanned out around
 * it in screen pixels (see `pin-fan.ts`), because stacked markers hid all but
 * the topmost and a merged marker with a count made partners invisible to a
 * desk that reads the map by counting dots.
 */

export interface BranchPin {
  id: number; name: string; code: string | null; phone: string | null; is_active: boolean;
  seller_id: number; seller: string; seller_status: string;
  city: string | null; district: string | null; address: string | null;
  orders: number; staff: number; pickups: number;
  /** Parcels booked at this branch and not yet collected. */
  pending_pickup: number;
  lat: number; lng: number; precision: 'branch' | 'address' | 'city';
}

interface MapData {
  pins: BranchPin[];
  unplaced: { id: number; name: string; seller: string; seller_id: number; city: string | null; reason: string; pending_pickup: number }[];
  districts: { district: string; branches: number; sellers: number; orders: number; pending_pickup: number }[];
  summary: {
    branches: number; placed: number; sellers: number; cities: number; districts: number; exact: number;
    pending_pickup: number; pending_unplaced: number;
  };
}

// ── The slice of Leaflet 1.9 this screen uses ──────────────────────────────
interface LBounds { pad(ratio: number): LBounds }
interface LMap {
  setView(centre: [number, number], zoom: number): LMap;
  fitBounds(bounds: LBounds, options?: Record<string, unknown>): LMap;
  setMaxBounds(bounds: LBounds): LMap;
  invalidateSize(): void;
  remove(): void;
  on(event: string, handler: () => void): LMap;
  scrollWheelZoom: { enable(): void; disable(): void };
}
interface LLayer { addTo(map: LMap): LLayer }
interface LGroup extends LLayer { clearLayers(): LGroup; addLayer(layer: unknown): LGroup }
interface LMarker { addTo(group: LGroup): LMarker; bindPopup(content: HTMLElement, options?: Record<string, unknown>): LMarker }
interface LeafletApi {
  map(el: HTMLElement, options?: Record<string, unknown>): LMap;
  tileLayer(url: string, options?: Record<string, unknown>): LLayer;
  layerGroup(): LGroup;
  marker(position: [number, number], options?: Record<string, unknown>): LMarker;
  divIcon(options: Record<string, unknown>): unknown;
  latLngBounds(points: [number, number][]): LBounds;
}

const ISLAND: [number, number] = [7.75, 80.77];
let loading: Promise<LeafletApi> | null = null;

/** Loads the vendored Leaflet once per page, on the first screen that needs it. */
function loadLeaflet(): Promise<LeafletApi> {
  const existing = (window as unknown as { L?: LeafletApi }).L;
  if (existing) return Promise.resolve(existing);
  if (loading) return loading;
  loading = new Promise<LeafletApi>((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/leaflet/leaflet.css';
    document.head.appendChild(css);

    const script = document.createElement('script');
    script.src = '/leaflet/leaflet.js';
    script.async = true;
    script.onload = () => {
      const api = (window as unknown as { L?: LeafletApi }).L;
      if (api) resolve(api); else reject(new Error('Map library loaded but did not register'));
    };
    script.onerror = () => { loading = null; reject(new Error('Map library could not be loaded')); };
    document.head.appendChild(script);
  });
  return loading;
}

const TONE: Record<string, string> = {
  APPROVED: 'ok', PENDING: 'warn', REJECTED: 'err', SUSPENDED: 'err', DISABLED: 'off',
};
const PRECISION_LABEL: Record<BranchPin['precision'], string> = {
  branch: 'exact branch coordinates',
  address: 'exact address coordinates',
  city: 'city centre — no exact coordinates on record',
};

/** Branches grouped by the coordinate they share, so the fan can be laid out. */
function cluster(pins: BranchPin[]) {
  const groups = new Map<string, BranchPin[]>();
  for (const p of pins) {
    const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(p); else groups.set(key, [p]);
  }
  return [...groups.values()];
}

/**
 * Popups are built as DOM, never as an HTML string: a business name is seller
 * input and interpolating it would be an injection. Links are wired with a
 * listener for the same reason the receipt's buttons are — and so the router
 * handles them instead of a full page load.
 */
function popupFor(group: BranchPin[], go: (to: string) => void): HTMLElement {
  const box = document.createElement('div');
  box.className = 'mappop';

  const head = document.createElement('div');
  head.className = 'mappop-head';
  head.textContent = group[0].city ?? 'Unknown city';
  const sub = document.createElement('span');
  sub.textContent = group[0].district ? ` · ${group[0].district}` : '';
  head.appendChild(sub);
  box.appendChild(head);

  for (const p of group) {
    const row = document.createElement('div');
    row.className = 'mappop-row';

    const name = document.createElement('div');
    name.className = 'mappop-name';
    name.textContent = p.name;
    if (!p.is_active) {
      const off = document.createElement('span');
      off.className = 'chip';
      off.textContent = 'inactive';
      name.appendChild(off);
    }
    row.appendChild(name);

    const seller = document.createElement('a');
    seller.className = 'mappop-seller';
    seller.href = `/admin/sellers/${p.seller_id}`;
    seller.textContent = p.seller;
    seller.addEventListener('click', (e) => { e.preventDefault(); go(`/admin/sellers/${p.seller_id}`); });
    row.appendChild(seller);

    const status = document.createElement('span');
    status.className = `chip ${TONE[p.seller_status] ?? ''}`;
    status.textContent = p.seller_status.toLowerCase();
    row.appendChild(status);

    if (p.address) {
      const addr = document.createElement('div');
      addr.className = 'mappop-addr';
      addr.textContent = p.address;
      row.appendChild(addr);
    }

    const waiting = document.createElement('div');
    waiting.className = `mappop-wait${p.pending_pickup ? '' : ' none'}`;
    waiting.textContent = p.pending_pickup
      ? `${p.pending_pickup} parcel${p.pending_pickup === 1 ? '' : 's'} waiting for pickup`
      : 'Nothing waiting for pickup';
    row.appendChild(waiting);
    if (p.pending_pickup) {
      const link = document.createElement('a');
      link.className = 'mappop-seller';
      const to = `/admin/shipments?seller_id=${p.seller_id}&status=CONFIRMED`;
      link.href = to;
      link.textContent = 'Open the parcel list';
      link.addEventListener('click', (e) => { e.preventDefault(); go(to); });
      waiting.appendChild(document.createTextNode(' · '));
      waiting.appendChild(link);
    }

    const meta = document.createElement('div');
    meta.className = 'mappop-meta';
    meta.textContent = `${p.orders} orders · ${p.staff} staff${p.phone ? ` · ${p.phone}` : ''}`;
    row.appendChild(meta);

    const src = document.createElement('div');
    src.className = 'mappop-meta';
    src.textContent = PRECISION_LABEL[p.precision];
    row.appendChild(src);

    box.appendChild(row);
  }
  return box;
}

const SELLER_STATUSES = ['APPROVED', 'PENDING', 'SUSPENDED', 'REJECTED', 'DISABLED'];

export function BranchMap({ sellerId, title, description, initialStatus = '', initialWaitingOnly = false }: {
  /** Left out on a page that already carries the heading. */
  sellerId?: number; title?: string; description?: string; initialStatus?: string;
  /** Start on the branches that have parcels waiting for pickup (the live desk). */
  initialWaitingOnly?: boolean;
}) {
  // The status filter is server-side so the district rollup and the counts
  // below the map describe the same set of sellers the pins do.
  const [status, setStatus] = useState(initialStatus);
  const endpoint = `/v1/admin/branches/map?${new URLSearchParams({
    ...(sellerId ? { seller_id: String(sellerId) } : {}),
    ...(status ? { status } : {}),
  })}`;
  const { data, error, loading: fetching } = useResource<MapData>(endpoint);
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [district, setDistrict] = useState<string | null>(null);
  const [activeOnly, setActiveOnly] = useState(false);
  const [waitingOnly, setWaitingOnly] = useState(initialWaitingOnly);
  const [mapError, setMapError] = useState<string | null>(null);

  const holder = useRef<HTMLDivElement | null>(null);
  const map = useRef<LMap | null>(null);
  const layer = useRef<LGroup | null>(null);
  const leaflet = useRef<LeafletApi | null>(null);
  const [ready, setReady] = useState(false);

  const pins = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (data?.pins ?? []).filter((p) => {
      if (activeOnly && !p.is_active) return false;
      if (waitingOnly && !p.pending_pickup) return false;
      if (district && (p.district ?? 'Unknown district') !== district) return false;
      if (!term) return true;
      return [p.name, p.seller, p.city, p.district, p.code].some((v) => v?.toLowerCase().includes(term));
    });
  }, [data, query, district, activeOnly, waitingOnly]);

  // Create the map once, tear it down with the screen.
  useEffect(() => {
    let cancelled = false;
    loadLeaflet().then((L) => {
      if (cancelled || !holder.current || map.current) return;
      leaflet.current = L;
      const m = L.map(holder.current, { scrollWheelZoom: false, zoomControl: true });
      m.setView(ISLAND, 7);
      // Sri Lanka plus a margin: panning off to the Indian Ocean helps nobody.
      m.setMaxBounds(L.latLngBounds([[5.6, 79.2], [10.1, 82.2]]).pad(0.35));
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, minZoom: 6,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(m);
      // The wheel zooms only once the map has been clicked, so scrolling the
      // page past a map does not silently zoom it.
      m.on('click', () => m.scrollWheelZoom.enable());
      m.on('mouseout', () => m.scrollWheelZoom.disable());
      layer.current = L.layerGroup();
      layer.current.addTo(m);
      map.current = m;
      setReady(true);
    }).catch((e: Error) => { if (!cancelled) setMapError(e.message); });

    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null; layer.current = null;
      setReady(false);
    };
  }, []);

  // Redraw markers whenever the filtered set changes.
  useEffect(() => {
    const L = leaflet.current;
    if (!ready || !L || !map.current || !layer.current) return;
    layer.current.clearLayers();

    const groups = cluster(pins);
    for (const group of groups) {
      const first = group[0];
      // The point the fan hangs off: without it a ring of four dots around an
      // empty centre reads as four towns rather than four branches in one.
      if (group.length > 1) {
        L.marker([first.lat, first.lng], {
          icon: L.divIcon({ className: 'pin-wrap', html: '<span class="pin-hub"></span>', iconSize: [6, 6], iconAnchor: [3, 3] }),
          interactive: false, keyboard: false,
        }).addTo(layer.current);
      }

      const fan = fanOffsets(group.length);
      group.forEach((p, i) => {
        const [dx, dy] = fan[i];
        const tone = TONE[p.seller_status] ?? '';
        // A branch with parcels waiting gets a bigger dot carrying the count,
        // so the desk reads "how many to collect where" straight off the map.
        const n = p.pending_pickup;
        const size = n ? (n > 99 ? 30 : 26) : 20;
        const half = size / 2;
        const icon = L.divIcon({
          className: 'pin-wrap',
          // Only our own number is interpolated; every name goes through the popup DOM.
          html: `<span class="pin pin-${tone}${p.precision === 'city' ? ' pin-approx' : ''}${n ? ' pin-load' : ''}">${n || ''}</span>`,
          iconSize: [size, size],
          // The anchor is the shared coordinate, so shifting it moves the dot
          // on screen while the marker stays tied to the point it belongs to.
          iconAnchor: [half - dx, half - dy],
          popupAnchor: [dx, dy - half - 1],
        });
        L.marker([p.lat, p.lng], { icon, title: n ? `${p.name} · ${n} waiting for pickup` : p.name, zIndexOffset: n ? 1000 + n : 0 })
          .bindPopup(popupFor([p], (to) => navigate(to)), { maxHeight: 280 })
          .addTo(layer.current!);
      });
    }

    if (groups.length) {
      map.current.fitBounds(L.latLngBounds(groups.map((g) => [g[0].lat, g[0].lng] as [number, number])), {
        padding: [30, 30], maxZoom: groups.length === 1 ? 13 : 11,
      });
    } else {
      map.current.setView(ISLAND, 7);
    }
    map.current.invalidateSize();
  }, [pins, ready, navigate]);

  if (error) return <div className="card">{title ? <h3>{title}</h3> : null}<ErrorNote error={error} /></div>;

  const summary = data?.summary;
  const districts = data?.districts ?? [];
  const unplaced = data?.unplaced ?? [];

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      {title ? <h3>{title} {fetching ? <Spinner /> : null}</h3> : null}
      {description ? <p className="hint" style={{ margin: '0 0 12px' }}>{description}</p> : null}

      {summary ? (
        <div className="grid g4" style={{ marginBottom: 12 }}>
          <div className="stat"><div className="k">Waiting for pickup</div><div className="v">{summary.pending_pickup}</div>
            <div className="hint">parcels booked, not yet collected</div></div>
          <div className="stat"><div className="k">Branches</div><div className="v">{summary.branches}</div></div>
          <div className="stat"><div className="k">Sellers</div><div className="v">{summary.sellers}</div></div>
          <div className="stat"><div className="k">Cities</div><div className="v">{summary.cities}</div></div>
        </div>
      ) : null}

      <div className="filters" style={{ marginBottom: 10 }}>
        <input style={{ maxWidth: 240 }} placeholder="Seller, branch or city"
          value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter pins" />
        <select style={{ maxWidth: 190 }} value={status}
          onChange={(e) => { setStatus(e.target.value); setDistrict(null); }} aria-label="Seller status">
          <option value="">All sellers</option>
          {SELLER_STATUSES.map((s) => (
            <option key={s} value={s}>{s === 'APPROVED' ? 'Approved only' : `${s.charAt(0)}${s.slice(1).toLowerCase()} only`}</option>
          ))}
        </select>
        <select style={{ maxWidth: 200 }} value={district ?? ''} onChange={(e) => setDistrict(e.target.value || null)}>
          <option value="">All districts</option>
          {districts.map((d) => <option key={d.district} value={d.district}>{d.district} ({d.branches})</option>)}
        </select>
        <label className="hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
          Active branches only
        </label>
        <label className="hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={waitingOnly} onChange={(e) => setWaitingOnly(e.target.checked)} />
          With parcels waiting only
        </label>
        <span className="hint" style={{ marginLeft: 'auto' }}>
          {fetching && !title ? <Spinner /> : `${pins.length} of ${summary?.placed ?? 0} pins shown`}
        </span>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(320px,2.2fr) minmax(220px,1fr)' }}>
        <div>
          {mapError ? (
            <div className="note warn"><strong>Map could not load.</strong>
              <div className="hint" style={{ marginTop: 3 }}>{mapError} The districts beside it still list every branch.</div>
            </div>
          ) : (
            <div className="mapbox" ref={holder} style={{ height: 460 }} />
          )}
          <div className="row" style={{ gap: 14, marginTop: 10, flexWrap: 'wrap' }}>
            <span className="hint"><i className="pin pin-ok legend" />Approved</span>
            <span className="hint"><i className="pin pin-warn legend" />Pending</span>
            <span className="hint"><i className="pin pin-err legend" />Suspended or rejected</span>
            <span className="hint"><i className="pin pin-off legend" />Disabled</span>
            <span className="hint"><i className="pin pin-ok pin-approx legend" />Placed at city centre</span>
            <span className="hint"><i className="pin pin-ok pin-load legend">7</i>Number = parcels waiting for pickup there</span>
          </div>
        </div>

        <div>
          <div className="tablewrap" style={{ border: 0, maxHeight: 460, overflowY: 'auto' }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>District</th><th style={{ textAlign: 'right' }}>Waiting</th><th style={{ textAlign: 'right' }}>Branches</th><th style={{ textAlign: 'right' }}>Orders</th></tr></thead>
              <tbody>
                {!districts.length ? (
                  <tr><td colSpan={4} className="empty">No branches yet.</td></tr>
                ) : districts.map((d) => (
                  <tr key={d.district} style={{ cursor: 'pointer' }}
                    onClick={() => setDistrict(district === d.district ? null : d.district)}>
                    <td>{district === d.district ? <strong>{d.district}</strong> : d.district}
                      <div className="hint">{d.sellers} seller{d.sellers === 1 ? '' : 's'}</div></td>
                    <td className="num">{d.pending_pickup ? <strong>{d.pending_pickup}</strong> : <span className="hint">0</span>}</td>
                    <td className="num">{d.branches}</td>
                    <td className="num">{d.orders}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {unplaced.length ? (
        <div className="note warn" style={{ marginTop: 12 }}>
          <strong>{unplaced.length} branch{unplaced.length === 1 ? '' : 'es'} could not be pinned.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            {unplaced.map((u) => `${u.seller} · ${u.name}${u.city ? ` (${u.city})` : ''}${u.pending_pickup ? ` · ${u.pending_pickup} waiting for pickup` : ''} — ${u.reason}`).join('; ')}.
            Add coordinates to the city under Geography to place them.
            {summary?.pending_unplaced ? ` ${summary.pending_unplaced} waiting parcel${summary.pending_unplaced === 1 ? ' is' : 's are'} at these branches and not on the map.` : ''}
          </div>
        </div>
      ) : null}

      {summary && summary.placed > summary.exact ? (
        <p className="hint" style={{ marginTop: 10 }}>
          {summary.placed - summary.exact} of {summary.placed} pins sit at their city centre — no branch
          or address coordinates are on record, so branches in the same city are fanned out around it
          rather than pinned at their own door.
        </p>
      ) : null}
    </div>
  );
}
