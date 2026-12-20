import { useMemo, useState } from 'react';
import { LK_DISTRICTS, LK_VIEWBOX } from './lk-districts';

export const LK_PROVINCES = [...new Set(LK_DISTRICTS.map((d) => d.p))];

export interface DistrictMapProps {
  /** Fill colour per district; `null` draws it as "nothing here". */
  fill: (district: string) => string | null;
  /** Districts drawn with a strong outline (the ones the user has picked). */
  selected?: Set<string>;
  /** Click on a district or, in province mode, on every district of that province. */
  onPick?: (districts: string[]) => void;
  mode?: 'district' | 'province';
  /** Hover text per district (shown as a native tooltip and passed to onHover). */
  tip?: (district: string) => string;
  onHover?: (district: string | null) => void;
  /** Districts drawn with a hatch pattern on top of the fill (e.g. mixed zones). */
  hatched?: Set<string>;
  /** Optional number drawn as a small pill under each district name (0/null = none). */
  count?: (district: string) => number | null;
  height?: number;
}

/**
 * Clickable Sri Lanka map: 25 districts as inline SVG paths, grouped into the
 * nine provinces. It knows nothing about zones; the page supplies colours and
 * decides what a click means, so the same map can back other admin screens.
 */
export function DistrictMap({ fill, selected, onPick, mode = 'district', tip, onHover, hatched, count, height = 420 }: DistrictMapProps) {
  const [hover, setHover] = useState<string | null>(null);
  const byProvince = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const d of LK_DISTRICTS) m.set(d.p, [...(m.get(d.p) ?? []), d.n]);
    return m;
  }, []);
  const hoverProvince = hover ? LK_DISTRICTS.find((d) => d.n === hover)?.p ?? null : null;

  return (
    <svg viewBox={LK_VIEWBOX} role="img" aria-label="Sri Lanka districts" style={{ height, width: 'auto', maxWidth: '100%', display: 'block', overflow: 'visible' }}>
      <defs>
        <pattern id="lk-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(0,0,0,.28)" strokeWidth="2" />
        </pattern>
      </defs>
      {LK_DISTRICTS.map((d) => {
        const f = fill(d.n);
        const isSel = selected?.has(d.n);
        const lit = mode === 'province' ? hoverProvince === d.p : hover === d.n;
        const title = tip ? tip(d.n) : d.n;
        return (
          <g key={d.n}
            onMouseEnter={() => { setHover(d.n); onHover?.(d.n); }}
            onMouseLeave={() => { setHover(null); onHover?.(null); }}
            onClick={() => onPick?.(mode === 'province' ? byProvince.get(d.p) ?? [d.n] : [d.n])}
            style={{ cursor: onPick ? 'pointer' : 'default' }}>
            <title>{title}</title>
            <path d={d.d} fill={f ?? 'var(--surface-3)'} stroke={isSel ? 'var(--ink)' : 'var(--surface)'} strokeWidth={isSel ? 2.2 : 0.9}
              strokeLinejoin="round" opacity={lit ? 0.82 : 1} style={{ transition: 'opacity .12s' }} />
            {hatched?.has(d.n) ? <path d={d.d} fill="url(#lk-hatch)" stroke="none" pointerEvents="none" /> : null}
          </g>
        );
      })}
      {/* province borders drawn on top so they read as one outline */}
      {mode === 'province' ? [...byProvince.entries()].map(([p, ds]) => (
        <path key={p} d={LK_DISTRICTS.filter((d) => ds.includes(d.n)).map((d) => d.d).join('')} fill="none" stroke="var(--ink)" strokeWidth={1.6} strokeLinejoin="round" pointerEvents="none" opacity={0.55} />
      )) : null}
      {LK_DISTRICTS.map((d) => (
        <text key={d.n} x={d.x} y={d.y} textAnchor="middle" dominantBaseline="middle" fontSize={11} fontWeight={600} fill="var(--ink)" pointerEvents="none" style={{ paintOrder: 'stroke', stroke: 'rgba(255,255,255,.75)', strokeWidth: 3 }}>
          {SHORT[d.n] ?? d.n}
        </text>
      ))}
      {count ? LK_DISTRICTS.map((d) => {
        const n = count(d.n);
        if (!n) return null;
        const w = 10 + String(n).length * 7;
        return (
          <g key={`c-${d.n}`} pointerEvents="none">
            <rect x={d.x - w / 2} y={d.y + 8} width={w} height={16} rx={8} fill="var(--ink)" />
            <text x={d.x} y={d.y + 16.5} textAnchor="middle" dominantBaseline="middle" fontSize={11} fontWeight={700} fill="var(--surface)">{n}</text>
          </g>
        );
      }) : null}
    </svg>
  );
}

const SHORT: Record<string, string> = {
  'Nuwara Eliya': 'N. Eliya', Anuradhapura: 'A’pura', Polonnaruwa: 'P’naruwa', Kilinochchi: 'K’nochchi', Trincomalee: 'Trinco', Batticaloa: 'Batti', Kurunegala: 'K’negala', Hambantota: 'H’tota', Monaragala: 'M’gala',
};
