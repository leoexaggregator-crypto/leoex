import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { fromMinor, toMinor } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { human } from '../../components/human';

interface Card { id: string; name: string; courier: string; plan: string; version: number; status: string; rules: number }
interface Margin { id: string; mode: string; flat_minor: string; percent_bp: number; min_minor: string | null; max_minor: string | null; scope: string }
interface Matrix {
  card: { id: string; name: string; courier: string; courier_id: number; plan: string; status: string; currency: string; version: number };
  service: { id: number; code: string; name: string; scope: string } | null;
  countries: { id: number; iso2: string; name: string; margin: Margin | null }[];
  slabs: { id: number; label: string; from_grams: number; to_grams: number }[];
  cells: { rule_id: string; country_id: number; weight_slab_id: number; base_minor: string; per_unit_minor: string; unit_grams: number; fuel_bp: number; customer_minor: string | null; margin_minor: string | null; reason: string | null }[];
  margin_floor_minor: string | null;
}

const key = (c: number, s: number) => `${c}:${s}`;

function describeMargin(m: Margin | null): string {
  if (!m) return 'no margin rule — sold at cost';
  const parts: string[] = [];
  if (m.mode === 'FLAT' || m.mode === 'HYBRID') parts.push(`${money(m.flat_minor)} flat`);
  if (m.mode === 'PERCENT' || m.mode === 'HYBRID') parts.push(`${(m.percent_bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`);
  let t = parts.join(m.mode === 'HYBRID' ? ' or ' : ' ') + (m.mode === 'HYBRID' ? ', whichever is more' : '');
  if (m.min_minor) t += ` · min ${money(m.min_minor)}`;
  if (m.max_minor) t += ` · max ${money(m.max_minor)}`;
  return `${t} (${m.scope} rule)`;
}

/**
 * International rate card: the carrier's cost to us per destination country
 * and weight, with what the customer pays and what we keep shown beside every
 * cost — computed by the real pricing engine with the margin rules in force.
 */
export function InternationalRates() {
  const [params, setParams] = useSearchParams();
  const cardId = params.get('card') ?? '';
  const cards = useResource<Card[]>('/v1/admin/pricing/rate-cards');

  useEffect(() => {
    if (!cardId && cards.data?.length) {
      const live = cards.data.find((c) => c.status === 'PUBLISHED') ?? cards.data[0]!;
      setParams({ card: live.id }, { replace: true });
    }
  }, [cardId, cards.data, setParams]);

  const picker = (
    <select value={cardId} onChange={(e) => setParams({ card: e.target.value })} aria-label="Rate card" style={{ maxWidth: 420 }}>
      {!cards.data ? <option>Loading…</option> : cards.data.length === 0 ? <option value="">No rate cards — create one first</option> : cards.data.map((c) => (
        <option key={c.id} value={c.id}>{c.courier} · {c.name} (v{c.version}, {human(c.status)}, {c.plan})</option>
      ))}
    </select>
  );

  if (!cardId) {
    return (
      <Page title="International rates" description="Carrier cost per destination country and weight, with our markup beside it.">
        <div className="filters">{picker}<Link className="btn sm" to="/admin/rate-cards">Rate cards</Link></div>
        {cards.error ? <ErrorNote error={cards.error} /> : cards.data?.length === 0 ? <div className="note warn"><strong>No rate cards yet.</strong>Add the international carrier on Carriers, create a rate card for it, then fill it in here.</div> : <Spinner />}
      </Page>
    );
  }
  return <CountryEditor cardId={cardId} picker={picker} onSaved={() => cards.reload()} />;
}

