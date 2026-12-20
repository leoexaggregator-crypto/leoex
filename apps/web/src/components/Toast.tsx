import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

interface ToastItem { id: number; title: string; body?: string; kind: 'ok' | 'err' }
interface ToastApi { ok: (title: string, body?: string) => void; err: (title: string, body?: string) => void }

const Ctx = createContext<ToastApi | null>(null);
let seq = 0;

/**
 * Save feedback.
 *
 * A save that succeeds silently is indistinguishable from one that hung. Every
 * mutation in the admin reports here — success and failure — so the operator
 * always knows what just happened without reading the table for a difference.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((kind: 'ok' | 'err', title: string, body?: string) => {
    const id = ++seq;
    setItems((l) => [...l, { id, title, body, kind }]);
    setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), kind === 'err' ? 8000 : 4000);
  }, []);
  const api = useMemo<ToastApi>(() => ({
    ok: (t, b) => push('ok', t, b),
    err: (t, b) => push('err', t, b),
  }), [push]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`} role="status">
            <div><b>{t.title}</b>{t.body ? <span>{t.body}</span> : null}</div>
            <button onClick={() => setItems((l) => l.filter((x) => x.id !== t.id))} aria-label="Dismiss">×</button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
