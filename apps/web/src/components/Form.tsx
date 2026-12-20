import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { ErrorNote, Spinner } from './ui';
import { useToast } from './Toast';

export type FieldType = 'text' | 'number' | 'money' | 'select' | 'checkbox' | 'textarea' | 'date' | 'password';

export interface FieldDef {
  name: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  /** Half-width so two fields sit on one row. */
  half?: boolean;
  /** Hides the field unless the predicate passes — used for mode-dependent inputs. */
  showIf?: (values: Record<string, string>) => boolean;
  min?: number;
  max?: number;
}

export interface FormModalProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  fields: FieldDef[];
  initial?: Record<string, unknown>;
  submitLabel?: string;
  /** Endpoint and method. The payload is built from the fields. */
  endpoint: string;
  method?: 'POST' | 'PATCH';
  /** Last chance to shape the payload — money fields are already in minor units. */
  transform?: (values: Record<string, string>) => Record<string, unknown>;
  onClose: () => void;
  onSaved: (result: unknown) => void;
  danger?: boolean;
}

/** Rupees typed by a human → integer minor units. Never via parseFloat. */
export function toMinor(input: string): string {
  const cleaned = (input ?? '').trim().replace(/[^\d.-]/g, '');
  if (!cleaned || cleaned === '-') return '0';
  const negative = cleaned.startsWith('-');
  const [whole = '0', fraction = ''] = cleaned.replace('-', '').split('.');
  const minor = `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
  return negative ? `-${minor}` : minor;
}

/** Integer minor units → the decimal string a human edits. */
export function fromMinor(minor: string | number | null | undefined): string {
  if (minor === null || minor === undefined || minor === '') return '';
  const raw = String(minor);
  const negative = raw.startsWith('-');
  const digits = (negative ? raw.slice(1) : raw).padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * The single create/edit dialog every admin page uses.
 *
 * Centralising it means validation messages, the busy state, the server error
 * envelope and money conversion behave the same everywhere — and a field-level
 * error from the API lands on the right input rather than in a banner nobody
 * connects to the box they got wrong.
 */
export function FormModal({
  open, title, description, fields, initial, submitLabel, endpoint, method = 'POST',
  transform, onClose, onSaved, danger,
}: FormModalProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const seeded: Record<string, string> = {};
    for (const f of fields) {
      const raw = initial?.[f.name];
      if (raw === null || raw === undefined) { seeded[f.name] = f.type === 'checkbox' ? 'false' : ''; continue; }
      seeded[f.name] = f.type === 'money' ? fromMinor(String(raw)) : String(raw);
    }
    setValues(seeded);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const visible = fields.filter((f) => !f.showIf || f.showIf(values));
  const missing = visible.filter((f) => f.required && !values[f.name]?.trim()).map((f) => f.label);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const payload: Record<string, unknown> = {};
      for (const f of visible) {
        const v = values[f.name] ?? '';
        if (v === '' && !f.required) continue;
        if (f.type === 'money') payload[f.name] = toMinor(v);
        else if (f.type === 'number') payload[f.name] = Number(v);
        else if (f.type === 'checkbox') payload[f.name] = v === 'true';
        else payload[f.name] = v;
      }
      const body = transform ? transform(values) : payload;
      const result = await api(endpoint, { method, body });
      toast.ok(method === 'PATCH' ? 'Saved' : 'Created', title);
      onSaved(result);
      onClose();
    } catch (e) {
      setError(e);
      toast.err('Not saved', e instanceof ApiError ? e.body.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  // Field-level errors from class-validator, matched back to their input.
  const fieldErrors = new Map<string, string>();
  if (error instanceof ApiError) {
    const details = (error.body.details as { errors?: string[] } | undefined)?.errors;
    for (const msg of details ?? []) {
      const field = fields.find((f) => msg.toLowerCase().startsWith(f.name.toLowerCase()));
      if (field) fieldErrors.set(field.name, msg);
    }
  }

  return (
    <div className="modal-bg" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {description ? <p className="desc">{description}</p> : <div style={{ height: 10 }} />}

        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="row" style={{ gap: 0, flexWrap: 'wrap' }}>
            {visible.map((f) => (
              <label className="f" key={f.name}
                style={{ flex: f.half ? '1 1 45%' : '1 1 100%', minWidth: f.half ? 150 : '100%', paddingRight: f.half ? 8 : 0 }}>
                <span>{f.label}{f.required ? ' *' : ''}</span>
                {f.type === 'select' ? (
                  <select value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}>
                    <option value="">{f.placeholder ?? 'Choose…'}</option>
                    {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : f.type === 'checkbox' ? (
                  <input type="checkbox" style={{ width: 'auto' }}
                    checked={values[f.name] === 'true'}
                    onChange={(e) => setValues({ ...values, [f.name]: String(e.target.checked) })} />
                ) : f.type === 'textarea' ? (
                  <textarea rows={3} value={values[f.name] ?? ''}
                    placeholder={f.placeholder}
                    onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                ) : (
                  <input
                    type={f.type === 'password' ? 'password' : f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                    inputMode={f.type === 'money' ? 'decimal' : undefined}
                    className={f.type === 'money' || f.type === 'number' ? 'mono' : undefined}
                    value={values[f.name] ?? ''}
                    placeholder={f.placeholder}
                    min={f.min} max={f.max}
                    onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                )}
                {fieldErrors.get(f.name) ? <div className="err">{fieldErrors.get(f.name)}</div> : null}
                {f.hint ? <div className="hint">{f.hint}</div> : null}
              </label>
            ))}
          </div>

          {error ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}
          {missing.length > 0 ? (
            <p className="hint" style={{ marginBottom: 10 }}>Still needed: {missing.join(', ')}</p>
          ) : null}

          <div className="foot">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy || missing.length > 0}>
              {busy ? <Spinner /> : submitLabel ?? 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Row action button group used in every table's last column. */
export function RowActions({ children }: { children: ReactNode }) {
  return <div className="row-actions">{children}</div>;
}

/** Fetches select options once — sellers, plans, carriers, cities and so on. */
export function useOptions<T>(
  endpoint: string,
  map: (row: T) => { value: string; label: string },
  enabled = true,
): { value: string; label: string }[] {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    if (!enabled) return;
    api<T[] | { data: T[] }>(endpoint)
      .then((res) => {
        const rows = Array.isArray(res) ? res : res.data ?? [];
        setOptions(rows.map(map));
      })
      .catch(() => setOptions([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, enabled]);
  return options;
}
