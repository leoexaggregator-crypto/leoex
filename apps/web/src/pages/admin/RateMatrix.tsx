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
interface Matrix {
  card: { id: string; name: string; courier: string; plan: string; status: string; currency: string; version: number };
  zones: { id: number; code: string; name: string; cities: number }[];
  slabs: { id: number; label: string; from_grams: number; to_grams: number }[];
  cells: { rule_id: string; zone_id: number; weight_slab_id: number; base_minor: string; per_unit_minor: string; unit_grams: number; fuel_bp: number; included_grams: number | null; sell_base_minor: string | null; sell_per_unit_minor: string | null }[];
  other_rules: number;
}

const key = (z: number, s: number) => `${z}:${s}`;

/**
 * The rate card as a zone × weight grid — the way a courier company actually
 * thinks about its tariff. Each cell is one pricing rule; blank means no rule
 * (the carrier is unquotable there), not free.
 */
export function RateMatrix() {
  const [params, setParams] = useSearchParams();
  const cardId = params.get('card') ?? '';
  const cards = useResource<Card[]>('/v1/admin/pricing/rate-cards');

  // Pick the live card by default so the page opens on what customers pay.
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
      <Page title="Rate matrix" description="Carrier cost and our selling price per zone and weight slab.">
        <div className="filters">{picker}<Link className="btn sm" to="/admin/rate-cards">Rate cards</Link></div>
        {cards.error ? <ErrorNote error={cards.error} /> : cards.data?.length === 0 ? <div className="note warn"><strong>No rate cards yet.</strong>Create one on Rate cards, then fill it in here.</div> : <Spinner />}
      </Page>
    );
  }
  return <MatrixEditor cardId={cardId} picker={picker} onSaved={() => cards.reload()} />;
}

