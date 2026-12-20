import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { Icon } from './icons';

export function Badge({ tone = '', children, plain }: { tone?: string; children: ReactNode; plain?: boolean }) {
  return <span className={`badge ${tone} ${plain ? 'plain' : ''}`}>{children}</span>;
}

export type Hue = 'pine' | 'blue' | 'violet' | 'amber' | 'rose' | 'teal' | 'rust' | 'ink';

/**
 * Stat card. The icon tile carries the hue, so a row of eight cards reads as
 * eight different things rather than eight identical boxes.
 */
export function Stat({ label, value, sub, tone, spark, delta, icon, hue = 'ink' }: {
  label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'alert' | 'warn';
  spark?: ReactNode; delta?: number | null; icon?: ReactNode; hue?: Hue;
}) {
  return (
    <div className={`stat ${tone ?? ''} h-${hue}`}>
      <div className="top">
        <div className="k">{label}</div>
        {icon ? <div className="tile">{icon}</div> : null}
      </div>
      <div className={`v ${typeof value === 'string' && value.length > 9 ? 'sm' : ''}`}>
        {value}
        {delta != null ? <span className={`delta ${delta >= 0 ? 'up' : 'down'}`}>{delta >= 0 ? '+' : ''}{delta}%</span> : null}
      </div>
      {sub ? <div className="s">{sub}</div> : null}
      {spark}
    </div>
  );
}

/** Deterministic hue from a name, for avatars in tables. */
const AV = ['#0F7A5C', '#1E5E9A', '#5B45B8', '#B53A6A', '#0E7C86', '#9A6A00'];
export function Avatar({ name }: { name: string }) {
  const n = (name || '?').trim();
  const i = [...n].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length;
  const initials = n.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
  return <span className="avatar" style={{ background: AV[i] }}>{initials}</span>;
}

export function Spinner() {
  return <span className="spin" role="status" aria-label="Loading" />;
}

/** Error state that shows the trace id — the thing support actually needs. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const api = error instanceof ApiError ? error : null;
  return (
    <div className="note bad">
      <strong>{api?.body.message ?? String(error)}</strong>
      {api?.body.trace_id ? (
        <div className="hint mono">{api.code} · trace {api.body.trace_id}</div>
      ) : null}
    </div>
  );
}

export function Empty({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="empty">
      <div className="ico"><Icon.box /></div>
      {title ? <strong>{title}</strong> : null}
      <span>{children}</span>
    </div>
  );
}

export function Pager({ page, perPage, total, onPage }: {
  page: number; perPage: number; total: number; onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (total === 0) return null;
  const from = (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  return (
    <div className="pager">
      <span className="mono">{from}–{to} of {total}</span>
      <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => { const id = setTimeout(() => setDebounced(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return debounced;
}

/**
 * Confirmation for destructive or financial actions. Requires typing the
 * entity identifier and/or a reason — both land in the audit log, and both make
 * an accidental click impossible.
 */
export function Confirm({ open, title, body, confirmWord, requireReason, onCancel, onConfirm, danger, confirmLabel }: {
  open: boolean; title: string; body: ReactNode; confirmWord?: string;
  requireReason?: boolean; danger?: boolean; confirmLabel?: string;
  onCancel: () => void; onConfirm: (reason: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => { if (open) { setTyped(''); setReason(''); } }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onCancel]);
  if (!open) return null;

  const wordOk = !confirmWord || typed.trim().toUpperCase() === confirmWord.toUpperCase();
  const reasonOk = !requireReason || reason.trim().length >= 3;

  return (
    <div className="modal-bg" onClick={onCancel} role="dialog" aria-modal="true">
      <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <div className="desc">{body}</div>
        {confirmWord ? (
          <label className="f">
            <span>Type <code className="mono">{confirmWord}</code> to confirm</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus className="mono" />
          </label>
        ) : null}
        {requireReason ? (
          <label className="f">
            <span>Reason — recorded in the audit log</span>
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus={!confirmWord} />
          </label>
        ) : null}
        <div className="foot">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={!wordOk || !reasonOk}
            onClick={() => onConfirm(reason.trim())}>
            {confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}
