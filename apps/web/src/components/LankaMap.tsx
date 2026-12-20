import { DISTRICTS, MAP, project } from './lanka-geo';

/**
 * Animated delivery-network map: real district geometry (Natural Earth 10m)
 * projected into a 600×600 canvas, hubs at their true coordinates, local
 * routes with parcels in motion and international flight arcs from BIA.
 * Pure SVG + CSS animation — no map library, no network request.
 */

type Hub = { name: string; lon: number; lat: number; big?: boolean; end?: boolean; dy?: number };

const HUBS: Hub[] = [
  { name: 'Colombo', lon: 79.861, lat: 6.927, big: true, end: true },
  { name: 'Kandy', lon: 80.636, lat: 7.291, big: true },
  { name: 'Jaffna', lon: 80.011, lat: 9.665 },
  { name: 'Galle', lon: 80.217, lat: 6.036, end: true, dy: 10 },
  { name: 'Batticaloa', lon: 81.7, lat: 7.717 },
  { name: 'Trincomalee', lon: 81.234, lat: 8.588 },
  { name: 'Anuradhapura', lon: 80.403, lat: 8.312, end: true },
  { name: 'Hambantota', lon: 81.124, lat: 6.124, dy: 10 },
  { name: 'Kurunegala', lon: 80.365, lat: 7.487, end: true },
  { name: 'Vavuniya', lon: 80.499, lat: 8.751 },
  { name: 'Badulla', lon: 81.055, lat: 6.989 },
  { name: 'Ratnapura', lon: 80.4, lat: 6.683, end: true },
];

// Road corridors between hubs. `bend` curves the line off the straight chord
// so routes read as roads rather than survey lines.
const LOCAL: [string, string, number][] = [
  ['Colombo', 'Kandy', -0.18], ['Colombo', 'Galle', 0.2], ['Galle', 'Hambantota', 0.14],
  ['Colombo', 'Kurunegala', 0.12], ['Kurunegala', 'Anuradhapura', -0.1], ['Anuradhapura', 'Vavuniya', 0.1],
  ['Vavuniya', 'Jaffna', 0.12], ['Anuradhapura', 'Trincomalee', 0.14], ['Kandy', 'Batticaloa', -0.16],
  ['Kandy', 'Badulla', 0.16], ['Colombo', 'Ratnapura', 0.1], ['Badulla', 'Hambantota', -0.14],
  ['Trincomalee', 'Batticaloa', 0.16],
];

// Which corridors carry an animated parcel, and how long a trip takes (s).
const MOVING: [number, number, number][] = [[0, 6, 0], [1, 5, 1.2], [6, 7, 0.4], [8, 7, 2], [4, 6, 2.8], [7, 6, 1.6], [2, 5, 3.4], [9, 5, 0.9]];

const BIA = project(79.884, 7.18); // Bandaranaike International, Katunayake
const PORT = project(79.845, 6.95); // Port of Colombo

// International arcs: end point, control point, label, label anchor.
const FLIGHTS: { to: [number, number]; via: [number, number]; label: string; sub: string; end?: boolean; lx: number; ly: number }[] = [
  { to: [40, 92], via: [60, 300], label: 'Dubai · London · Frankfurt', sub: 'Europe & Middle East', lx: 28, ly: 70 },
  { to: [560, 58], via: [420, 120], label: 'Delhi · Hong Kong · Tokyo', sub: 'South & East Asia', end: true, lx: 574, ly: 30 },
  { to: [560, 538], via: [330, 630], label: 'Singapore · Sydney', sub: 'Southeast Asia & Oceania', end: true, lx: 574, ly: 562 },
];
const SEA = { to: [36, 470] as [number, number], via: [120, 452] as [number, number], label: 'Sea freight · Malé · Jebel Ali', lx: 28, ly: 496 };

const PLANE = 'M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z';

function curve(a: [number, number], b: [number, number], bend: number): string {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const cx = mx - dy * bend, cy = my + dx * bend;
  return `M${a[0].toFixed(1)},${a[1].toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${b[0].toFixed(1)},${b[1].toFixed(1)}`;
}
const q = (a: [number, number], via: [number, number], b: [number, number]) =>
  `M${a[0].toFixed(1)},${a[1].toFixed(1)} Q${via[0]},${via[1]} ${b[0]},${b[1]}`;

const P: Record<string, [number, number]> = Object.fromEntries(HUBS.map((h) => [h.name, project(h.lon, h.lat)]));
const ROUTE_D = LOCAL.map(([a, b, bend]) => curve(P[a], P[b], bend));

// Graticule every half degree, for texture.
const GRID: string[] = [];
for (let lon = 78.5; lon <= 83; lon += 0.5) { const [x] = project(lon, 7); GRID.push(`M${x.toFixed(1)},0V${MAP.size}`); }
for (let lat = 4.5; lat <= 11; lat += 0.5) { const [, y] = project(80, lat); GRID.push(`M0,${y.toFixed(1)}H${MAP.size}`); }