function MatrixEditor({ cardId, picker, onSaved }: { cardId: string; picker: React.ReactNode; onSaved: () => void }) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Matrix>(`/v1/admin/pricing/rate-cards/${cardId}/matrix`);
  // Two drafts, one per side of the cell: what the carrier charges us and what we sell it for.
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [sellDraft, setSellDraft] = useState<Record<string, string>>({});
  const [perUnit, setPerUnit] = useState<string>('');
  const [sellPerUnit, setSellPerUnit] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; removed: number; affects: string } | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);

  const original = useMemo(() => {
    const cost: Record<string, string> = {}; const sell: Record<string, string> = {}; const unit: Record<string, { cost: string; sell: string }> = {};
    for (const c of data?.cells ?? []) {
      const k = key(c.zone_id, c.weight_slab_id);
      cost[k] = fromMinor(c.base_minor); sell[k] = c.sell_base_minor != null ? fromMinor(c.sell_base_minor) : '';
      unit[k] = { cost: fromMinor(c.per_unit_minor), sell: c.sell_per_unit_minor != null ? fromMinor(c.sell_per_unit_minor) : '' };
    }
    return { cost, sell, unit };
  }, [data]);

  useEffect(() => { setDraft({}); setSellDraft({}); setResult(null); setSaveError(null); }, [data]);

  const editable = can('pricing_rule.write') && data?.card.status !== 'ARCHIVED';
  const costOf = (z: number, s: number) => draft[key(z, s)] ?? original.cost[key(z, s)] ?? '';
  const sellOf = (z: number, s: number) => sellDraft[key(z, s)] ?? original.sell[key(z, s)] ?? '';
  const dirtyCost = Object.entries(draft).filter(([k, v]) => (original.cost[k] ?? '') !== v);
  const dirtySell = Object.entries(sellDraft).filter(([k, v]) => (original.sell[k] ?? '') !== v);
  const dirtyKeys = [...new Set([...dirtyCost.map(([k]) => k), ...dirtySell.map(([k]) => k)])];
  const marginOf = (z: number, s: number) => {
    const c = costOf(z, s).trim(); const p = sellOf(z, s).trim();
    if (!c || !p) return null;
    return Number(toMinor(p)) - Number(toMinor(c));
  };
  const perUnitSummary = useMemo(() => {
    const seen = new Set((data?.cells ?? []).map((c) => `${fromMinor(c.per_unit_minor)}|${c.sell_per_unit_minor != null ? fromMinor(c.sell_per_unit_minor) : ''}`));
    return seen.size === 1 ? [...seen][0]!.split('|') : null;
  }, [data]);

  const save = async () => {
    if (!data) return;
    setSaving(true); setSaveError(null); setResult(null);
    try {
      const cells = dirtyKeys.map((k) => {
        const [z, s] = k.split(':').map(Number) as [number, number];
        const cost = costOf(z, s).trim(); const sell = sellOf(z, s).trim();
        if (!cost) return { zoneId: z, weightSlabId: s, remove: true };
        return {
          zoneId: z, weightSlabId: s, baseMinor: toMinor(cost),
          ...(perUnit.trim() ? { perUnitMinor: toMinor(perUnit) } : {}),
          sellBaseMinor: sell ? toMinor(sell) : '',
          ...(sell && sellPerUnit.trim() ? { sellPerUnitMinor: toMinor(sellPerUnit) } : {}),
        };
      });
      const r = await api<typeof result>(`/v1/admin/pricing/rate-cards/${data.card.id}/matrix`, { method: 'PUT', body: { cells } });
      setResult(r); reload(); onSaved();
    } catch (e) { setSaveError(e); } finally { setSaving(false); }
  };

  const fillColumn = (slabId: number) => {
    if (!data) return;
    const first = data.zones[0]!.id;
    const c = costOf(first, slabId); const p = sellOf(first, slabId);
    setDraft((d) => { const n = { ...d }; for (const z of data.zones) n[key(z.id, slabId)] = c; return n; });
    setSellDraft((d) => { const n = { ...d }; for (const z of data.zones) n[key(z.id, slabId)] = p; return n; });
  };

  const cellInput = (k: string, val: string, changed: boolean, set: (v: string) => void, label: string, placeholder: string) => (
    <input inputMode="decimal" value={val} placeholder={placeholder}
      onChange={(e) => set(e.target.value)}
      style={{ width: 92, textAlign: 'right', fontVariantNumeric: 'tabular-nums', borderColor: changed ? 'var(--pine)' : undefined, background: changed ? 'var(--pine-soft)' : undefined }}
      aria-label={`${label} ${k}`} />
  );

  return (
    <Page title="Rate matrix"
      description={<>Each cell is one tariff line: what the carrier charges us (<strong>cost</strong>) and what we charge (<strong>sell</strong>) — the difference is our margin on that route. Leave <em>sell</em> empty to price the cell as cost plus the plan's margin rule instead. A blank cost makes the route unquotable for the carrier — it is not free. A slab wider than 1 kg (10 – 30 kg) charges its base at the slab's lower edge plus the per-kg rate inside it. Seller-specific and service-specific rules live on <Link to="/admin/rates">Courier rates</Link>.</>}
      actions={editable ? (
        <div className="row">
          {dirtyKeys.length > 0 ? <span className="hint">{dirtyKeys.length} changed</span> : null}
          <button className="btn" disabled={dirtyKeys.length === 0 || saving} onClick={() => { setDraft({}); setSellDraft({}); }}>Discard</button>
          <button className="btn primary" disabled={dirtyKeys.length === 0 || saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      ) : null}>
      <div className="filters">
        {picker}
        {data ? <Badge tone={data.card.status === 'PUBLISHED' ? 'go' : data.card.status === 'DRAFT' ? 'warn' : ''}>{human(data.card.status)}</Badge> : null}
        {perUnitSummary ? <span className="hint">Per extra kg: cost {money(toMinor(perUnitSummary[0] || '0'))}{perUnitSummary[1] ? <> · sell {money(toMinor(perUnitSummary[1]))}</> : null}</span> : null}
        {data && data.other_rules > 0 ? <span className="hint">{data.other_rules} rule{data.other_rules === 1 ? '' : 's'} on this card are outside the grid (seller, service or wildcard scoped)</span> : null}
        <Link className="btn sm" to="/admin/rate-cards">Rate cards</Link>
      </div>

      {saveError ? <div style={{ marginBottom: 12 }}><ErrorNote error={saveError} /></div> : null}
      {result ? <div className="note" style={{ marginBottom: 12 }}><strong>Saved.</strong>{result.created} added, {result.updated} changed, {result.removed} cleared — {result.affects}.</div> : null}
      {error ? <ErrorNote error={error} /> : null}
      {!data && !error ? <Spinner /> : null}

      {data ? (
        <>
          <div className="tablewrap keep-table">
            <table>
              <thead>
                <tr>
                  <th>Zone</th>
                  <th style={{ whiteSpace: 'nowrap' }}></th>
                  {data.slabs.map((s) => (
                    <th key={s.id} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {s.label}
                      {editable ? <button type="button" className="btn ghost sm" title="Copy the first row's cost and sell down this column" style={{ marginLeft: 4, padding: '1px 6px' }} onClick={() => fillColumn(s.id)}>↓</button> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.zones.length === 0 ? <tr><td colSpan={data.slabs.length + 2} className="empty">No platform zones. Create them on <Link to="/admin/zones">Zones</Link> first.</td></tr> : data.zones.flatMap((z) => [
                  <tr key={`${z.id}-cost`}>
                    <td rowSpan={3} style={{ verticalAlign: 'top' }}><strong className="mono">{z.code}</strong><div className="hint">{z.name} · {z.cities} cities</div></td>
                    <td className="hint" style={{ whiteSpace: 'nowrap' }}>Cost</td>
                    {data.slabs.map((s) => {
                      const k = key(z.id, s.id); const changed = k in draft && (original.cost[k] ?? '') !== draft[k];
                      return <td key={s.id} className="num" style={{ padding: '6px 6px 2px' }}>{editable ? cellInput(k, costOf(z.id, s.id), changed, (v) => setDraft((d) => ({ ...d, [k]: v })), 'cost', '—') : (costOf(z.id, s.id) ? money(toMinor(costOf(z.id, s.id))) : <span className="hint">—</span>)}</td>;
                    })}
                  </tr>,
                  <tr key={`${z.id}-sell`}>
                    <td className="hint" style={{ whiteSpace: 'nowrap' }}><strong>Sell</strong></td>
                    {data.slabs.map((s) => {
                      const k = key(z.id, s.id); const changed = k in sellDraft && (original.sell[k] ?? '') !== sellDraft[k];
                      return <td key={s.id} className="num" style={{ padding: '2px 6px' }}>{editable ? cellInput(k, sellOf(z.id, s.id), changed, (v) => setSellDraft((d) => ({ ...d, [k]: v })), 'sell', 'cost + margin') : (sellOf(z.id, s.id) ? <strong>{money(toMinor(sellOf(z.id, s.id)))}</strong> : <span className="hint">cost + margin</span>)}</td>;
                    })}
                  </tr>,
                  <tr key={`${z.id}-margin`} style={{ borderBottom: '2px solid var(--rule)' }}>
                    <td className="hint" style={{ whiteSpace: 'nowrap' }} title="Sell minus cost. The plan splits it between LEOEX and the merchant (Standard: half each) — see How a price is built.">Spread (LEOEX + merchant)</td>
                    {data.slabs.map((s) => { const m = marginOf(z.id, s.id); return <td key={s.id} className="num hint" style={{ padding: '0 6px 8px', color: m != null && m < 0 ? 'var(--danger)' : m != null ? 'var(--pine)' : undefined }}>{m == null ? '' : money(String(m))}</td>; })}
                  </tr>,
                ])}
              </tbody>
            </table>
          </div>
          {editable ? (
            <div className="row" style={{ marginTop: 12, gap: 16, flexWrap: 'wrap' }}>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                Per extra kg — cost (Rs.)
                <input inputMode="decimal" value={perUnit} onChange={(e) => setPerUnit(e.target.value)} placeholder="keep existing" style={{ width: 120 }} />
              </label>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                Per extra kg — sell (Rs.)
                <input inputMode="decimal" value={sellPerUnit} onChange={(e) => setSellPerUnit(e.target.value)} placeholder="keep existing" style={{ width: 120 }} />
              </label>
              <span className="hint">Applied to the cells you change in this save. Fuel surcharge and remote-area fees are edited per rule on Courier rates.</span>
            </div>
          ) : null}
          {data.card.status === 'DRAFT' ? <p className="hint" style={{ marginTop: 10 }}>This card is a draft — nothing here is quoted until it is published from <Link to="/admin/rate-cards">Rate cards</Link>.</p> : null}
        </>
      ) : null}
    </Page>
  );
}
