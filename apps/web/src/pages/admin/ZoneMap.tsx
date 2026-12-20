import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { DistrictMap } from '../../components/DistrictMap';
import { LK_DISTRICTS } from '../../components/lk-districts';

/** One steady colour per zone, in zone order, so the map legend and the list badges agree. */
const ZONE_COLOURS = ['#E11D2B', '#F2B32B', '#2563EB', '#16A34A', '#9333EA', '#0891B2', '#EA580C', '#DB2777', '#65A30D', '#4B5563'];
const MIXED_FILL = '#C7CBD4';

interface ZoneMap {
  zones: { id: number; code: string; name: string; country: string; cities: number; rules: number }[];
  unassigned: number;
  districts: { district: string; cities: { id: number; name: string; zone_id: number | null; postal_prefix: string | null; sellers?: MapSeller[] }[] }[];
  sellers_without_city?: number;
}
interface MapSeller { id: number; name: string; status: string; is_test: boolean }

/** Seller-heat shades, lightest (1 seller) to darkest. */
const SELLER_SHADES = ['#FCE9B8', '#F7D27A', '#F2B32B', '#D98E0B', '#A86407'];

/**
 * City → zone mapping, Curfox style: pick a zone, tick the cities (or a whole
 * district) that deliver under it. The pricing engine reads the city's zone
 * first, so this page is what makes zone rates apply.
 */