function CountryEditor({ cardId, picker, onSaved }: { cardId: string; picker: React.ReactNode; onSaved: () => void }) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Matrix>(`/v1/admin/pricing/rate-cards/${cardId}/country-matrix`);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [perUnit, setPerUnit] = useState('');
  const [unitGrams, setUnitGrams] = useState('500');
  const [query, setQuery] = useState('');
  const [onlyPriced, setOnlyPriced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; removed: number; affects: string } | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);

  const original = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of data?.cells ?? []) m[key(c.country_id, c.weight_slab_id)] = fromMinor(c.base_minor);
    return m;
  }, [data]);
  const cellByKey = useMemo(() => new Map((data?.cells ?? []).map((c) => [key(c.country_id, c.weight_slab_id), c])), [data]);

  useEffect(() => { setDraft({}); setResult(null); setSaveError(null); }, [data]);

  const editable = can('pricing_rule.write') && data?.card.status !== 'ARCHIVED';
  const value = (c: number, s: number) => draft[key(c, s)] ?? original[key(c, s)] ?? '';
  const dirty = Object.entries(draft).filter(([k, v]) => (original[k] ?? '') !== v);

  const save = async () => {
    if (!data) return;
    setSaving(true); setSaveError(null); setResult(null);
    try {
      const cells = dirty.map(([k, v]) => {
        const [c, s] = k.split(':').map(Number);
        const cleaned = v.trim();
        return cleaned
          ? { countryId: c, weightSlabId: s, baseMinor: toMinor(cleaned), ...(perUnit.trim() ? { perUnitMinor: toMinor(perUnit) } : {}), ...(unitGrams.trim() ? { unitGrams: Number(unitGrams) } : {}) }
          : { countryId: c, weightSlabId: s, remove: true };
      });
      const r = await api<typeof result>(`/v1/admin/pricing/rate-cards/${data.card.id}/country-matrix`, { method: 'PUT', body: { cells } });
      setResult(r); reload(); onSaved();
    } catch (e) { setSaveError(e); } finally { setSaving(false); }
  };

  const q = query.trim().toLowerCase();
  const countries = (data?.countries ?? []).filter((c) => (!q || c.name.toLowerCase().includes(q) || c.iso2.toLowerCase() === q)
    && (!onlyPriced || (data?.slabs ?? []).some((s) => value(c.id, s.id))));

  return (
    <Page title="International rates"
      description={<>What the carrier charges <strong>us</strong> per destination country and weight slab. Beside each cost: what the customer pays and what we keep, from the platform margin rules on <Link to="/admin/platform-margins">Platform margins</Link> (a rule can be pinned to a carrier and a country). Blank = not offered to that country.</>}
      actions={editable ? (
        <div className="row">
          {dirty.length > 0 ? <span className="hint">{dirty.length} changed</span> : null}
          <button className="btn" disabled={dirty.length === 0 || saving} onClick={() => setDraft({})}>Discard</button>
          <button className="btn primary" disabled={dirty.length === 0 || saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      ) : null}>
      <div className="filters">
        {picker}
        {data ? <Badge tone={data.card.status === 'PUBLISHED' ? 'go' : data.card.status === 'DRAFT' ? 'warn' : ''}>{human(data.card.status)}</Badge> : null}
        {data && data.service && data.service.scope !== 'INTERNATIONAL' ? <Badge tone="warn">this carrier has no international service — add one on its Services tab</Badge> : null}
        <input placeholder="Find a country" value={query} onChange={(e) => setQuery(e.target.value)} style={{ maxWidth: 200 }} aria-label="Find a country" />
        <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" checked={onlyPriced} onChange={(e) => setOnlyPriced(e.target.checked)} /> Priced only</label>
        <Link className="btn sm" to="/admin/countries">Countries</Link>
      </div>

      {saveError ? <div style={{ marginBottom: 12 }}><ErrorNote error={saveError} /></div> : null}
      {result ? <div className="note" style={{ marginBottom: 12 }}><strong>Saved.</strong>{result.created} added, {result.updated} changed, {result.removed} cleared — {result.affects}.</div> : null}
      {error ? <ErrorNote error={error} /> : null}
      {!data && !error ? <Spinner /> : null}

      {data ? (
        <>
          {data.countries.length === 0 ? (
            <div className="note warn"><strong>No destination countries are active.</strong>Run the country seed or add them on <Link to="/admin/countries">Countries</Link>.</div>
          ) : (
            <div className="tablewrap keep-table">
              <table>
                <thead>
                  <tr>
                    <th>Country</th>
                    {data.slabs.map((s) => <th key={s.id} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{s.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {countries.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.name}</strong> <span className="mono hint">{c.iso2}</span>
                        <div className="hint" title={describeMargin(c.margin)}>{c.margin ? `markup ${describeMargin(c.margin)}` : 'no markup rule — sold at cost'}</div>
                      </td>
                      {data.slabs.map((s) => {
                        const k = key(c.id, s.id);
                        const cell = cellByKey.get(k);
                        const changed = k in draft && (original[k] ?? '') !== draft[k];
                        return (
                          <td key={s.id} className="num" style={{ padding: 6, verticalAlign: 'top' }}>
                            {editable ? (
                              <input inputMode="decimal" value={value(c.id, s.id)} placeholder="—"
                                onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                                style={{ width: 104, textAlign: 'right', fontVariantNumeric: 'tabular-nums', borderColor: changed ? 'var(--pine)' : undefined, background: changed ? 'var(--pine-soft)' : undefined }}
                                aria-label={`${c.name} ${s.label} cost`} />
                            ) : (value(c.id, s.id) ? money(toMinor(value(c.id, s.id))) : <span className="hint">—</span>)}
                            {cell && !changed ? (
                              cell.customer_minor ? (
                                <div className="hint" style={{ textAlign: 'right', marginTop: 2, whiteSpace: 'nowrap' }}>
                                  sells <strong style={{ color: 'var(--ink)' }}>{money(cell.customer_minor)}</strong>
                                  <div style={{ color: 'var(--pine-ink)' }}>+{money(cell.margin_minor)} profit</div>
                                </div>
                              ) : <div className="hint" style={{ textAlign: 'right', color: 'var(--rust)' }}>{cell.reason === 'MARGIN_FLOOR_BREACH' ? 'below margin floor' : 'no price'}</div>
                            ) : changed ? <div className="hint" style={{ textAlign: 'right' }}>save to see price</div> : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {editable ? (
            <div className="row" style={{ marginTop: 12, gap: 14 }}>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Per extra unit above the slab (Rs.)
                <input inputMode="decimal" value={perUnit} onChange={(e) => setPerUnit(e.target.value)} placeholder="keep existing" style={{ width: 120 }} /></label>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Unit size (grams)
                <input inputMode="numeric" value={unitGrams} onChange={(e) => setUnitGrams(e.target.value)} style={{ width: 90 }} /></label>
              <span className="hint">International carriers usually bill per 500 g above the slab. Applied to the cells you change in this save.</span>
            </div>
          ) : null}
          {data.margin_floor_minor ? <p className="hint" style={{ marginTop: 8 }}>Quotes whose markup would fall below the floor of {money(data.margin_floor_minor)} are refused, not sold at a loss.</p> : null}
          {data.card.status === 'DRAFT' ? <p className="hint" style={{ marginTop: 6 }}>This card is a draft — nothing is quoted until it is published from <Link to="/admin/rate-cards">Rate cards</Link>.</p> : null}
        </>
      ) : null}
    </Page>
  );
}