export default function LankaMap() {
  const S = MAP.size;
  return (
    <div className="lk-map">
      <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label="Animated map of Sri Lanka showing delivery hubs, live routes between districts and international flight and sea lanes from Colombo">
        <defs>
          <radialGradient id="lkpanel" cx="45%" cy="40%" r="75%">
            <stop offset="0" stopColor="#0f3a30" /><stop offset="1" stopColor="#061410" />
          </radialGradient>
          <linearGradient id="lkland" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2b8f6c" /><stop offset="0.55" stopColor="#1b6b53" /><stop offset="1" stopColor="#0f4a3a" />
          </linearGradient>
          <filter id="lkglow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
          <filter id="lkcoast" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="4" /></filter>
          <filter id="lkshadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="14" stdDeviation="12" floodColor="#000" floodOpacity=".55" /></filter>
          <clipPath id="lkclip"><rect width={S} height={S} rx="28" /></clipPath>
        </defs>

        {/* panel */}
        <rect width={S} height={S} rx="28" fill="url(#lkpanel)" />
        <g clipPath="url(#lkclip)">
          <g className="lk-grid">{GRID.map((d, i) => <path key={i} d={d} />)}</g>
          {/* sea lane */}
          <path className="lk-sea" d={q(PORT, SEA.via, SEA.to)} />
          {/* flight arcs (drawn under the island so they read as leaving it) */}
          {FLIGHTS.map((f, i) => <path key={i} className="lk-air" d={q(BIA, f.via, f.to)} />)}
        </g>

        {/* island: coastline glow under opaque district fills */}
        <g className="lk-coast" filter="url(#lkcoast)">{DISTRICTS.map((d) => <path key={d.name} d={d.d} />)}</g>
        <g className="lk-land" filter="url(#lkshadow)">
          {DISTRICTS.map((d) => <path key={d.name} className="lk-d" d={d.d}><title>{d.name} district</title></path>)}
        </g>

        {/* local corridors + parcels */}
        <g className="lk-routes">{ROUTE_D.map((d, i) => <path key={i} className="lk-route" d={d} />)}</g>
        {MOVING.map(([r, dur, delay], i) => (
          <circle key={i} className="lk-parcel" r="4" style={{ offsetPath: `path('${ROUTE_D[r]}')`, animationDuration: `${dur}s`, animationDelay: `-${delay}s` }} />
        ))}

        {/* international movers */}
        <g clipPath="url(#lkclip)">
          {FLIGHTS.map((f, i) => (
            <g key={i} className="lk-plane" style={{ offsetPath: `path('${q(BIA, f.via, f.to)}')`, animationDuration: `${9 + i * 2}s`, animationDelay: `-${i * 3.5}s` }}>
              <path d={PLANE} transform="translate(-12 -12) scale(.9)" />
            </g>
          ))}
          <g className="lk-ship" style={{ offsetPath: `path('${q(PORT, SEA.via, SEA.to)}')` }}>
            <path d="M-9,2 h18 l-3,5 h-12 z M-5,2 v-5 h4 v-3 h3 v8" transform="scale(.9)" />
          </g>
        </g>

        {/* hubs */}
        {HUBS.map((h) => {
          const [x, y] = P[h.name];
          const off = h.big ? 15 : 11;
          return (
            <g key={h.name} className={`lk-hub ${h.big ? 'big' : ''}`} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}>
              <circle className="ring" r={h.big ? 13 : 9} />
              <circle className="halo" r={h.big ? 7 : 5} />
              <circle className="core" r={h.big ? 3.6 : 2.6} />
              <text x={h.end ? -off : off} y={(h.dy ?? 0) + 4} textAnchor={h.end ? 'end' : 'start'}>{h.name}</text>
            </g>
          );
        })}
        {/* airport + port markers */}
        <g className="lk-gate" transform={`translate(${BIA[0].toFixed(1)} ${BIA[1].toFixed(1)})`}><circle r="3" /><text x="-10" y="-6" textAnchor="end">BIA</text></g>

        {/* international labels */}
        {FLIGHTS.map((f, i) => (
          <g key={i} className="lk-intl" transform={`translate(${f.lx} ${f.ly})`}>
            <text textAnchor={f.end ? 'end' : 'start'}>{f.label}</text>
            <text className="sub" y="14" textAnchor={f.end ? 'end' : 'start'}>{f.sub}</text>
          </g>
        ))}
        <g className="lk-intl" transform={`translate(${SEA.lx} ${SEA.ly})`}>
          <text>{SEA.label}</text><text className="sub" y="14">Container &amp; LCL via Colombo Port</text>
        </g>

        {/* live badge */}
        <g className="lk-badge" transform="translate(28 560)">
          <circle className="dot" r="4" cx="6" cy="-4" />
          <text x="18">LIVE NETWORK · 25 DISTRICTS · 200+ COUNTRIES</text>
        </g>
      </svg>
      <div className="lk-legend">
        <span><i className="hub" />Hub</span>
        <span><i className="parcel" />Parcel in motion</span>
        <span><i className="route" />Local route</span>
        <span><i className="air" />International</span>
      </div>
    </div>
  );
}