export function ZoneMap({ embedded = false, initialView = 'zones' }: { embedded?: boolean; initialView?: 'zones' | 'sellers' } = {}) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<ZoneMap>('/v1/admin/geo/zone-map');
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [districtToAssign, setDistrictToAssign] = useState<string | null>(null);
  const [mapMode, setMapMode] = useState<'district' | 'province'>('district');
  const [focus, setFocus] = useState<Set<string>>(new Set());
  const [hoverDistrict, setHoverDistrict] = useState<string | null>(null);
  const [bulkDistricts, setBulkDistricts] = useState<string[] | null>(null);
  /** 'zones' = the zone mapping; 'sellers' = only the cities registered shops are in. */
  const [view, setView] = useState<'zones' | 'sellers'>(initialView);
  /** In Seller cities: cities that have a merchant branch, the ones that do not, or both. */
  const [branchFilter, setBranchFilter] = useState<'with' | 'without' | 'all'>('with');
  const [withTest, setWithTest] = useState(false);

  /** Per district: how many cities sit in each zone (null = unmapped). */
  const districtZones = useMemo(() => {
    const m = new Map<string, Map<number | null, number>>();
    for (const d of data?.districts ?? []) {
      const counts = new Map<number | null, number>();
      for (const c of d.cities) counts.set(c.zone_id, (counts.get(c.zone_id) ?? 0) + 1);
      m.set(d.district, counts);
    }
    return m;
  }, [data]);
  /** Registered shops per city, test shops left out unless asked for. */
  const shopsIn = (c: { sellers?: MapSeller[] }) => (c.sellers ?? []).filter((x) => withTest || !x.is_test);
  const sellerStats = useMemo(() => {
    const perDistrict = new Map<string, { sellers: number; cities: number }>();
    const all = new Set<number>(); let cityCount = 0;
    for (const d of data?.districts ?? []) {
      const ids = new Set<number>(); let cities = 0;
      for (const c of d.cities) { const s = shopsIn(c); if (s.length) { cities++; s.forEach((x) => { ids.add(x.id); all.add(x.id); }); } }
      cityCount += cities;
      if (cities) perDistrict.set(d.district, { sellers: ids.size, cities });
    }
    return { perDistrict, sellers: all.size, cities: cityCount, districts: perDistrict.size };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, withTest]);
  const maxDistrictSellers = Math.max(1, ...[...sellerStats.perDistrict.values()].map((v) => v.sellers));
  const sellerShade = (n: number) => SELLER_SHADES[Math.min(SELLER_SHADES.length - 1, Math.floor(((n - 1) / maxDistrictSellers) * SELLER_SHADES.length))];
  const zoneColour = (id: number) => ZONE_COLOURS[(data?.zones ?? []).findIndex((z) => z.id === id) % ZONE_COLOURS.length] ?? MIXED_FILL;

  const zoneById = useMemo(() => new Map((data?.zones ?? []).map((z) => [z.id, z])), [data]);
  const activeZone = zoneId != null ? zoneById.get(zoneId) ?? null : null;
  const editable = can('geo.manage');

  if (error) return embedded ? <ErrorNote error={error} /> : <Page title="Zone map"><ErrorNote error={error} /></Page>;
  if (!data) return embedded ? <Spinner /> : <Page title="Zone map"><Spinner /></Page>;
  const totalCities = data.districts.reduce((n, d) => n + d.cities.length, 0);
  const citiesWithout = totalCities - sellerStats.cities;

  const q = query.trim().toLowerCase();
  const districts = data.districts
    .filter((d) => focus.size === 0 || focus.has(d.district))
    .map((d) => ({
      ...d,
      cities: d.cities
        .filter((c) => (!q || c.name.toLowerCase().includes(q) || d.district.toLowerCase().includes(q) || (view === 'sellers' && shopsIn(c).some((x) => x.name.toLowerCase().includes(q)))) && (!onlyUnassigned || c.zone_id == null))
        .filter((c) => view === 'zones' || branchFilter === 'all' || (branchFilter === 'with') === (shopsIn(c).length > 0))
        .sort((a, b) => (view === 'sellers' ? shopsIn(b).length - shopsIn(a).length : 0)),
    }))
    .filter((d) => d.cities.length > 0);

  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setActionError(null);
    try { await fn(); setSelected(new Set()); reload(); } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  /** Map colour: the zone that holds most of the district's cities; hatched when others share it. */
  const dominant = (district: string) => {
    const counts = districtZones.get(district);
    if (!counts || counts.size === 0) return { zone: null as number | null, mixed: false, unmapped: 0, total: 0 };
    let best: number | null = null, bestN = -1, total = 0;
    for (const [z, n] of counts) { total += n; if (z != null && n > bestN) { best = z; bestN = n; } }
    return { zone: best, mixed: counts.size > 1, unmapped: counts.get(null) ?? 0, total };
  };
  const mapTip = (district: string) => {
    if (view === 'sellers') {
      const s = sellerStats.perDistrict.get(district);
      return s ? `${district}: ${s.sellers} ${s.sellers === 1 ? 'seller' : 'sellers'} in ${s.cities} ${s.cities === 1 ? 'city' : 'cities'}` : `${district}: no sellers`;
    }
    const counts = districtZones.get(district);
    if (!counts) return `${district} — no cities`;
    const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([z, n]) => `${n} ${z == null ? 'unmapped' : zoneById.get(z)?.code ?? '?'}`);
    return `${district}: ${parts.join(', ')}`;
  };
  const pickOnMap = (names: string[]) => {
    setFocus((f) => {
      const n = new Set(f);
      const allIn = names.every((x) => n.has(x));
      for (const x of names) { if (allIn) n.delete(x); else n.add(x); }
      return n;
    });
  };
  const hoverInfo = hoverDistrict ? mapTip(hoverDistrict) : null;

  const assignSelected = () => run(() => api(`/v1/admin/geo/zones/${zoneId}/cities`, { method: 'POST', body: { cityIds: [...selected] } }));
  const unassignSelected = () => run(() => api('/v1/admin/geo/zone-map/unassign', { method: 'POST', body: { cityIds: [...selected] } }));

  const pageActions = editable && zoneId != null && selected.size > 0 ? (
        <div className="row">
          <button className="btn primary" disabled={busy} onClick={assignSelected}>Put {selected.size} in {activeZone?.code}</button>
          <button className="btn" disabled={busy} onClick={unassignSelected}>Unmap {selected.size}</button>
        </div>
      ) : editable && selected.size > 0 ? (
        <button className="btn" disabled={busy} onClick={unassignSelected}>Unmap {selected.size}</button>
      ) : null;

  const body = (
    <>
      {embedded && pageActions ? <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>{pageActions}</div> : null}
      {embedded && data.unassigned > 0 ? <p className="hint" style={{ margin: '0 0 12px' }}><strong>{data.unassigned}</strong> {data.unassigned === 1 ? 'city is' : 'cities are'} not in any zone yet — pick a zone and tick them here, or use <Link to="/admin/zone-map">Zone map</Link>.</p> : null}
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      <div className="grid" style={{ gridTemplateColumns: 'minmax(220px, 280px) 1fr', alignItems: 'start' }}>
        <div className="card zm-zones" style={{ position: 'sticky', top: 16 }}>
          <h3>Zones</h3>
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {data.zones.map((z) => (
              <li key={z.id}>
                <button type="button" className={`btn ${zoneId === z.id ? 'primary' : 'ghost'}`} style={{ width: '100%', justifyContent: 'space-between' }} onClick={() => setZoneId(zoneId === z.id ? null : z.id)}>
                  <span><strong className="mono">{z.code}</strong> <span style={{ fontWeight: 500 }}>{z.name}</span></span>
                  <span className="hint" style={{ color: zoneId === z.id ? '#fff' : undefined }}>{z.cities}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="hint" style={{ marginTop: 12 }}>{zoneId == null ? 'Pick a zone, then tick cities or assign a whole district.' : `Ticked cities will be moved into ${activeZone?.code}.`}</p>
        </div>

        <div>
          <div className="spread" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <div className="tabs" role="tablist" style={{ margin: 0 }}>
              <button type="button" className={view === 'zones' ? 'on' : ''} onClick={() => setView('zones')}>Zones</button>
              <button type="button" className={view === 'sellers' ? 'on' : ''} onClick={() => setView('sellers')}>Seller cities</button>
            </div>
            {view === 'sellers' ? (
              <span className="hint" style={{ display: 'block' }}>
                <strong>{sellerStats.sellers}</strong> registered {sellerStats.sellers === 1 ? 'seller' : 'sellers'} in <strong>{sellerStats.cities}</strong> {sellerStats.cities === 1 ? 'city' : 'cities'} across {sellerStats.districts} {sellerStats.districts === 1 ? 'district' : 'districts'}
                {` · ${citiesWithout} ${citiesWithout === 1 ? 'city has' : 'cities have'} no branch`}
                {data.sellers_without_city ? ` · ${data.sellers_without_city} with no city on their address` : ''}
              </span>
            ) : null}
          </div>
          <div className="card" style={{ marginBottom: 12, padding: '14px 18px' }}>
            <div className="spread" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0 }}>Map <span className="hint">{mapMode === 'district' ? 'click a district to see only its cities' : 'click a province to see its districts'}</span></h3>
              <div className="row" style={{ gap: 6 }}>
                <div className="tabs" role="tablist" style={{ margin: 0 }}>
                  <button type="button" className={mapMode === 'district' ? 'on' : ''} onClick={() => setMapMode('district')}>Districts</button>
                  <button type="button" className={mapMode === 'province' ? 'on' : ''} onClick={() => setMapMode('province')}>Provinces</button>
                </div>
                {focus.size > 0 ? <button type="button" className="btn sm" onClick={() => setFocus(new Set())}>Show all</button> : null}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <DistrictMap
                mode={mapMode}
                height={400}
                selected={focus}
                fill={view === 'sellers'
                  ? (d) => { const x = sellerStats.perDistrict.get(d); return x ? sellerShade(x.sellers) : null; }
                  : (d) => { const x = dominant(d); return x.total === 0 ? null : x.zone == null ? null : zoneColour(x.zone); }}
                hatched={view === 'sellers' ? undefined : new Set(LK_DISTRICTS.map((d) => d.n).filter((d) => dominant(d).mixed))}
                count={view === 'sellers' ? (d) => sellerStats.perDistrict.get(d)?.sellers ?? null : undefined}
                tip={mapTip}
                onHover={setHoverDistrict}
                onPick={pickOnMap}
              />
              <div style={{ flex: '1 1 180px', minWidth: 180, fontSize: 13 }}>
                {view === 'sellers' ? (
                  <>
                    <div className="hint" style={{ marginBottom: 6 }}>Darker = more registered sellers. The number is sellers in that district.</div>
                    <div className="row" style={{ gap: 3, marginBottom: 4 }}>
                      {SELLER_SHADES.map((c) => <span key={c} style={{ width: 22, height: 12, borderRadius: 3, background: c }} />)}
                    </div>
                    <div className="spread hint" style={{ maxWidth: 122 }}><span>fewer</span><span>more</span></div>
                    <div className="row" style={{ gap: 8, marginTop: 6 }}><span style={{ width: 14, height: 14, borderRadius: 4, background: 'var(--surface-3)', flex: 'none' }} /> <span style={{ color: 'var(--ink-3)' }}>No sellers</span></div>
                    <label className="row" style={{ gap: 6, marginTop: 10 }}>
                      <input type="checkbox" checked={withTest} onChange={(e) => setWithTest(e.target.checked)} /> Include test shops
                    </label>
                  </>
                ) : (<>
                <div className="hint" style={{ marginBottom: 6 }}>Colour = the zone most of the district's cities are in</div>
                <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 5, padding: 0, margin: 0 }}>
                  {data.zones.map((z) => (
                    <li key={z.id} className="row" style={{ gap: 8, cursor: 'pointer' }} onClick={() => setZoneId(zoneId === z.id ? null : z.id)}>
                      <span style={{ width: 14, height: 14, borderRadius: 4, background: zoneColour(z.id), outline: zoneId === z.id ? '2px solid var(--ink)' : 'none', outlineOffset: 1, flex: 'none' }} />
                      <strong className="mono">{z.code}</strong> <span style={{ color: 'var(--ink-3)' }}>{z.name}</span>
                    </li>
                  ))}
                  <li className="row" style={{ gap: 8 }}><span style={{ width: 14, height: 14, borderRadius: 4, background: 'var(--surface-3)', flex: 'none' }} /> <span style={{ color: 'var(--ink-3)' }}>Unmapped</span></li>
                  <li className="row" style={{ gap: 8 }}><span style={{ width: 14, height: 14, borderRadius: 4, background: `repeating-linear-gradient(45deg, ${MIXED_FILL} 0 2px, #7d8290 2px 4px)`, flex: 'none' }} /> <span style={{ color: 'var(--ink-3)' }}>Hatched = mixed zones</span></li>
                </ul>
                </>)}
                <div style={{ marginTop: 12, minHeight: 40, padding: '8px 10px', borderRadius: 10, background: 'var(--surface-2)' }}>
                  {hoverInfo ?? (focus.size > 0 ? `Showing ${focus.size} ${focus.size === 1 ? 'district' : 'districts'}: ${[...focus].join(', ')}` : (view === 'sellers' ? 'Hover a district for its seller count.' : 'Hover a district for its zone split.'))}
                </div>
                {view === 'zones' && editable && zoneId != null && focus.size > 0 ? (
                  <button className="btn primary sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => setBulkDistricts([...focus])}>
                    All of {focus.size === 1 ? [...focus][0] : `${focus.size} districts`} → {activeZone?.code}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <div className="filters">
            <input placeholder={view === 'sellers' ? 'Find a city, district or shop' : 'Find a city or district'} value={query} onChange={(e) => setQuery(e.target.value)} style={{ maxWidth: 260 }} aria-label="Search cities" />
            {view === 'sellers' ? (
              <div className="tabs" role="tablist" style={{ margin: 0 }}>
                <button type="button" className={branchFilter === 'with' ? 'on' : ''} onClick={() => setBranchFilter('with')}>With a branch ({sellerStats.cities})</button>
                <button type="button" className={branchFilter === 'without' ? 'on' : ''} onClick={() => setBranchFilter('without')}>No branch ({citiesWithout})</button>
                <button type="button" className={branchFilter === 'all' ? 'on' : ''} onClick={() => setBranchFilter('all')}>All</button>
              </div>
            ) : null}
            <label className="row" style={{ gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={onlyUnassigned} onChange={(e) => setOnlyUnassigned(e.target.checked)} /> Unmapped only
            </label>
            {busy ? <Spinner /> : null}
          </div>

          {districts.length === 0 ? <div className="card"><div className="empty">{view === 'sellers' && branchFilter === 'with' ? 'No merchant branches here.' : 'Nothing matches.'}</div></div> : view === 'sellers' ? districts.map((d) => {
            const st = sellerStats.perDistrict.get(d.district);
            const withShops = d.cities.filter((c) => shopsIn(c).length > 0);
            const bare = d.cities.filter((c) => shopsIn(c).length === 0);
            return (
              <div className="card" key={d.district} style={{ marginBottom: 12, padding: '14px 18px' }}>
                <h3 style={{ margin: '0 0 8px' }}>{d.district} <span className="hint">{st?.sellers ?? 0} {st?.sellers === 1 ? 'seller' : 'sellers'} · {st?.cities ?? 0} {st?.cities === 1 ? 'city' : 'cities'} with a branch{bare.length ? ` · ${bare.length} shown without` : ''}</span></h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {withShops.map((c) => {
                    const z = c.zone_id != null ? zoneById.get(c.zone_id) : null;
                    const shops = shopsIn(c);
                    return (
                      <div key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--rule)' }}>
                        <strong style={{ minWidth: 130 }}>{c.name}</strong>
                        <Badge tone="info" plain>{shops.length} {shops.length === 1 ? 'seller' : 'sellers'}</Badge>
                        {z ? <Badge tone="info" plain>{z.code}</Badge> : <Badge tone="warn" plain>unmapped</Badge>}
                        <span style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', flex: '1 1 260px', fontSize: 13 }}>
                          {shops.map((x) => (
                            <Link key={x.id} to={`/admin/sellers/${x.id}`}>
                              {x.name}{x.status !== 'APPROVED' ? <span className="hint"> ({x.status.toLowerCase()})</span> : null}{x.is_test ? <span className="hint"> (test)</span> : null}
                            </Link>
                          ))}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {bare.length ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: withShops.length ? 12 : 0, paddingTop: withShops.length ? 10 : 0, borderTop: withShops.length ? '1px solid var(--rule)' : undefined }}>
                    {withShops.length ? <span className="hint" style={{ width: '100%' }}>No branch yet</span> : null}
                    {bare.map((c) => {
                      const z = c.zone_id != null ? zoneById.get(c.zone_id) : null;
                      const checked = selected.has(c.id);
                      return (
                        <label key={c.id} className="btn sm" style={{ cursor: editable ? 'pointer' : 'default', gap: 7, background: checked ? 'var(--pine-soft)' : undefined, borderColor: checked ? 'var(--pine)' : undefined }}>
                          {editable ? <input type="checkbox" checked={checked} onChange={() => toggle(c.id)} style={{ margin: 0 }} /> : null}
                          <span style={{ fontWeight: 500 }}>{c.name}</span>
                          {z ? <Badge tone={z.id === zoneId ? 'go' : 'info'} plain>{z.code}</Badge> : <Badge tone="warn" plain>unmapped</Badge>}
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          }) : districts.map((d) => {
            const zonesHere = [...new Set(d.cities.map((c) => c.zone_id))];
            const uniform = zonesHere.length === 1 && zonesHere[0] != null ? zoneById.get(zonesHere[0]!) : null;
            return (
              <div className="card" key={d.district} style={{ marginBottom: 12, padding: '14px 18px' }}>
                <div className="spread" style={{ marginBottom: 8 }}>
                  <h3 style={{ margin: 0 }}>{d.district} <span className="hint">{d.cities.length} cities{uniform ? ` · all in ${uniform.code}` : zonesHere.length > 1 ? ' · mixed' : ''}</span></h3>
                  {editable && zoneId != null ? (
                    <button className="btn sm" disabled={busy} onClick={() => setDistrictToAssign(d.district)}>Whole district → {activeZone?.code}</button>
                  ) : null}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {d.cities.map((c) => {
                    const z = c.zone_id != null ? zoneById.get(c.zone_id) : null;
                    const checked = selected.has(c.id);
                    return (
                      <label key={c.id} className="btn sm" style={{ cursor: editable ? 'pointer' : 'default', gap: 7, background: checked ? 'var(--pine-soft)' : undefined, borderColor: checked ? 'var(--pine)' : undefined }}>
                        {editable ? <input type="checkbox" checked={checked} onChange={() => toggle(c.id)} style={{ margin: 0 }} /> : null}
                        <span style={{ fontWeight: 500 }}>{c.name}</span>
                        {z ? <Badge tone={z.id === zoneId ? 'go' : 'info'} plain>{z.code}</Badge> : <Badge tone="warn" plain>unmapped</Badge>}
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Confirm
        open={Boolean(bulkDistricts)}
        title={`Put ${bulkDistricts?.length === 1 ? bulkDistricts[0] : `${bulkDistricts?.length ?? 0} districts`} in ${activeZone?.code ?? ''}?`}
        body={`${bulkDistricts?.join(', ') ?? ''}. Every city in these districts moves to this zone, including ones currently mapped elsewhere. Quotes for those cities change immediately; shipments already booked keep their frozen price.`}
        onCancel={() => setBulkDistricts(null)}
        onConfirm={async () => {
          const list = bulkDistricts; setBulkDistricts(null);
          if (!list) return;
          await run(async () => { for (const district of list) await api(`/v1/admin/geo/zones/${zoneId}/districts`, { method: 'POST', body: { district } }); });
        }}
      />
      <Confirm
        open={Boolean(districtToAssign)}
        title={`Put all of ${districtToAssign ?? ''} in ${activeZone?.code ?? ''}?`}
        body="Every city in the district moves to this zone, including ones currently mapped elsewhere. Quotes for those cities change immediately; shipments already booked keep their frozen price."
        onCancel={() => setDistrictToAssign(null)}
        onConfirm={async () => {
          const district = districtToAssign; setDistrictToAssign(null);
          if (!district) return;
          await run(() => api(`/v1/admin/geo/zones/${zoneId}/districts`, { method: 'POST', body: { district } }));
        }}
      />
    </>
  );
  if (embedded) return body;
  return (
    <Page title="Zone map"
      description={<>Every city delivers under one platform zone, and zone rates only apply to mapped cities. <strong>{data.unassigned}</strong> {data.unassigned === 1 ? 'city is' : 'cities are'} not mapped yet — those fall back to matching the carrier's own zone code, which usually means the rate you did not intend. Manage the zones themselves on <Link to="/admin/zones">Zones</Link>.</>}
      actions={pageActions}>
      {body}
    </Page>
  );
}
