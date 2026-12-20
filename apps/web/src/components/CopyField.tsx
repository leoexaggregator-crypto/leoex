import { useEffect, useState, type ReactNode } from 'react';

/**
 * A value you copy rather than read.
 *
 * Parcels for a carrier with no API are typed into that carrier's own booking
 * form by hand. Retyping a name, a phone number and a street address forty
 * times a day is where wrong deliveries come from — so every field here is one
 * click, and the click confirms itself, because an operator who is not sure
 * the copy worked will select the text by hand anyway and be back where they
 * started.
 *
 * The tone is not decoration. The same field is the same colour on every row,
 * so an eye moving down a long list finds the phone number without reading.
 */
export type CopyTone = 'name' | 'phone' | 'address' | 'money' | 'ref' | 'plain';

const TONE_STYLE: Record<CopyTone, { bg: string; ink: string; edge: string }> = {
  name:    { bg: 'var(--violet-soft, #f1eefc)', ink: 'var(--violet-ink, #4c3a9e)', edge: 'rgba(94,72,204,.22)' },
  phone:   { bg: 'var(--blue-soft, #eef3ff)',   ink: 'var(--blue-ink, #23458f)',   edge: 'rgba(45,90,215,.22)' },
  address: { bg: 'var(--green-soft, #e9f8f0)',  ink: 'var(--green-ink, #1c6b45)',  edge: 'rgba(30,140,90,.22)' },
  money:   { bg: 'var(--amber-soft, #fff6e2)',  ink: 'var(--amber-ink, #8a5b09)',  edge: 'rgba(200,140,20,.24)' },
  ref:     { bg: 'var(--bg2, #f4f6fa)',         ink: 'var(--ink, #17202e)',        edge: 'var(--line, #e3e7ee)' },
  plain:   { bg: 'transparent',                 ink: 'var(--ink, #17202e)',        edge: 'var(--line, #e3e7ee)' },
};

/** Copies text, falling back to a hidden textarea where the clipboard API is unavailable (http, older WebViews). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch { return false; }
}

export function CopyField({ label, value, tone = 'plain', mono, grow }: {
  label: string;
  value: string | null | undefined;
  tone?: CopyTone;
  mono?: boolean;
  /** Let this field take the spare width — for an address line, which is long. */
  grow?: boolean;
}) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 1400);
    return () => clearTimeout(t);
  }, [state]);

  const text = (value ?? '').trim();
  const s = TONE_STYLE[tone];

  return (
    <div style={{ flex: grow ? '1 1 260px' : '0 1 auto', minWidth: 0 }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--muted, #66718a)', marginBottom: 3 }}>
        {label}
      </div>
      <button type="button"
        // Disabled rather than hidden: a missing phone number is information,
        // and a row whose fields move around between parcels is unreadable.
        disabled={!text}
        title={text ? `Copy: ${text}` : 'Nothing to copy'}
        onClick={async () => setState(await copyText(text) ? 'ok' : 'fail')}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%',
          padding: '7px 10px', borderRadius: 10, cursor: text ? 'pointer' : 'default',
          border: `1px solid ${state === 'ok' ? 'var(--green, #1e8c5a)' : s.edge}`,
          background: state === 'ok' ? 'var(--green-soft, #e9f8f0)' : s.bg,
          color: text ? s.ink : 'var(--faint, #97a1b5)',
          fontFamily: mono ? 'var(--mono, ui-monospace)' : 'inherit',
          fontSize: 13, fontWeight: 500, textAlign: 'left',
        }}>
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {text || '—'}
        </span>
        <span aria-hidden style={{ fontSize: 11, fontWeight: 700, opacity: text ? 0.75 : 0.35, flexShrink: 0 }}>
          {state === 'ok' ? '✓' : state === 'fail' ? '✕' : '⧉'}
        </span>
      </button>
    </div>
  );
}

/** Copies a whole block, for pasting into a free-text address field. */
export function CopyAll({ lines, label = 'Copy everything' }: { lines: (string | null | undefined)[]; label?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 1400);
    return () => clearTimeout(t);
  }, [state]);
  const text = lines.map((l) => (l ?? '').trim()).filter(Boolean).join('\n');
  return (
    <button type="button" className={`btn sm ${state === 'ok' ? 'primary' : ''}`} disabled={!text}
      onClick={async () => setState(await copyText(text) ? 'ok' : 'fail')}>
      {state === 'ok' ? 'Copied' : state === 'fail' ? 'Could not copy' : label}
    </button>
  );
}

/** A labelled group of copy fields. */
export function CopyRow({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>{children}</div>;
}
