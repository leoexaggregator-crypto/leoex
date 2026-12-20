import { useEffect, useState } from 'react';
import { ErrorNote, Spinner } from './ui';

/**
 * "Which days?" before an Export CSV.
 *
 * The owner wanted to pick the days a file covers instead of always getting
 * everything. Days are Colombo calendar days (the API turns them into Colombo
 * midnights, see `dayRange`), both ends inclusive. The page's own filters and
 * search still apply on top.
 */
export interface ExportDays { from?: string; to?: string }

export type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'lastMonth' | 'all' | 'custom';

const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'month', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'all', label: 'All dates' },
  { key: 'custom', label: 'Pick dates' },
];

/** Today in Colombo (UTC+05:30, no DST) as YYYY-MM-DD, whatever the browser's zone. */
export function colomboToday(now = Date.now()): string {
  return new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

export const shift = (day: string, by: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

export function presetDays(p: Preset, today = colomboToday()): ExportDays {
  const [y, m] = today.split('-').map(Number);
  switch (p) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = shift(today, -1); return { from: d, to: d }; }
    case '7d': return { from: shift(today, -6), to: today };
    case '30d': return { from: shift(today, -29), to: today };
    case 'month': return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'lastMonth': {
      const first = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
      const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      return { from: first, to: last };
    }
    default: return {};
  }
}

const pretty = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "1 Nov 2026 – 25 Nov 2026", "25 Nov 2026", or "All dates". */
export function describeDays(d: ExportDays): string {
  if (d.from && d.to) return d.from === d.to ? pretty(d.from) : `${pretty(d.from)} – ${pretty(d.to)}`;
  if (d.from) return `From ${pretty(d.from)}`;
  if (d.to) return `Up to ${pretty(d.to)}`;
  return 'All dates';
}

/** Put the days in the file name, so two exports never look like the same file. */
export function daysFileName(base: string, d: ExportDays): string {
  if (d.from && d.to) return d.from === d.to ? `${base}_${d.from}` : `${base}_${d.from}_to_${d.to}`;
  if (d.from) return `${base}_from_${d.from}`;
  if (d.to) return `${base}_to_${d.to}`;
  return `${base}_all-dates`;
}

/** Sets `from`/`to` on an export query (removes them for "All dates"). */
export function applyDays(query: URLSearchParams, d: ExportDays): void {
  query.delete('from'); query.delete('to');
  if (d.from) query.set('from', d.from);
  if (d.to) query.set('to', d.to);
}

export function ExportRangeDialog({ open, dateLabel, busy, error, onCancel, onExport }: {
  open: boolean;
  /** Which date each row is counted by — "booking date", "pickup date", … */
  dateLabel: string;
  busy: boolean;
  /** Shown inside the box (nothing in those days, a failed fetch, …). */
  error?: unknown;
  onCancel: () => void;
  onExport: (days: ExportDays) => void;
}) {
  const [preset, setPreset] = useState<Preset>('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const today = colomboToday();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);
  if (!open) return null;

  const days: ExportDays = preset === 'custom'
    ? { ...(from ? { from } : {}), ...(to ? { to } : {}) }
    : presetDays(preset, today);
  const backwards = Boolean(days.from && days.to && days.from > days.to);
  const customEmpty = preset === 'custom' && !from && !to;

  return (
    <div className="modal-bg" onClick={() => { if (!busy) onCancel(); }} role="dialog" aria-modal="true" aria-label="Export CSV">
      <div className="modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <h3>Export CSV — which days?</h3>
        <div className="desc">
          Rows are counted by <strong>{dateLabel}</strong>, Sri Lanka time. Your filters and search on this page still apply.
          Test accounts are never included.
        </div>

        {/* A form, not loose divs: the admin modal pads a form and lets its
            .foot run edge to edge (ops.css); Enter also exports. */}
        <form onSubmit={(e) => { e.preventDefault(); if (!busy && !backwards && !customEmpty) onExport(days); }}>
        {/* Not .row: the admin form rule forces a zero row gap on it. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '6px 0 14px' }}>
          {PRESETS.map((p) => (
            <button key={p.key} type="button" className={`btn sm${preset === p.key ? ' primary' : ''}`}
              aria-pressed={preset === p.key} onClick={() => {
                setPreset(p.key);
                if (p.key === 'custom' && !from && !to) { const d = presetDays('month', today); setFrom(d.from!); setTo(d.to!); }
              }}>
              {p.label}
            </button>
          ))}
        </div>

        {preset === 'custom' ? (
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <label className="f" style={{ flex: 1, minWidth: 150 }}>
              <span>From</span>
              <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 150 }}>
              <span>To</span>
              <input type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        ) : null}

        <div className="hint" style={{ marginTop: 8 }}>
          {backwards ? 'The "From" day is after the "To" day.' : <>Exporting: <strong>{describeDays(days)}</strong></>}
        </div>
        {error ? <ErrorNote error={error} /> : null}

        <div className="foot">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || backwards || customEmpty}>
            {busy ? <Spinner /> : 'Export CSV'}
          </button>
        </div>
        </form>
      </div>
    </div>
  );
}
