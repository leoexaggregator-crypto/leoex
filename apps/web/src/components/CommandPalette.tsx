import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Icon } from './icons';
import { useDebounced } from './ui';
import type { NavItem } from './Shell';

interface Result { groups: { type: string; items: { label: string; sub: string; href: string }[] }[]; is_tracking_number: boolean }
interface Entry { kind: 'nav' | 'record'; label: string; sub: string; href: string; group: string }

/**
 * ⌘K command palette.
 *
 * One box that both navigates ("go to Settlements") and finds records
 * (tracking numbers, sellers, phone numbers). Navigation matches are instant
 * and local; record matches arrive from the search API as you type.
 */
export function CommandPalette({ open, onClose, nav, searchEndpoint }: {
  open: boolean; onClose: () => void; nav: NavItem[]; searchEndpoint?: string;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [remote, setRemote] = useState<Result | null>(null);
  const debounced = useDebounced(q, 200);
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open) { setQ(''); setSel(0); setRemote(null); setTimeout(() => input.current?.focus(), 10); } }, [open]);

  useEffect(() => {
    if (!open || !searchEndpoint || debounced.trim().length < 2) { setRemote(null); return; }
    api<Result>(`${searchEndpoint}?q=${encodeURIComponent(debounced.trim())}`).then(setRemote).catch(() => setRemote(null));
  }, [debounced, open, searchEndpoint]);

  const entries = useMemo<Entry[]>(() => {
    const term = q.trim().toLowerCase();
    const navHits = nav
      .filter((n) => !term || n.label.toLowerCase().includes(term) || (n.group ?? '').toLowerCase().includes(term))
      .slice(0, term ? 6 : 8)
      .map((n) => ({ kind: 'nav' as const, label: n.label, sub: n.group ?? '', href: n.to, group: 'Go to' }));
    const recordHits = (remote?.groups ?? []).flatMap((g) => g.items.map((it) => ({ kind: 'record' as const, label: it.label, sub: it.sub, href: it.href, group: g.type })));
    return [...recordHits, ...navHits];
  }, [q, nav, remote]);

  useEffect(() => { setSel(0); }, [entries.length, q]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, entries.length - 1)); }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
      if (e.key === 'Enter' && entries[sel]) { onClose(); navigate(entries[sel]!.href); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, entries, sel, onClose, navigate]);

  useEffect(() => {
    listRef.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;

  let lastGroup = '';
  return (
    <div className="palette" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="palette-box" onClick={(e) => e.stopPropagation()}>
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)}
          placeholder="Type a page name, tracking number, seller, phone…" aria-label="Search" spellCheck={false} />
        <div className="palette-list" ref={listRef}>
          {entries.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              {remote?.is_tracking_number ? 'That looks like a tracking number, but no parcel matches it.' : 'Nothing matches.'}
            </div>
          ) : entries.map((e, i) => {
            const header = e.group !== lastGroup ? <div className="palette-grp" key={`g-${e.group}`}>{e.group}</div> : null;
            lastGroup = e.group;
            return (
              <div key={`${e.href}-${i}`}>
                {header}
                <button className={`palette-item ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)}
                  onClick={() => { onClose(); navigate(e.href); }}>
                  {e.kind === 'nav' ? <Icon.chev /> : <Icon.search />}
                  <b className={e.kind === 'record' ? 'mono' : ''}>{e.label}</b>
                  <span>{e.sub}</span>
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span></div>
      </div>
    </div>
  );
}
