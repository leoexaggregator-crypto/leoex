import { useCallback, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';

// ═══ Countries ══════════════════════════════════════════════════════════

export function Countries() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<{
    id: number; iso2: string; name: string; currency: string; dial_code: string;
    timezone: string; is_active: boolean; cities: number; zones: number;
  }[]>('/v1/admin/geo/countries');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error) return <Page title="Countries"><ErrorNote error={error} /></Page>;

  const toggle = async (id: number, isActive: boolean) => {
    setBusy(true); setActionError(null);
    try { await api(`/v1/admin/geo/countries/${id}`, { method: 'PATCH', body: { isActive } }); reload(); }
    catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="Countries" description={<>Disabling a country removes it from address entry and quoting. Shipments already in flight
        to it are unaffected.</>} actions={can('geo.manage') ? <button className="btn primary" onClick={() => setAdding(true)}>Add country</button> : null}>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
      <FormModal
        open={adding} title="Add country"
        description="Created inactive. Add its cities and at least one zone, then enable it — otherwise it appears in address entry with nothing behind it."
        fields={[
          { name: 'name', label: 'Name', required: true, placeholder: 'Maldives' },
          { name: 'iso2', label: 'ISO 2', required: true, half: true, placeholder: 'MV' },
          { name: 'iso3', label: 'ISO 3', required: true, half: true, placeholder: 'MDV' },
          { name: 'currency', label: 'Currency', required: true, half: true, placeholder: 'MVR' },
          { name: 'dialCode', label: 'Dial code', required: true, half: true, placeholder: '+960' },
          { name: 'timezone', label: 'Timezone', placeholder: 'Indian/Maldives' },
        ]}
        endpoint="/v1/admin/geo/countries"
        transform={(v) => ({ name: v.name, iso2: v.iso2, iso3: v.iso3, currency: v.currency, dialCode: v.dialCode, timezone: v.timezone || undefined })}
        onClose={() => setAdding(false)} onSaved={reload}
      />
      <div className="tablewrap">
        <table>
          <thead><tr><th>Country</th><th>ISO</th><th>Currency</th><th>Dial</th><th>Cities</th><th>Zones</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {!data ? <tr><td colSpan={8} className="empty">Loading…</td></tr>
              : data.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong><div className="hint">{c.timezone}</div></td>
                  <td className="mono">{c.iso2}</td>
                  <td className="mono">{c.currency}</td>
                  <td className="mono">{c.dial_code}</td>
                  <td className="num">{c.cities}</td>
                  <td className="num">{c.zones}</td>
                  <td><Badge tone={c.is_active ? 'go' : ''}>{c.is_active ? 'active' : 'inactive'}</Badge></td>
                  <td>{can('geo.manage') ? (
                    <button className="btn sm" disabled={busy} onClick={() => toggle(c.id, !c.is_active)}>
                      {c.is_active ? 'Disable' : 'Enable'}
                    </button>
                  ) : null}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}

// ═══ Cities ═════════════════════════════════════════════════════════════

export function Cities() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: Record<string, string> } | null>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const countries = useOptions<{ id: number; name: string }>('/v1/admin/geo/countries', (c) => ({ value: String(c.id), label: c.name }));
  const editable = can('geo.manage');

  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'name', header: 'City', render: (r) => <strong>{String(r.name)}</strong> },
    { key: 'district', header: 'District', render: (r) => String(r.district ?? '—') },
    { key: 'country', header: 'Country', render: (r) => String(r.country) },
    { key: 'postal', header: 'Postal prefix', render: (r) => <span className="mono">{r.postal_prefix || '—'}</span> },
    { key: 'geo', header: 'Coordinates', render: (r) => (r.latitude != null && r.longitude != null
      ? <span className="mono" style={{ fontSize: 12 }}>{Number(r.latitude).toFixed(4)}, {Number(r.longitude).toFixed(4)}</span>
      : <Badge tone="warn">not set</Badge>) },
    { key: 'zones', header: 'Carrier zones', numeric: true,
      render: (r) => (Number(r.carrier_zones) === 0 ? <Badge tone="warn">unzoned</Badge> : r.carrier_zones) },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.is_active ? 'go' : ''}>{r.is_active ? 'active' : 'inactive'}</Badge> },
    ...(editable ? [{
      key: 'actions', header: '', width: 90,
      render: (r: Record<string, string | number | boolean>) => (
        <RowActions>
          <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: r as Record<string, string> })}>Edit</button>
        </RowActions>
      ),
    }] : []),
  ];

  return (
    <>
      <DataPage
        title="Cities"
        description="A city with no carrier zone cannot be quoted — it is excluded from every price comparison with a clear reason rather than silently priced wrong."
        endpoint="/v1/admin/geo/cities"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        searchPlaceholder="City or district" perPage={50}
        actions={editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>Add city</button> : null}
        emptyTitle="No cities" emptyHint="Add the cities you deliver to."
      />
      <FormModal
        open={modal?.kind === 'create'}
        title="Add city"
        description="A new city is not quotable until it is added to a carrier zone."
        fields={[
          { name: 'countryId', label: 'Country', type: 'select', required: true, options: countries },
          { name: 'name', label: 'City name', required: true, half: true },
          { name: 'district', label: 'District', half: true },
          { name: 'postalPrefix', label: 'Postal prefix', half: true },
          { name: 'isActive', label: 'Active', type: 'checkbox' },
        ]}
        endpoint="/v1/admin/geo/cities"
        transform={(v) => ({
          countryId: Number(v.countryId), name: v.name, district: v.district || undefined,
          postalPrefix: v.postalPrefix || undefined, isActive: v.isActive !== 'false',
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title={`Edit ${modal?.row?.name ?? 'city'}`}
        fields={[
          { name: 'name', label: 'City name', required: true, half: true },
          { name: 'district', label: 'District', half: true },
          { name: 'postalPrefix', label: 'Postal prefix', half: true },
          { name: 'isActive', label: 'Active', type: 'checkbox' },
          { name: 'latitude', label: 'Latitude', type: 'number', half: true, min: -90, max: 90,
            hint: 'Sets where this city\u2019s branches sit on the network map. Both values or neither.' },
          { name: 'longitude', label: 'Longitude', type: 'number', half: true, min: -180, max: 180 },
        ]}
        initial={modal?.row ? {
          name: modal.row.name, district: modal.row.district,
          postalPrefix: modal.row.postal_prefix, isActive: modal.row.is_active,
          latitude: modal.row.latitude, longitude: modal.row.longitude,
        } : undefined}
        endpoint={`/v1/admin/geo/cities/${modal?.row?.id}`}
        method="PATCH"
        transform={(v) => ({
          name: v.name, district: v.district || undefined,
          postalPrefix: v.postalPrefix || undefined, isActive: v.isActive !== 'false',
          // Sent only as a pair: the API ignores half a coordinate anyway, and
          // a blank field must not wipe what is already stored.
          ...(v.latitude && v.longitude
            ? { latitude: Number(v.latitude), longitude: Number(v.longitude) } : {}),
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />
    </>
  );
}

// ═══ Zones ══════════════════════════════════════════════════════════════

export function Zones() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<{
    platform_zones: { id: number; code: string; name: string; country: string; rules: number }[];
    carrier_zones: { id: number; code: string; name: string; courier: string; cities: number }[];
  }>('/v1/admin/geo/zones');
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: { id: number; name: string } } | null>(null);
  const [removing, setRemoving] = useState<{ id: number; name: string; rules: number } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const countries = useOptions<{ id: number; name: string }>('/v1/admin/geo/countries', (c) => ({ value: String(c.id), label: c.name }));

  if (error) return <Page title="Zones"><ErrorNote error={error} /></Page>;
  const editable = can('geo.manage');

  return (
    <Page title="Zones" description={<>Two different things that are easy to confuse. <strong>Platform zones</strong> are what our
        pricing rules reference. <strong>Carrier zones</strong> are each carrier's own map, used to
        decide whether they service a route at all.</>} actions={
      editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>New platform zone</button> : null
    }>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
      <Confirm
        open={Boolean(removing)} danger
        title={`Delete zone ${removing?.name ?? ''}?`}
        body="Refused if any active rate rule prices this zone. Cities mapped to it lose their platform zone and become unquotable until remapped."
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing?.id; setRemoving(null); setActionError(null);
          try { await api(`/v1/admin/geo/zones/${id}`, { method: 'DELETE' }); reload(); } catch (e) { setActionError(e); }
        }}
      />
      {!data ? <Spinner /> : (
        <div className="grid g2">
          <div className="card">
            <h3>Platform zones</h3>
            <div className="tablewrap" style={{ border: 0 }}>
              <table style={{ minWidth: 0 }}>
                <thead><tr><th>Code</th><th>Name</th><th>Country</th><th>Rules</th><th></th></tr></thead>
                <tbody>
                  {data.platform_zones.length === 0 ? <tr><td colSpan={5} className="empty">No zones. Pricing rules cannot reference a zone that does not exist.</td></tr>
                    : data.platform_zones.map((z) => (
                      <tr key={z.id}>
                        <td className="mono">{z.code}</td><td>{z.name}</td>
                        <td className="hint">{z.country}</td><td className="num">{z.rules}</td>
                        <td>{editable ? (
                          <RowActions>
                            <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: z })}>Edit</button>
                            <button className="btn sm danger" disabled={z.rules > 0} title={z.rules > 0 ? 'Priced by active rate rules' : undefined} onClick={() => setRemoving(z)}>Delete</button>
                          </RowActions>
                        ) : null}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card">
            <h3>Carrier zones</h3>
            <div className="tablewrap" style={{ border: 0 }}>
              <table style={{ minWidth: 0 }}>
                <thead><tr><th>Carrier</th><th>Code</th><th>Name</th><th>Cities</th></tr></thead>
                <tbody>
                  {data.carrier_zones.length === 0 ? <tr><td colSpan={4} className="empty">No carrier zones.</td></tr>
                    : data.carrier_zones.map((z) => (
                      <tr key={z.id}><td>{z.courier}</td><td className="mono">{z.code}</td>
                        <td>{z.name}</td><td className="num">{z.cities}</td></tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <FormModal
        open={modal?.kind === 'create'}
        title="New platform zone"
        fields={[
          { name: 'countryId', label: 'Country', type: 'select', required: true, options: countries },
          { name: 'code', label: 'Code', required: true, half: true, placeholder: 'Z5', hint: 'Short and permanent' },
          { name: 'name', label: 'Name', required: true, half: true, placeholder: 'Deep south' },
        ]}
        endpoint="/v1/admin/geo/zones"
        transform={(v) => ({ countryId: Number(v.countryId), code: v.code, name: v.name })}
        onClose={() => setModal(null)} onSaved={reload}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title="Rename zone"
        description="The code cannot change — pricing rules reference it."
        fields={[{ name: 'name', label: 'Name', required: true }]}
        initial={modal?.row ? { name: modal.row.name } : undefined}
        endpoint={`/v1/admin/geo/zones/${modal?.row?.id}`}
        method="PATCH"
        onClose={() => setModal(null)} onSaved={reload}
      />
    </Page>
  );
}

// ═══ Weight slabs ═══════════════════════════════════════════════════════

export function WeightSlabs() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<{ id: number; label: string; from_grams: number; to_grams: number; rules: number }[]>('/v1/admin/geo/weight-slabs');
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: { id: number; label: string } } | null>(null);
  const [removing, setRemoving] = useState<{ id: number; label: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error) return <Page title="Weight slabs"><ErrorNote error={error} /></Page>;
  const editable = can('geo.manage');

  return (
    <Page title="Weight slabs" description={<>Slabs must not overlap. An overlapping slab makes rule resolution ambiguous, and the
        ambiguity only surfaces as an inexplicable price weeks later — so overlapping slabs are
        rejected at save time rather than accepted and regretted.</>} actions={
      editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>Add slab</button> : null
    }>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      <div className="tablewrap">
        <table>
          <thead><tr><th>Slab</th><th>From</th><th>To</th><th>Rate rules</th><th></th></tr></thead>
          <tbody>
            {!data ? <tr><td colSpan={5} className="empty">Loading…</td></tr>
              : data.length === 0 ? <tr><td colSpan={5} className="empty">No slabs. Weight-based pricing needs at least one.</td></tr>
              : data.map((s) => (
                <tr key={s.id}>
                  <td><strong>{s.label}</strong></td>
                  <td className="num mono">{s.from_grams} g</td>
                  <td className="num mono">{s.to_grams} g</td>
                  <td className="num">{s.rules === 0 ? <Badge tone="warn">unpriced</Badge> : s.rules}</td>
                  <td>{editable ? (
                    <RowActions>
                      <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: s })}>Rename</button>
                      <button className="btn sm danger" onClick={() => setRemoving(s)}>Delete</button>
                    </RowActions>
                  ) : null}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <FormModal
        open={modal?.kind === 'create'}
        title="Add weight slab"
        description="Bounds are in grams and inclusive. The new slab must not overlap an existing one."
        fields={[
          { name: 'fromGrams', label: 'From (grams)', type: 'number', required: true, half: true, min: 0 },
          { name: 'toGrams', label: 'To (grams)', type: 'number', required: true, half: true, min: 1 },
          { name: 'label', label: 'Label', required: true, placeholder: '10 – 20 kg' },
          { name: 'sort', label: 'Sort order', type: 'number', half: true },
        ]}
        endpoint="/v1/admin/geo/weight-slabs"
        transform={(v) => ({
          fromGrams: Number(v.fromGrams), toGrams: Number(v.toGrams),
          label: v.label, sort: v.sort ? Number(v.sort) : 0,
        })}
        onClose={() => setModal(null)} onSaved={reload}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title="Rename slab"
        description="Bounds cannot change — existing rate rules are priced against them."
        fields={[{ name: 'label', label: 'Label', required: true }]}
        initial={modal?.row ? { label: modal.row.label } : undefined}
        endpoint={`/v1/admin/geo/weight-slabs/${modal?.row?.id}`}
        method="PATCH"
        onClose={() => setModal(null)} onSaved={reload}
      />
      <Confirm
        open={Boolean(removing)} danger
        title={`Delete ${removing?.label ?? 'slab'}?`}
        body="Refused if any active rate rule prices this slab — deleting it would leave those weights unpriced and unquotable."
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing?.id;
          setRemoving(null); setActionError(null);
          try { await api(`/v1/admin/geo/weight-slabs/${id}`, { method: 'DELETE' }); reload(); }
          catch (e) { setActionError(e); }
        }}
      />
    </Page>
  );
}
