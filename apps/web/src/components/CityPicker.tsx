import { useEffect, useMemo, useState } from 'react';
import { matchTown } from './town-match';

export interface CityOption { id: number; name: string; district: string | null }

const labelOf = (c: CityOption) => (c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name);

/**
 * Type-ahead city picker over the full Sri Lanka delivery-location list
 * (~2,200 towns). A plain <select> of that size is unusable on a phone, so
 * this is an input with a datalist: typing "Kadu" narrows to Kaduwela,
 * Kadugannawa… and picking a suggestion resolves to the city id. Ambiguous
 * names (the same town in two districts) are told apart by the district
 * suffix in the label.
 */
export function CityPicker({ cities, value, onChange, onText, required, placeholder, id }: {
  cities: CityOption[]; value: number | string | ''; onChange: (id: number | '') => void;
  /**
   * What was actually typed, whether or not it resolved. The booking form
   * needs it: a town that is not on the list yet is still the address the
   * customer gave, and it has to survive as text rather than become an empty
   * field.
   */
  onText?: (text: string) => void;
  required?: boolean; placeholder?: string; id?: string;
}) {
  const listId = useMemo(() => id ?? `cities-${Math.random().toString(36).slice(2, 8)}`, [id]);
  const selected = cities.find((c) => String(c.id) === String(value));
  const [text, setText] = useState(selected ? labelOf(selected) : '');
  // Keep the visible text in step when the value is set from outside (draft restore, reset).
  useEffect(() => { if (selected) setText(labelOf(selected)); else if (value === '' ) setText((t) => (cities.some((c) => labelOf(c) === t) ? '' : t)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  // While typing, only an exact name resolves, so the text never jumps to a
  // town the person was typing past. Leaving the field also accepts the
  // spellings people use for a listed town ("rathnapura" → Ratnapura).
  const resolve = (t: string, loose: boolean) => {
    onText?.(t.trim());
    const q = t.trim().toLowerCase();
    if (!q) { onChange(''); return; }
    const exact = cities.find((c) => labelOf(c).toLowerCase() === q) ?? cities.find((c) => c.name.toLowerCase() === q);
    const hit = exact ?? (loose ? matchTown(t, cities).town : null);
    onChange(hit ? hit.id : '');
  };
  return (
    <>
      <input list={listId} value={text} required={required} autoComplete="off" placeholder={placeholder ?? 'Start typing a town…'}
        onChange={(e) => { setText(e.target.value); resolve(e.target.value, false); }}
        onBlur={(e) => resolve(e.target.value, true)} />
      <datalist id={listId}>{cities.map((c) => <option key={c.id} value={labelOf(c)} />)}</datalist>
    </>
  );
}
