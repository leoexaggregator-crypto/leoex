import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RangePicker } from './Chart';
import { colomboToday, describeDays, presetDays, shift, type Preset } from './ExportRange';

/**
 * A report's period: a rolling preset (7 days … 12 months, ending now) or
 * Colombo calendar days picked by hand, both ends inclusive. Kept in the URL
 * (`range`, or `from` + `to`) so a picked period survives a reload and can be
 * sent to someone as a link.
 */
export const MAX_PERIOD_DAYS = 731; // the API's cap, two years of daily bars

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** The same number of days immediately before `from`–`to`. */
export function priorDays(from: string, to: string): { from: string; to: string } {
  const n = daysBetween(from, to);
  return { from: shift(from, -n), to: shift(from, -1) };
}

export function usePeriod() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const custom = Boolean(from && to);
  const range = params.get('range') ?? '30d';
  const setRange = (r: string) => {
    const n = new URLSearchParams(params); n.set('range', r); n.delete('from'); n.delete('to'); setParams(n);
  };
  const setDays = (f: string, t: string) => {
    const n = new URLSearchParams(params); n.delete('range'); n.set('from', f); n.set('to', t); setParams(n);
  };
  const query = custom ? `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` : `range=${encodeURIComponent(range)}`;
  return { range, from, to, custom, query, setRange, setDays };
}

const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'month', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'custom', label: 'Pick dates' },
];

const ON = { background: 'var(--pine-soft)', borderColor: 'var(--pine)', color: 'var(--pine-ink)' };

/** The rolling presets plus a "Pick dates" button that opens the day picker. */
export function PeriodPicker({ period, countedBy }: { period: ReturnType<typeof usePeriod>; countedBy?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
        <RangePicker value={period.custom ? '' : period.range} onChange={period.setRange} />
        <button className="btn sm" onClick={() => setOpen(true)} style={period.custom ? ON : undefined}
          title="Show any days you choose">
          {period.custom ? describeDays({ from: period.from, to: period.to }) : 'Pick dates'}
        </button>
      </div>
      <PeriodDialog open={open} from={period.custom ? period.from : ''} to={period.custom ? period.to : ''} countedBy={countedBy}
        onCancel={() => setOpen(false)}
        onShow={(f, t) => { setOpen(false); period.setDays(f, t); }} />
    </>
  );
}

export function PeriodDialog({ open, from: initialFrom, to: initialTo, countedBy, onCancel, onShow }: {
  open: boolean; from: string; to: string;
  /** What puts a record on a day, e.g. "Parcels are counted on the day …". */
  countedBy?: string;
  onCancel: () => void;
  onShow: (from: string, to: string) => void;
}) {
  const today = colomboToday();
  const [preset, setPreset] = useState<Preset>('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  // Each time it opens, start from what the page is showing.
  useEffect(() => {
    if (!open) return;
    if (initialFrom && initialTo) { setPreset('custom'); setFrom(initialFrom); setTo(initialTo); }
    else { const d = presetDays('month', today); setPreset('month'); setFrom(d.from!); setTo(d.to!); }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;

  const days = preset === 'custom' ? { from, to } : presetDays(preset, today);
  const missing = !days.from || !days.to;
  const backwards = !missing && days.from! > days.to!;
  const tooLong = !missing && !backwards && daysBetween(days.from!, days.to!) > MAX_PERIOD_DAYS;
  const bad = missing || backwards || tooLong;

  return (
    <div className="modal-bg" onClick={onCancel} role="dialog" aria-modal="true" aria-label="Pick dates">
      <div className="modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <h3>Show which days?</h3>
        <div className="desc">{countedBy ?? 'Records are counted by their day in Sri Lanka time.'} Both days are included.</div>

        {/* A form, not loose divs: the admin modal pads a form and lets its
            .foot run edge to edge (ops.css); Enter also applies. */}
        <form onSubmit={(e) => { e.preventDefault(); if (!bad) onShow(days.from!, days.to!); }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '6px 0 14px' }}>
            {PRESETS.map((p) => (
              <button key={p.key} type="button" className={`btn sm${preset === p.key ? ' primary' : ''}`}
                aria-pressed={preset === p.key} onClick={() => {
                  if (p.key === 'custom' && preset !== 'custom') { setFrom(days.from ?? ''); setTo(days.to ?? ''); }
                  setPreset(p.key);
                }}>
                {p.label}
              </button>
            ))}
          </div>

          {preset === 'custom' ? (
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="f" style={{ flex: 1, minWidth: 150 }}>
                <span>From</span>
                <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} required />
              </label>
              <label className="f" style={{ flex: 1, minWidth: 150 }}>
                <span>To</span>
                <input type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} required />
              </label>
            </div>
          ) : null}

          <div className="hint" style={{ marginTop: 8 }}>
            {missing ? 'Pick a start date and an end date.'
              : backwards ? 'The "From" day is after the "To" day.'
              : tooLong ? `Pick at most ${MAX_PERIOD_DAYS} days (two years).`
              : <>Showing: <strong>{describeDays(days)}</strong> ({daysBetween(days.from!, days.to!)} days)</>}
          </div>

          <div className="foot">
            <button type="button" className="btn" onClick={onCancel}>Cancel</button>
            <button type="submit" className="btn primary" disabled={bad}>Show</button>
          </div>
        </form>
      </div>
    </div>
  );
}
