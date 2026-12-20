import { useEffect, useMemo, useRef, useState } from 'react';

export interface SeriesPoint { period: string; value: number }

/**
 * Bar chart, hand-drawn in SVG.
 *
 * A charting library would add ~90 KB to the bundle for what these screens
 * need, which is one honest comparison of magnitudes over time.
 */
export function BarChart({
  data, height = 160, format, colour = 'var(--pine)', emptyLabel,
}: {
  data: SeriesPoint[]; height?: number;
  format?: (v: number) => string; colour?: string; emptyLabel?: string;
}) {
  const max = useMemo(() => Math.max(1, ...data.map((d) => d.value)), [data]);

  if (data.length === 0) {
    return (
      <div className="empty" style={{ height, display: 'grid', placeItems: 'center' }}>
        {emptyLabel ?? 'No data in this period yet.'}
      </div>
    );
  }

  return (
    <div>
      <div className="bars" style={{ height, gap: data.length > 40 ? 1 : 3 }}>
        {data.map((d) => {
          const pct = (d.value / max) * 100;
          return (
            <div key={d.period} title={`${d.period}: ${format ? format(d.value) : d.value}`}>
              <div style={{
                // A zero-value bar still shows a hairline, so gaps in the data
                // read as zero rather than as a rendering failure.
                height: `${Math.max(pct, d.value > 0 ? 2 : 1)}%`,
                background: d.value > 0 ? colour : 'var(--rule)',
              }} />
            </div>
          );
        })}
      </div>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <span className="hint mono" style={{ fontSize: 10 }}>{data[0]?.period}</span>
        <span className="hint mono" style={{ fontSize: 10 }}>
          peak {format ? format(max) : max}
        </span>
        <span className="hint mono" style={{ fontSize: 10 }}>{data[data.length - 1]?.period}</span>
      </div>
    </div>
  );
}

/** Proportional bar. Used for status distributions and success rates. */
export function DistBar({ segments }: {
  segments: { label: string; value: number; colour: string }[];
}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (total === 0) return <div className="empty">Nothing to show yet.</div>;
  return (
    <div>
      <div style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', marginBottom: 10 }}>
        {segments.filter((s) => s.value > 0).map((s) => (
          <div key={s.label} style={{ width: `${(s.value / total) * 100}%`, background: s.colour }}
            title={`${s.label}: ${s.value}`} />
        ))}
      </div>
      <div className="row" style={{ gap: 14 }}>
        {segments.map((s) => (
          <span key={s.label} className="hint" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: s.colour, display: 'inline-block' }} />
            {s.label} <b style={{ color: 'var(--ink)' }}>{s.value}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

export function RangePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="row" style={{ gap: 4 }}>
      {[['7d', '7 days'], ['30d', '30 days'], ['3m', '3 months'], ['12m', '12 months']].map(([k, label]) => (
        <button key={k} className="btn sm" onClick={() => onChange(k)}
          style={value === k ? { background: 'var(--pine-soft)', borderColor: 'var(--pine)', color: 'var(--pine-ink)' } : undefined}>
          {label}
        </button>
      ))}
    </div>
  );
}


/** Tiny area sparkline for stat cards. No axes, no labels — shape only. */
export function Sparkline({ values, colour = 'var(--pine)', width = 88, height = 30 }: {
  values: number[]; colour?: string; width?: number; height?: number;
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * width,
    height - 2 - ((v - min) / span) * (height - 4),
  ] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;
  const last = pts[pts.length - 1]!;
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      <path d={area} fill={colour} opacity=".12" />
      <path d={line} fill="none" stroke={colour} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="2.2" fill={colour} />
    </svg>
  );
}

/**
 * Animated number. Respects reduced-motion; formats through the supplied
 * function so money stays money and counts stay integers.
 */
export function CountUp({ value, format, duration = 650 }: { value: number; format?: (v: number) => string; duration?: number }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !Number.isFinite(value)) { setShown(value); return; }
    const start = performance.now(); const a = from.current; const b = value;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(a + (b - a) * e);
      if (p < 1) raf = requestAnimationFrame(step); else from.current = b;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  const v = Math.round(shown);
  return <>{format ? format(v) : v.toLocaleString()}</>;
}
