import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, when } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, Tabs, useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { useToast } from '../../components/Toast';
import { human } from '../../components/human';

// ═══ Carriers ═══════════════════════════════════════════════════════════

interface Carrier {
  id: number; name: string; slug: string; integration_type: string;
  is_active: boolean; is_default: boolean; priority: number;
  breaker_state: string; environment: string; disclose_to_customer: boolean;
  shipments: number;
  services: { id: number; code: string; name: string; transit_hours: number[]; supports_cod: boolean }[];
}

export function Carriers() {
  const { can } = useAuth();
  const { data, error, loading, reload } = useResource<Carrier[]>('/v1/admin/couriers');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', slug: '', integrationType: 'MANUAL' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<unknown>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setFormError(null);
    try {
      await api('/v1/admin/carriers', { method: 'POST', body: form });
      setAdding(false); setForm({ name: '', slug: '', integrationType: 'MANUAL' }); reload();
    } catch (err) { setFormError(err); } finally { setBusy(false); }
  };

  const toggle = async (c: Carrier, isActive: boolean) => {
    try { await api(`/v1/admin/carriers/${c.id}`, { method: 'PATCH', body: { isActive } }); reload(); } catch (e) { setFormError(e); }
  };

  if (error) return <Page title="Carriers"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Carriers" description={<>API credentials are never returned by this screen or any other. They are readable only by
        the carrier gateway process, and only Super Admin can write them.</>} actions={
      can('courier.manage') ? <button className="btn primary" onClick={() => setAdding(true)}>Add carrier</button> : null
    }>

      {adding ? (
        <form className="card" onSubmit={create} style={{ marginBottom: 16, maxWidth: 520 }}>
          <h3>New carrier</h3>
          <div className="row">
            <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Name</span>
              <input value={form.name} required autoFocus
                onChange={(e) => setForm({ ...form, name: e.target.value, slug: e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') })} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 140 }}><span>Slug</span>
              <input className="mono" value={form.slug} required
                onChange={(e) => setForm({ ...form, slug: e.target.value })} />
              <div className="hint">Used in the webhook URL.</div>
            </label>
          </div>
          <label className="f"><span>Integration</span>
            <select value={form.integrationType} onChange={(e) => setForm({ ...form, integrationType: e.target.value })}>
              <option value="MANUAL">Manual — booked by an operator</option>
              <option value="API">API — booked automatically</option>
            </select>
          </label>
          {formError ? <ErrorNote error={formError} /> : null}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : 'Create'}</button>
            <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      ) : null}

      {loading && !data ? <Spinner /> : (
        <div className="stack">
          {(data ?? []).map((c) => (
            <div className="card" key={c.id}>
              <div className="spread">
                <div>
                  <div className="row" style={{ gap: 8 }}>
                    <Link to={`/admin/carriers/${c.id}`} style={{ fontSize: 15, fontWeight: 700, textDecoration: 'none' }}>{c.name}</Link>
                    <Badge tone={c.integration_type === 'API' ? 'info' : ''}>{c.integration_type}</Badge>
                    {c.is_default ? <Badge tone="go">default</Badge> : null}
                    {!c.is_active ? <Badge tone="bad">disabled</Badge> : null}
                    {c.breaker_state !== 'CLOSED' ? <Badge tone="bad">{human(c.breaker_state, 'breaker')}</Badge> : null}
                    {c.environment !== 'PRODUCTION' ? <Badge tone="warn">{human(c.environment)}</Badge> : null}
                  </div>
                  <div className="hint mono" style={{ marginTop: 4 }}>
                    {c.slug} · priority {c.priority} · {c.shipments} shipment{c.shipments === 1 ? '' : 's'} ·
                    {c.disclose_to_customer ? ' named to customers' : ' hidden from customers'}
                  </div>
                </div>
                <div className="row">
                  <Link className="btn sm" to={`/admin/carriers/${c.id}`}>Configure</Link>
                  {can('courier.manage') ? (
                    <button className="btn sm" onClick={() => toggle(c, !c.is_active)}>
                      {c.is_active ? 'Disable' : 'Enable'}
                    </button>
                  ) : null}
                </div>
              </div>
              {c.services.length ? (
                <div className="row" style={{ gap: 6, marginTop: 12 }}>
                  {c.services.map((s) => (
                    <span className="badge" key={s.id}>
                      {s.name} · {Math.round(s.transit_hours[0]! / 24)}–{Math.round(s.transit_hours[1]! / 24)}d
                      {s.supports_cod ? ' · COD' : ''}
                    </span>
                  ))}
                </div>
              ) : <p className="hint" style={{ marginTop: 10 }}>No services configured — this carrier cannot be quoted.</p>}
            </div>
          ))}
          {(data ?? []).length === 0 ? (
            <div className="empty"><strong style={{ display: 'block', color: 'var(--ink)' }}>No carriers</strong>
              Add one to start routing parcels.</div>
          ) : null}
        </div>
      )}
    </Page>
  );
}

// ═══ Carrier detail ═════════════════════════════════════════════════════

interface CarrierDetail {
  id: number; name: string; slug: string; integration_type: string;
  is_active: boolean; is_default: boolean; priority: number; breaker_state: string;
  environment: string; disclose_to_customer: boolean; require_awb_for_label: boolean;
  contact: { name: string | null; phone: string | null; email: string | null };
  tracking_url_template: string | null;
  /** Which carrier-side set-up panels apply (null for a manual carrier). */
  features: { sellerAuthorisation: boolean; collectionPoints: boolean; priceImport: boolean } | null;
  shipments: number; api_calls: number;
  performance: { delivered: number; failed: number; success_rate: number | null };
  services: { id: number; code: string; name: string; scope: string; transit_min_hours: number; transit_max_hours: number; supports_cod: boolean; max_weight_grams: number; is_active: boolean }[];
  zones: { id: number; code: string; name: string; cities: number }[];
  status_mappings: { id: string; raw_code: string | null; raw_text_pattern: string | null; internal_status: string; is_terminal: boolean }[];
  credentials: { environment: string; has_api_key: boolean; has_api_secret: boolean; masked_hint: string | null; rotated_at: string | null; last_used_at: string | null }[];
  endpoints: { id: string; operation: string; environment: string; base_url: string; method: string; path: string; auth_scheme: string }[];
}

const OPERATIONS = ['RATE', 'CREATE_SHIPMENT', 'PICKUP', 'CANCEL', 'TRACK', 'LABEL', 'COD', 'RETURN'];

/** A blank textarea means "leave the map alone"; anything else must be valid JSON. */
function parseJsonOrUndefined(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined;
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('The field map must be a JSON object');
  return parsed as Record<string, unknown>;
}

export function CarrierDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const [tab, setTab] = useState('overview');
  const { data, error, reload } = useResource<CarrierDetail>(`/v1/admin/carriers/${id}`);
  const [test, setTest] = useState<{ result: string; message: string; checks: { name: string; ok: boolean; detail: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [cred, setCred] = useState({ environment: 'PRODUCTION', apiKey: '', apiSecret: '', accountId: '' });
  const [ep, setEp] = useState({ operation: 'CREATE_SHIPMENT', environment: 'PRODUCTION', baseUrl: '', path: '', method: 'POST', requestMap: '', responseMap: '' });
  const [syncing, setSyncing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [modal, setModal] = useState<
    | { kind: 'edit-carrier' } | { kind: 'add-service' } | { kind: 'edit-service'; service: CarrierDetail['services'][number] }
    | { kind: 'add-zone' } | { kind: 'zone-cities'; zone: CarrierDetail['zones'][number] } | { kind: 'add-mapping' }
    | null>(null);
  const [zoneCitySel, setZoneCitySel] = useState<Set<number>>(new Set());
  const toast = useToast();
  const allCities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));

  if (error) return <Page title="Carrier"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Carrier"><Spinner /></Page>;

  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setActionError(null);
    try { await fn(); reload(); return true; } catch (e) { setActionError(e); return false; } finally { setBusy(false); }
  };

  return (
    <Page title={data.name} crumb={[{ label: 'Carriers', to: '/admin/carriers' }, { label: data.name }]} actions={
      <div className="row">
        {can('courier.test_connection') ? (
          <button className="btn" disabled={busy} onClick={async () => {
            setBusy(true);
            try { setTest(await api(`/v1/admin/carriers/${id}/test-connection`, { method: 'POST' })); }
            catch (e) { setActionError(e); } finally { setBusy(false); }
          }}>Test connection</button>
        ) : null}
        {can('courier.manage') && data.integration_type === 'API' ? (
          <button className="btn" disabled={syncing} title="Book pending shipments, process carrier events and poll tracking now" onClick={async () => {
            setSyncing(true); setActionError(null);
            try { const r = await api<{ booked: number; processed: number; polled: number }>('/v1/admin/carriers/sync', { method: 'POST' }); toast.ok('Sync ran', `${r.booked} booked · ${r.processed} events · ${r.polled} polled`); reload(); }
            catch (e) { setActionError(e); } finally { setSyncing(false); }
          }}>{syncing ? 'Syncing…' : 'Sync now'}</button>
        ) : null}
        {can('courier.manage') ? <button className="btn" onClick={() => setModal({ kind: 'edit-carrier' })}>Edit</button> : null}
        {can('courier.manage') ? <button className="btn danger" onClick={() => setArchiving(true)}>Archive</button> : null}
      </div>
    }>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      {test ? (
        <div className={`note ${test.result === 'READY' ? '' : test.result === 'NOT_APPLICABLE' ? 'warn' : 'bad'}`} style={{ marginBottom: 16 }}>
          <strong>{test.message}</strong>
          {test.checks.length ? (
            <ul style={{ margin: '8px 0 0 18px', fontSize: 12.5 }}>
              {test.checks.map((c) => (
                <li key={c.name} style={{ color: c.ok ? 'var(--ink-2)' : 'var(--rust)' }}>
                  {c.ok ? '✓' : '✗'} {c.name} — {c.detail}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <Tabs active={tab} onChange={setTab} tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'services', label: 'Services', badge: data.services.length },
        { key: 'zones', label: 'Zones', badge: data.zones.length },
        { key: 'api', label: 'API' },
        { key: 'mapping', label: 'Status mapping', badge: data.status_mappings.length },
        { key: 'logs', label: 'API logs' },
      ]} />

      {tab === 'overview' ? (
        <div className="grid g2">
          <div className="card">
            <h3>Configuration</h3>
            <dl className="kv">
              <dt>Slug</dt><dd className="mono">{data.slug}</dd>
              <dt>Integration</dt><dd>{data.integration_type}</dd>
              <dt>Environment</dt><dd>{data.environment}</dd>
              <dt>Priority</dt><dd>{data.priority}</dd>
              <dt>Breaker</dt><dd><Badge tone={data.breaker_state === 'CLOSED' ? 'go' : 'bad'}>{data.breaker_state}</Badge></dd>
              <dt>Named to customers</dt><dd>{data.disclose_to_customer ? 'Yes' : 'No — shown as LEOEX'}</dd>
              <dt>Seller label</dt><dd>{data.require_awb_for_label ? 'Held until their waybill is recorded' : 'Printable straight away'}</dd>
              <dt>Contact</dt><dd>{data.contact.name ?? '—'}{data.contact.phone ? <div className="hint mono">{data.contact.phone}</div> : null}</dd>
            </dl>
          </div>
          <div className="card">
            <h3>Performance</h3>
            <div className="grid g3">
              <div className="stat"><div className="k">Shipments</div><div className="v">{data.shipments}</div></div>
              <div className="stat"><div className="k">Delivered</div><div className="v">{data.performance.delivered}</div></div>
              <div className="stat"><div className="k">Success rate</div>
                <div className="v">{data.performance.success_rate != null ? `${data.performance.success_rate}%` : '—'}</div>
                {data.performance.success_rate == null ? <div className="s">Not enough completed parcels</div> : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'services' ? (
        <>
        {can('courier.manage') ? (
          <div style={{ marginBottom: 12 }}><button className="btn primary" onClick={() => setModal({ kind: 'add-service' })}>Add service</button></div>
        ) : null}
        <div className="tablewrap">
          <table>
            <thead><tr><th>Service</th><th>Code</th><th>Scope</th><th>Transit</th><th>COD</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {data.services.length === 0 ? (
                <tr><td colSpan={7} className="empty">
                  <strong style={{ display: 'block', color: 'var(--ink)' }}>No services</strong>
                  A carrier with no service cannot be quoted or booked.
                </td></tr>
              ) : data.services.map((s) => (
                <tr key={s.id}>
                  <td><strong>{s.name}</strong></td>
                  <td className="mono">{s.code}</td>
                  <td>{human(s.scope)}</td>
                  <td>{Math.round(s.transit_min_hours / 24)}–{Math.round(s.transit_max_hours / 24)} days</td>
                  <td>{s.supports_cod ? <Badge tone="go">yes</Badge> : <Badge>no</Badge>}</td>
                  <td><Badge tone={s.is_active ? 'go' : ''}>{s.is_active ? 'active' : 'inactive'}</Badge></td>
                  <td>{can('courier.manage') ? (
                    <RowActions>
                      <button className="btn sm" onClick={() => setModal({ kind: 'edit-service', service: s })}>Edit</button>
                      {s.is_active ? (
                        <button className="btn sm danger" onClick={() => run(() => api(`/v1/admin/carrier-services/${s.id}`, { method: 'DELETE' }))}>Disable</button>
                      ) : null}
                    </RowActions>
                  ) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      ) : null}

      {tab === 'zones' ? (
        <>
        {can('courier.manage') ? (
          <div style={{ marginBottom: 12 }}><button className="btn primary" onClick={() => setModal({ kind: 'add-zone' })}>Add zone</button></div>
        ) : null}
        <div className="tablewrap">
          <table>
            <thead><tr><th>Zone</th><th>Name</th><th>Cities</th><th></th></tr></thead>
            <tbody>
              {data.zones.length === 0 ? (
                <tr><td colSpan={4} className="empty">No zones. Without zoning this carrier cannot be priced.</td></tr>
              ) : data.zones.map((z) => (
                <tr key={z.id}>
                  <td className="mono">{z.code}</td><td>{z.name}</td>
                  <td className="num">{z.cities === 0 ? <Badge tone="warn">no cities</Badge> : z.cities}</td>
                  <td>{can('courier.manage') ? (
                    <RowActions>
                      <button className="btn sm" onClick={async () => {
                        const detail = await api<{ zones: { id: number; cities: { city_id: number }[] }[] }>(`/v1/admin/carriers/${id}/zones/${z.id}`).catch(() => null);
                        setZoneCitySel(new Set(detail?.zones?.[0]?.cities.map((c) => c.city_id) ?? []));
                        setModal({ kind: 'zone-cities', zone: z });
                      }}>Assign cities</button>
                    </RowActions>
                  ) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      ) : null}

      {tab === 'api' ? (
        data.integration_type === 'MANUAL' ? (
          <div className="note warn">
            <strong>This carrier is booked by hand.</strong>
            <div className="hint" style={{ marginTop: 3 }}>
              There is no API to configure. Bookings appear in the manual queue for an operator,
              and the parcel still gets a tracking number, a price and a label immediately.
            </div>
          </div>
        ) : (
          <div className="grid g2">
            <div className="card">
              <h3>Credentials</h3>
              <p className="hint" style={{ marginBottom: 12 }}>
                Write-only. Nothing here can be read back — confirm the right key is in place from
                the hint and the last-used time.
              </p>
              {data.credentials.map((c) => (
                <div key={c.environment} style={{ padding: '8px 0', borderBottom: '1px solid var(--rule)' }}>
                  <div className="row" style={{ gap: 8 }}>
                    <Badge tone={c.environment === 'PRODUCTION' ? 'go' : 'warn'}>{human(c.environment)}</Badge>
                    <span className="mono" style={{ fontSize: 12 }}>{c.masked_hint ?? 'not set'}</span>
                  </div>
                  <div className="hint" style={{ marginTop: 4 }}>
                    rotated {when(c.rotated_at)} · last used {when(c.last_used_at)}
                  </div>
                </div>
              ))}
              {can('courier_credential.write') ? (
                <form style={{ marginTop: 14 }} onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/admin/carriers/${id}/credentials`, { method: 'POST', body: cred })); }}>
                  <label className="f"><span>Environment</span>
                    <select value={cred.environment} onChange={(e) => setCred({ ...cred, environment: e.target.value })}>
                      <option value="PRODUCTION">Production</option><option value="SANDBOX">Sandbox</option>
                    </select>
                  </label>
                  <label className="f"><span>API key</span>
                    <input type="password" value={cred.apiKey} onChange={(e) => setCred({ ...cred, apiKey: e.target.value })} autoComplete="off" />
                  </label>
                  {data.features?.sellerAuthorisation === false ? (
                    <label className="f"><span>Webhook secret</span>
                      <input type="password" value={cred.apiSecret} onChange={(e) => setCred({ ...cred, apiSecret: e.target.value })} autoComplete="off" />
                      <div className="hint">The secret they sign status pushes with. Their pushes go to <span className="mono">{window.location.origin}/hooks/courier/{data.slug}</span></div>
                    </label>
                  ) : (
                    <>
                      <label className="f"><span>API secret</span>
                        <input type="password" value={cred.apiSecret} onChange={(e) => setCred({ ...cred, apiSecret: e.target.value })} autoComplete="off" />
                      </label>
                      <label className="f"><span>Integration code / account ID</span>
                        <input className="mono" value={cred.accountId} placeholder="e.g. the DEX “Connect your account” code" onChange={(e) => setCred({ ...cred, accountId: e.target.value })} />
                      </label>
                    </>
                  )}
                  <button className="btn primary" disabled={busy}>Save credentials</button>
                </form>
              ) : (
                <p className="hint" style={{ marginTop: 12 }}>Writing credentials is reserved for Super Admin.</p>
              )}

              {data.features?.sellerAuthorisation !== false ? <SellerAuthorisation courierId={id!} /> : null}
              <CarrierAccountLink courierId={id!} />
              {data.features?.collectionPoints !== false ? <CarrierWarehouses courierId={id!} /> : null}
              {data.features?.priceImport ? <CarrierPriceImport courierId={id!} /> : null}
            </div>

            <div className="card">
              <h3>Endpoints</h3>
              <div className="tablewrap" style={{ border: 0, marginBottom: 12 }}>
                <table style={{ minWidth: 0 }}>
                  <thead><tr><th>Operation</th><th>Env</th><th>URL</th></tr></thead>
                  <tbody>
                    {data.endpoints.length === 0 ? (
                      <tr><td colSpan={3} className="empty">No endpoints configured.</td></tr>
                    ) : data.endpoints.map((e) => (
                      <tr key={e.id}>
                        <td className="mono" style={{ fontSize: 11 }}>{e.operation}</td>
                        <td><Badge tone={e.environment === 'PRODUCTION' ? 'go' : 'warn'}>{e.environment.slice(0, 4).toLowerCase()}</Badge></td>
                        <td className="mono" style={{ fontSize: 11 }}>{e.method} {e.base_url}{e.path}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {can('courier_credential.write') ? (
                <form onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/admin/carriers/${id}/endpoints`, { method: 'POST', body: { ...ep, requestMap: parseJsonOrUndefined(ep.requestMap), responseMap: parseJsonOrUndefined(ep.responseMap) } })); }}>
                  <div className="row">
                    <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Operation</span>
                      <select value={ep.operation} onChange={(e) => setEp({ ...ep, operation: e.target.value })}>
                        {OPERATIONS.map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
                      </select>
                    </label>
                    <label className="f" style={{ flex: 1, minWidth: 120 }}><span>Method</span>
                      <select value={ep.method} onChange={(e) => setEp({ ...ep, method: e.target.value })}>
                        {['POST', 'GET', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="f"><span>Base URL</span>
                    <input className="mono" value={ep.baseUrl} required placeholder="https://api.carrier.com"
                      onChange={(e) => setEp({ ...ep, baseUrl: e.target.value })} />
                  </label>
                  <label className="f"><span>Path</span>
                    <input className="mono" value={ep.path} required placeholder="/v2/shipments"
                      onChange={(e) => setEp({ ...ep, path: e.target.value })} />
                  </label>
                  <label className="f"><span>Request field map (JSON, optional)</span>
                    <textarea className="mono" rows={3} value={ep.requestMap} placeholder='{ "order_no": "$.reference", "consignee.name": "$.recipient.name", "cod_amount": "$.cod_amount" }'
                      onChange={(e) => setEp({ ...ep, requestMap: e.target.value })} />
                  </label>
                  <label className="f"><span>Response field map (JSON, optional)</span>
                    <textarea className="mono" rows={3} value={ep.responseMap} placeholder='{ "awb": "data.waybill_no", "events": "data.traces", "event.code": "status_code", "event.time": "event_time" }'
                      onChange={(e) => setEp({ ...ep, responseMap: e.target.value })} />
                  </label>
                  <p className="hint" style={{ marginBottom: 10 }}>
                    {data.features?.sellerAuthorisation === false
                      ? <>This carrier has a purpose-written adapter: the request and response shapes are built in code, so only the base URL and timeout here matter.</>
                      : <>Our side offers <span className="mono">reference, service_code, weight_grams, weight_kg, pieces, cod_amount, declared_value, currency, description, notes, integration_code, sender.*, recipient.*</span> (name, phone, email, line1, line2, city, district, postal_code, country). Calls are signed Lazada-style (app_key, timestamp, sign_method=sha256, sign).</>}
                  </p>
                  <button className="btn primary" disabled={busy}>Save endpoint</button>
                </form>
              ) : null}
            </div>
          </div>
        )
      ) : null}

      {tab === 'mapping' ? (
        <>
        {can('status_mapping.manage') ? (
          <div style={{ marginBottom: 12 }}><button className="btn primary" onClick={() => setModal({ kind: 'add-mapping' })}>Add mapping</button></div>
        ) : null}
        <div className="tablewrap">
          <table>
            <thead><tr><th>Carrier code</th><th>Text pattern</th><th>Maps to</th><th>Terminal</th><th></th></tr></thead>
            <tbody>
              {data.status_mappings.length === 0 ? (
                <tr><td colSpan={5} className="empty">
                  <strong style={{ display: 'block', color: 'var(--ink)' }}>No mappings</strong>
                  Unrecognised carrier statuses will land in the unmapped inbox rather than breaking tracking.
                </td></tr>
              ) : data.status_mappings.map((m) => (
                <tr key={m.id}>
                  <td className="mono">{m.raw_code ?? '—'}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{m.raw_text_pattern ?? '—'}</td>
                  <td><Badge tone="info">{m.internal_status}</Badge></td>
                  <td>{m.is_terminal ? <Badge tone="go">yes</Badge> : '—'}</td>
                  <td>{can('status_mapping.manage') ? (
                    <RowActions>
                      <button className="btn sm danger" onClick={() => run(() => api(`/v1/admin/status-mappings/${m.id}`, { method: 'DELETE' }))}>Remove</button>
                    </RowActions>
                  ) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      ) : null}

      {tab === 'logs' ? (
        <p className="hint">
          <Link to={`/admin/api-logs?courier_id=${id}`}>Open the API log for this carrier →</Link>
        </p>
      ) : null}

      <FormModal
        open={modal?.kind === 'edit-carrier'}
        title="Edit carrier"
        fields={[
          { name: 'name', label: 'Name', required: true, half: true },
          { name: 'priority', label: 'Priority', type: 'number', half: true, hint: 'Lower wins when routing by priority' },
          { name: 'contactName', label: 'Contact name', half: true },
          { name: 'contactPhone', label: 'Contact phone', half: true },
          { name: 'contactEmail', label: 'Contact email' },
          { name: 'trackingUrlTemplate', label: 'Public tracking URL template', hint: 'Use {awb} where the waybill goes' },
          { name: 'integrationType', label: 'Integration', type: 'select', half: true, options: [{ value: 'MANUAL', label: 'Manual — booked by an operator' }, { value: 'API', label: 'API — booked automatically' }] },
          { name: 'environment', label: 'Environment', type: 'select', half: true, options: [{ value: 'SANDBOX', label: 'Sandbox — test credentials' }, { value: 'PRODUCTION', label: 'Production — live bookings' }], hint: 'Which credentials and endpoints are used' },
          { name: 'discloseToCustomer', label: 'Name this carrier to customers', type: 'checkbox' },
          { name: 'requireAwbForLabel', label: 'Hold the seller’s label until their waybill is recorded', type: 'checkbox', hint: 'On for any carrier that issues its own waybill — a label printed before it exists cannot be scanned at their hub' },
          { name: 'isDefault', label: 'Make default carrier', type: 'checkbox' },
        ]}
        initial={{
          name: data.name, priority: data.priority, contactName: data.contact.name, contactPhone: data.contact.phone,
          contactEmail: data.contact.email, trackingUrlTemplate: data.tracking_url_template,
          discloseToCustomer: data.disclose_to_customer, requireAwbForLabel: data.require_awb_for_label, isDefault: data.is_default,
          integrationType: data.integration_type, environment: data.environment,
        }}
        endpoint={`/v1/admin/carriers/${id}`} method="PATCH"
        transform={(v) => ({
          name: v.name, priority: v.priority ? Number(v.priority) : undefined,
          contactName: v.contactName || undefined, contactPhone: v.contactPhone || undefined,
          contactEmail: v.contactEmail || undefined, trackingUrlTemplate: v.trackingUrlTemplate || undefined,
          discloseToCustomer: v.discloseToCustomer === 'true', requireAwbForLabel: v.requireAwbForLabel === 'true', isDefault: v.isDefault === 'true',
          integrationType: v.integrationType || undefined, environment: v.environment || undefined,
        })}
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={modal?.kind === 'add-service' || modal?.kind === 'edit-service'}
        title={modal?.kind === 'edit-service' ? `Edit ${modal.service.name}` : 'Add service'}
        fields={[
          ...(modal?.kind === 'add-service' ? [{ name: 'code', label: 'Code', required: true, half: true, placeholder: 'EXP', hint: 'Permanent' } as const] : []),
          { name: 'name', label: 'Name', required: true, half: true, placeholder: 'Express' },
          { name: 'scope', label: 'Scope', type: 'select', required: true, half: true,
            options: [{ value: 'DOMESTIC', label: 'Domestic' }, { value: 'INTERNATIONAL', label: 'International' }] },
          { name: 'transitMinHours', label: 'Transit min (hours)', type: 'number', required: true, half: true, min: 1 },
          { name: 'transitMaxHours', label: 'Transit max (hours)', type: 'number', required: true, half: true, min: 1 },
          { name: 'maxWeightGrams', label: 'Max weight (grams)', type: 'number', half: true },
          { name: 'supportsCod', label: 'Supports cash on delivery', type: 'checkbox' },
          { name: 'isActive', label: 'Active', type: 'checkbox' },
        ]}
        initial={modal?.kind === 'edit-service' ? {
          name: modal.service.name, scope: modal.service.scope,
          transitMinHours: modal.service.transit_min_hours, transitMaxHours: modal.service.transit_max_hours,
          maxWeightGrams: modal.service.max_weight_grams, supportsCod: modal.service.supports_cod, isActive: modal.service.is_active,
        } : { scope: 'DOMESTIC', supportsCod: true, isActive: true, maxWeightGrams: 30000 }}
        endpoint={modal?.kind === 'edit-service' ? `/v1/admin/carrier-services/${modal.service.id}` : `/v1/admin/carriers/${id}/services`}
        method={modal?.kind === 'edit-service' ? 'PATCH' : 'POST'}
        transform={(v) => ({
          code: v.code || undefined, name: v.name, scope: v.scope,
          transitMinHours: Number(v.transitMinHours), transitMaxHours: Number(v.transitMaxHours),
          maxWeightGrams: v.maxWeightGrams ? Number(v.maxWeightGrams) : undefined,
          supportsCod: v.supportsCod === 'true', isActive: v.isActive === 'true',
        })}
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={modal?.kind === 'add-zone'}
        title="Add carrier zone"
        description="A carrier's own map of the country. Assign cities to it afterwards."
        fields={[
          { name: 'code', label: 'Code', required: true, half: true, placeholder: 'Z1' },
          { name: 'name', label: 'Name', required: true, half: true, placeholder: 'Western Province' },
        ]}
        endpoint={`/v1/admin/carriers/${id}/zones`}
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={modal?.kind === 'add-mapping'}
        title="Add status mapping"
        description="Either a carrier status code, a text pattern, or both. Codes are matched exactly; patterns can be a plain substring or /regex/i."
        fields={[
          { name: 'rawCode', label: 'Carrier status code', half: true, placeholder: 'SP' },
          { name: 'rawTextPattern', label: 'Text pattern', half: true, placeholder: '/picked/i' },
          { name: 'internalStatus', label: 'Maps to', type: 'select', required: true,
            options: ['CREATED','CONFIRMED','PICKUP_REQUESTED','PICKED_UP','PROCESSING','IN_TRANSIT','AT_HUB','OUT_FOR_DELIVERY','DELIVERY_ATTEMPTED','DELIVERED','FAILED','CANCELLED','RETURN_REQUESTED','RETURNING','RETURNED'].map((v) => ({ value: v, label: v })) },
        ]}
        endpoint={`/v1/admin/carriers/${id}/status-mappings`}
        transform={(v) => ({ rawCode: v.rawCode || undefined, rawTextPattern: v.rawTextPattern || undefined, internalStatus: v.internalStatus })}
        onClose={() => setModal(null)} onSaved={reload}
      />

      {modal?.kind === 'zone-cities' ? (
        <div className="modal-bg" onClick={() => setModal(null)} role="dialog" aria-modal="true">
          <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <h3>Cities in {modal.zone.code} · {modal.zone.name}</h3>
            <p className="desc">A city belongs to one zone per carrier. Ticking it here moves it out of any other zone of this carrier.</p>
            <div style={{ maxHeight: 380, overflowY: 'auto', border: '1px solid var(--rule)', borderRadius: 6, padding: 8 }}>
              <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: 4 }}>
                {allCities.map((c) => {
                  const cid = Number(c.value); const on = zoneCitySel.has(cid);
                  return (
                    <label key={c.value} className="row" style={{ gap: 7, fontSize: 13, padding: '4px 6px', borderRadius: 4, background: on ? 'var(--pine-soft)' : undefined, cursor: 'pointer' }}>
                      <input type="checkbox" checked={on} onChange={() => {
                        const n = new Set(zoneCitySel); if (on) n.delete(cid); else n.add(cid); setZoneCitySel(n);
                      }} />
                      {c.label}
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="foot">
              <span className="hint" style={{ marginRight: 'auto' }}>{zoneCitySel.size} selected</span>
              <button className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={async () => {
                const zone = modal.zone; setModal(null);
                const saved = await run(() => api(`/v1/admin/carrier-zones/${zone.id}/cities`, { method: 'PATCH', body: { cityIds: [...zoneCitySel] } }));
                if (saved !== false) toast.ok('Zone updated', `${zoneCitySel.size} cities in ${zone.code}`);
              }}>Save cities</button>
            </div>
          </div>
        </div>
      ) : null}

      <Confirm
        open={archiving}
        danger
        title={`Archive ${data.name}?`}
        body="Archiving stops the carrier being quoted or booked. It is refused while parcels are still in transit with them — disable instead, which stops new bookings without abandoning parcels in flight."
        confirmWord={data.slug}
        onCancel={() => setArchiving(false)}
        onConfirm={() => { setArchiving(false); void run(() => api(`/v1/admin/carriers/${id}`, { method: 'DELETE' })); }}
      />
    </Page>
  );
}

// ═══ Services list, API logs, health, webhooks, mapping ═════════════════

export function CarrierServices() {
  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'courier', header: 'Carrier', render: (r) => String(r.courier) },
    { key: 'name', header: 'Service', render: (r) => <><strong>{r.name}</strong><div className="hint mono">{r.code}</div></> },
    { key: 'scope', header: 'Scope', render: (r) => <Badge tone={r.scope === 'INTERNATIONAL' ? 'info' : ''}>{human(String(r.scope))}</Badge> },
    { key: 'transit', header: 'Transit', render: (r) => String(r.transit) },
    { key: 'cod', header: 'COD', render: (r) => (r.supports_cod ? <Badge tone="go">yes</Badge> : <Badge>no</Badge>) },
    { key: 'weight', header: 'Max weight', numeric: true, render: (r) => `${Number(r.max_weight_grams) / 1000} kg` },
    { key: 'shipments', header: 'Shipments', numeric: true, render: (r) => r.shipments },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.is_active ? 'go' : ''}>{r.is_active ? 'active' : 'inactive'}</Badge> },
  ];
  return (
    <DataPage
      title="Carrier services"
      description="Every service across every carrier. A service is what actually gets quoted — a carrier with no active service cannot appear in a price comparison."
      endpoint="/v1/admin/carrier-services"
      columns={columns}
      rowKey={(r) => String(r.id)}
      searchPlaceholder="Service name"
      emptyTitle="No services"
      emptyHint="Add services from a carrier's detail page."
    />
  );
}

export function ApiLogs() {
  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'at', header: 'When', width: 150, render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.at))}</span> },
    { key: 'courier', header: 'Carrier', render: (r) => String(r.courier) },
    { key: 'op', header: 'Operation', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.operation}</span> },
    { key: 'status', header: 'Result', render: (r) => (r.success ? <Badge tone="go">{String(r.http_status ?? 'ok')}</Badge> : <Badge tone="bad">{String(r.http_status ?? 'failed')}</Badge>) },
    { key: 'ms', header: 'Time', numeric: true, render: (r) => (r.latency_ms ? `${r.latency_ms} ms` : '—') },
    { key: 'err', header: 'Error', render: (r) => <span className="hint">{r.error_message || r.error_code || '—'}</span> },
    { key: 'trace', header: 'Trace', render: (r) => <span className="mono hint" style={{ fontSize: 10 }}>{String(r.trace_id ?? '—').slice(0, 8)}</span> },
  ];
  return (
    <DataPage
      title="API logs"
      description="Every request made to a carrier, with the trace id that links it back to the seller action that caused it. Credentials are redacted before anything is written here."
      endpoint="/v1/admin/api-logs"
      columns={columns}
      rowKey={(r) => String(r.id)}
      filters={[
        { key: 'success', label: 'All results', options: [{ value: 'false', label: 'Failures only' }, { value: 'true', label: 'Successes only' }] },
        { key: 'operation', label: 'Any operation', options: OPERATIONS.map((o) => ({ value: o, label: human(o) })) },
      ]}
      emptyTitle="No API calls logged"
      emptyHint="Calls appear once an API carrier is configured and used."
    />
  );
}

interface Health {
  courier_id: number; name: string; integration_type: string; status: string;
  success_rate: number | null; avg_response_ms: number | null;
  requests_24h: number; failures_24h: number;
  last_success_at: string | null; last_failure_at: string | null;
  breaker_state: string; detail: string | null;
}

const HEALTH_TONE: Record<string, string> = {
  HEALTHY: 'go', WARNING: 'warn', CRITICAL: 'bad', OFFLINE: 'bad', NO_TRAFFIC: '',
};

interface Readiness {
  carriers: {
    courier_id: number; courier: string; slug: string;
    integration_type: string; environment: string;
    is_active: boolean; is_default: boolean; shipments: number;
    services: number; active_services: number; zones: number;
    serviceable_lanes: number; pricing_rules: number;
    status: 'READY' | 'NEEDS_ATTENTION' | 'CANNOT_SHIP';
    problems: { severity: 'blocking' | 'warning'; code: string; detail: string; fix: string }[];
  }[];
  summary: { total: number; ready: number; needs_attention: number; cannot_ship: number };
}

/**
 * Whether each delivery company we have added can actually take a parcel.
 *
 * Carrier health answers "is their API up". This answers the question before
 * it: a partner can be added, appear in every list, and still be incapable of
 * carrying anything — no serviceable lanes, no rate for its services,
 * credentials loaded against the wrong environment. Every finding says what it
 * stops and how to fix it, because "misconfigured" is not actionable.
 */
interface Authorisation {
  courier: string; environment: string;
  app_key_stored: boolean; app_secret_stored: boolean;
  state: 'NEVER_AUTHORISED' | 'EXPIRED' | 'EXPIRED_RENEWABLE' | 'ACTIVE';
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  seller: { account: string | null; seller_id: string | null; short_code: string | null; country: string | null } | null;
  authorise_url: string | null;
  hint: string;
}

const AUTH_STATE: Record<Authorisation['state'], { tone: string; label: string; says: string }> = {
  ACTIVE: { tone: 'go', label: 'authorised', says: 'The merchant has authorised us. The token renews itself from here on.' },
  EXPIRED_RENEWABLE: { tone: 'warn', label: 'token lapsed', says: 'The access token has expired but the refresh token has not — the next carrier call renews it automatically.' },
  EXPIRED: { tone: 'bad', label: 'authorisation expired', says: 'Both tokens have expired. The merchant has to sign in and authorise again.' },
  NEVER_AUTHORISED: { tone: 'bad', label: 'not authorised', says: 'An app key alone is not enough: the APIs that move a parcel are scoped to a seller, and without their authorisation every call is refused as “InsufficientPermission”.' },
};

/**
 * Seller authorisation, for carriers whose API is OAuth-scoped.
 *
 * Two steps, done once: send the merchant to the carrier's login, then paste
 * back the code the callback URL carries. Everything after that — including
 * renewing a token that expires in days — happens without anyone here.
 */
function SellerAuthorisation({ courierId }: { courierId: string }) {
  const { can } = useAuth();
  // This site's own callback page is the sensible default — it is what would
  // be registered on the carrier's console — but it stays editable, because
  // the console is the authority and a mismatch is refused outright.
  const [redirectUri, setRedirectUri] = useState(`${window.location.origin}/callback`);
  const { data, error, reload } = useResource<Authorisation>(
    `/v1/admin/carriers/${courierId}/authorisation${redirectUri ? `?redirectUri=${encodeURIComponent(redirectUri)}` : ''}`,
    [courierId, redirectUri],
  );
  const [code, setCode] = useState('');
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ renews_itself?: boolean } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error || !data || !data.app_key_stored) return null;
  const state = AUTH_STATE[data.state];

  const submit = async (body: Record<string, string>) => {
    setBusy(true); setActionError(null);
    try {
      setResult(await api(`/v1/admin/carriers/${courierId}/authorisation`, { method: 'POST', body }));
      setCode(''); setPasted(''); reload();
    } catch (err) { setActionError(err); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
      <div className="spread">
        <h3 style={{ margin: 0, fontSize: 14 }}>Seller authorisation</h3>
        <Badge tone={state.tone}>{state.label}</Badge>
      </div>
      <p className="hint" style={{ marginTop: 6 }}>{state.says}</p>

      {data.seller ? (
        <p className="hint" style={{ marginTop: 6 }}>
          Bound to <strong>{data.seller.account}</strong>
          {data.seller.short_code ? <span className="mono"> · {data.seller.short_code}</span> : null}
          {data.access_token_expires_at ? <> · token until {when(data.access_token_expires_at)}</> : null}
          {data.refresh_token_expires_at ? <> · re-authorise by {when(data.refresh_token_expires_at)}</> : null}
        </p>
      ) : null}

      {can('courier_credential.write') ? (
        <>
          <label className="f" style={{ marginTop: 10 }}><span>Callback URL registered on the app console</span>
            <input className="mono" value={redirectUri} placeholder="https://…" onChange={(e) => setRedirectUri(e.target.value)} />
            <div className="hint">Must match the console entry character for character, or the carrier refuses the request.
              The merchant lands back on that page, which stores the code for you.</div>
          </label>
          {data.authorise_url ? (
            <a className="btn" href={data.authorise_url} target="_blank" rel="noreferrer">Open the merchant sign-in →</a>
          ) : <p className="hint">{data.hint}</p>}

          <form onSubmit={(e) => { e.preventDefault(); void submit({ code: code.trim() }); }} style={{ marginTop: 12 }}>
            <label className="f"><span>Code from the callback address bar</span>
              <input className="mono" value={code} placeholder="0_105569_…" onChange={(e) => setCode(e.target.value)} />
              <div className="hint">A code is single-use and short-lived — if it fails, sign in again for a fresh one.</div>
            </label>
            {actionError ? <ErrorNote error={actionError} /> : null}
            {result ? (
              <div className="note" style={{ marginBottom: 10 }}>
                <strong>Authorised.</strong>
                <div className="hint" style={{ marginTop: 3 }}>
                  {result.renews_itself
                    ? 'The token renews itself from here on.'
                    : 'This token cannot renew itself — it will need replacing when it expires. Do the full flow above when you can.'}
                </div>
              </div>
            ) : null}
            <button className="btn primary" disabled={busy || code.trim().length < 4}>{busy ? <Spinner /> : 'Store authorisation'}</button>
          </form>

          <details style={{ marginTop: 14 }}>
            <summary className="hint" style={{ cursor: 'pointer' }}>Or paste a token from the carrier's API Explorer</summary>
            <p className="hint" style={{ marginTop: 8 }}>
              The Daraz console's API Explorer hands out an access token with a “Get Token” button, which is
              the quickest way to prove a call works before the callback round-trip is set up. It comes with
              no refresh token, so it stops working after a few days and someone has to come back and paste
              another. Use it to test, not to run on.
            </p>
            <form onSubmit={(e) => { e.preventDefault(); void submit({ accessToken: pasted.trim() }); }}>
              <label className="f"><span>Access token</span>
                <input className="mono" type="password" value={pasted} autoComplete="off" onChange={(e) => setPasted(e.target.value)} />
              </label>
              <button className="btn" disabled={busy || pasted.trim().length < 8}>{busy ? <Spinner /> : 'Store this token'}</button>
            </form>
          </details>
        </>
      ) : null}
    </div>
  );
}

interface AccountLinkAttempt {
  at: string; ok: boolean; code: string | null; message: string; trace_id: string | null;
  crm_id: string | null; external_seller_id: string | null; platform_name: string;
}
interface AccountLink {
  courier: string; supported: boolean;
  crm_id?: string | null; external_seller_id?: string | null; platform_name?: string;
  last_attempt?: AccountLinkAttempt | null;
}

/**
 * Our account at the delivery company, and the link to it.
 *
 * The carrier bills and collects under its own customer number. Its API knows
 * us by a different pair of values, so the two have to be tied together once —
 * with a code generated on the carrier's website, which is what proves the
 * account's owner asked for it.
 */
function CarrierAccountLink({ courierId }: { courierId: string }) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<AccountLink>(`/v1/admin/carriers/${courierId}/account-link`, [courierId]);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error || !data || !data.supported) return null;
  const last = data.last_attempt ?? null;
  // A link made under other values says nothing about the ones in use now.
  const current = last != null && last.external_seller_id === data.external_seller_id && last.platform_name === data.platform_name;
  const linked = current && last!.ok;

  const submit = async () => {
    setBusy(true); setActionError(null);
    try {
      await api(`/v1/admin/carriers/${courierId}/account-link`, { method: 'POST', body: { otp: otp.trim() } });
      setOtp(''); reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
      <div className="spread">
        <h3 style={{ margin: 0, fontSize: 14 }}>Carrier account</h3>
        <Badge tone={linked ? 'go' : current ? 'bad' : 'warn'}>{linked ? 'linked' : current ? 'link refused' : 'not linked yet'}</Badge>
      </div>
      <p className="hint" style={{ marginTop: 6 }}>
        Parcels are billed and collected under our customer account at the carrier. Their API knows us
        as a seller id and a platform name instead, so the two are tied together once, with a one-time
        code from their logistics website.
      </p>

      <div className="tablewrap" style={{ border: 0, marginTop: 10 }}>
        <table style={{ minWidth: 0 }}>
          <tbody>
            <tr><td>Customer account (CRM ID)</td><td className="mono">{data.crm_id ?? <span className="hint">not set — Settings → carriers.dex.crmId</span>}</td></tr>
            <tr><td>External seller id</td><td className="mono">{data.external_seller_id ?? <span className="hint">not set</span>}</td></tr>
            <tr><td>Platform name</td><td className="mono">{data.platform_name}</td></tr>
          </tbody>
        </table>
      </div>

      {last ? (
        <div className="note" style={{ margin: '10px 0' }}>
          <strong>{last.ok ? 'Linked' : 'Refused'}</strong> · {when(last.at)}
          <div className="hint" style={{ marginTop: 3 }}>
            {last.message}{last.code && !last.ok ? <span className="mono"> · {last.code}</span> : null}
          </div>
          {last.trace_id ? <div className="hint mono" style={{ marginTop: 3 }}>trace {last.trace_id}</div> : null}
          {!current ? <div className="hint" style={{ marginTop: 3 }}>Made as {last.external_seller_id} / {last.platform_name}, which is no longer what we send.</div> : null}
        </div>
      ) : null}

      {can('courier_credential.write') ? (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} style={{ marginTop: 10 }}>
          <label className="f"><span>Bundle code from the carrier's logistics website</span>
            <input className="mono" value={otp} autoComplete="off" onChange={(e) => setOtp(e.target.value)} />
            <div className="hint">Generated while signed in to the customer account above. It works once — after a refusal, generate a new one.</div>
          </label>
          {actionError ? <ErrorNote error={actionError} /> : null}
          <button className="btn primary" disabled={busy || otp.trim().length < 4 || !data.external_seller_id}>{busy ? <Spinner /> : 'Link the account'}</button>
        </form>
      ) : null}
    </div>
  );
}

interface PriceImport {
  courier: string;
  supported: boolean;
  last?: {
    state: 'RUNNING' | 'DONE' | 'FAILED';
    startedAt: string; updatedAt: string; finishedAt: string | null;
    rateCardId: string | null;
    done: number; total: number; written: number; failed: number;
    unknownCountries: string[]; errors: string[]; message: string;
  } | null;
}

/**
 * The carrier's own prices, read into a draft rate card.
 *
 * For a carrier whose API quotes (Magnum Xpress): every destination they list
 * × every weight slab, as our cost. Nothing a customer pays changes until the
 * draft is reviewed and published on the international rates page.
 */
function CarrierPriceImport({ courierId }: { courierId: string }) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<PriceImport>(`/v1/admin/carriers/${courierId}/price-import`, [courierId]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const running = data?.last?.state === 'RUNNING';

  // The import runs in the background for minutes; follow it while it does.
  // `reload` is a new function every render, so the timer calls the latest
  // one through a ref instead of restarting on each poll.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!running) return undefined;
    const t = window.setInterval(() => reloadRef.current(), 4000);
    return () => window.clearInterval(t);
  }, [running]);

  if (error || !data || !data.supported) return null;
  const last = data.last ?? null;

  const start = async () => {
    setBusy(true); setActionError(null);
    try { await api(`/v1/admin/carriers/${courierId}/price-import`, { method: 'POST' }); reload(); }
    catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
      <div className="spread">
        <h3 style={{ margin: 0, fontSize: 14 }}>Their prices</h3>
        {last ? <Badge tone={last.state === 'DONE' && last.failed === 0 ? 'go' : last.state === 'RUNNING' ? 'warn' : 'bad'}>
          {last.state === 'RUNNING' ? `${last.done} of ${last.total || '…'}` : last.state === 'DONE' ? 'imported' : 'failed'}
        </Badge> : <Badge>not imported</Badge>}
      </div>
      <p className="hint" style={{ marginTop: 6 }}>
        Reads their price for every destination and weight slab into a <strong>draft</strong> rate card, as our cost.
        Customers see nothing new until that card is checked on{' '}
        <Link to="/admin/international-rates">International rates</Link> and published from{' '}
        <Link to="/admin/rate-cards">Rate cards</Link>. Takes a few minutes — they allow 120 calls a minute.
      </p>
      {last ? (
        <div className="hint" style={{ marginTop: 6 }}>
          <div>{last.message}</div>
          <div>started {when(last.startedAt)}{last.finishedAt ? <> · finished {when(last.finishedAt)}</> : null}</div>
          {last.unknownCountries.length ? <div>Not in our country list, skipped: {last.unknownCountries.join(', ')}</div> : null}
          {last.errors.length ? (
            <ul style={{ margin: '6px 0 0 18px', color: 'var(--rust)' }}>{last.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>
          ) : null}
        </div>
      ) : null}
      {actionError ? <div style={{ marginTop: 8 }}><ErrorNote error={actionError} /></div> : null}
      {can('pricing_rule.write') ? (
        <button className="btn" style={{ marginTop: 10 }} disabled={busy || running} onClick={() => void start()}>
          {running ? 'Importing…' : busy ? <Spinner /> : last ? 'Import their prices again' : 'Import their prices'}
        </button>
      ) : null}
    </div>
  );
}

interface Warehouses {
  courier: string;
  summary: { branches: number; registered: number; failing: number; no_address: number };
  warehouses: {
    branch_id: number; seller: string; branch: string;
    external_code: string; name: string;
    has_address: boolean; synced_at: string | null; last_error: string | null;
  }[];
}

/**
 * Our branches, as the delivery company knows them.
 *
 * A carrier that treats LEOEX as one shipper needs each collection point
 * registered before a parcel can name it — and a parcel that names none goes
 * out against the shipper's default address, which is usually the wrong
 * building. This is the list, and the button that sends it.
 */
function CarrierWarehouses({ courierId }: { courierId: string }) {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Warehouses>(`/v1/admin/carriers/${courierId}/warehouses`, [courierId]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [result, setResult] = useState<{ attempted: number; registered: number } | null>(null);

  if (error || !data) return null;
  const s = data.summary;

  const sync = async (branchIds?: number[]) => {
    setBusy(true); setActionError(null);
    try {
      setResult(await api(`/v1/admin/carriers/${courierId}/warehouses/sync`, { method: 'POST', body: branchIds ? { branchIds } : {} }));
      reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
      <div className="spread">
        <h3 style={{ margin: 0, fontSize: 14 }}>Collection points</h3>
        <Badge tone={s.registered === s.branches ? 'go' : s.failing > 0 ? 'bad' : 'warn'}>
          {s.registered} of {s.branches} registered
        </Badge>
      </div>
      <p className="hint" style={{ marginTop: 6 }}>
        Each branch has to exist on the carrier's side before a parcel can say it is leaving from
        there. A branch that is not registered still ships — against the shipper's default pickup
        address, which is usually the wrong building.
        {s.no_address > 0 ? <> <strong>{s.no_address}</strong> branch(es) have no address and cannot be registered at all.</> : null}
      </p>

      {actionError ? <ErrorNote error={actionError} /> : null}
      {result ? (
        <div className="note" style={{ margin: '10px 0' }}>
          <strong>{result.registered} of {result.attempted} registered.</strong>
          {result.registered < result.attempted ? <div className="hint" style={{ marginTop: 3 }}>The rest kept their reason in the table below.</div> : null}
        </div>
      ) : null}

      <div className="tablewrap" style={{ border: 0, marginTop: 10 }}>
        <table style={{ minWidth: 0 }}>
          <thead><tr><th>Branch</th><th>Code</th><th>State</th>{can('courier.manage') ? <th /> : null}</tr></thead>
          <tbody>
            {data.warehouses.map((w) => (
              <tr key={w.branch_id}>
                <td><strong>{w.seller}</strong><div className="hint">{w.branch}</div></td>
                <td className="mono" style={{ fontSize: 11 }}>{w.external_code}</td>
                <td>
                  {!w.has_address ? <Badge tone="bad">no address</Badge>
                    : w.synced_at ? <><Badge tone="go">registered</Badge><div className="hint">{when(w.synced_at)}</div></>
                    : w.last_error ? <><Badge tone="bad">refused</Badge><div className="hint">{w.last_error}</div></>
                    : <Badge tone="warn">not sent</Badge>}
                </td>
                {can('courier.manage') ? (
                  <td><button className="btn sm" disabled={busy || !w.has_address} onClick={() => void sync([w.branch_id])}>Send</button></td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {can('courier.manage') ? (
        <button className="btn primary" style={{ marginTop: 12 }} disabled={busy} onClick={() => void sync()}>
          {busy ? <Spinner /> : 'Send every branch'}
        </button>
      ) : null}
    </div>
  );
}

export function CarrierReadiness() {
  const { data, error } = useResource<Readiness>('/v1/admin/carrier-readiness');
  if (error) return <Page title="Delivery company setup check"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Delivery company setup check"
      description={<>A company that is added is not the same as a company that can ship. This lists what each
        partner is still missing, and what that missing piece actually stops.</>}>
      {!data ? <Spinner /> : (
        <>
          <div className="grid g4" style={{ marginBottom: 16 }}>
            <div className="stat"><div className="k">Companies</div><div className="v">{data.summary.total}</div></div>
            <div className="stat h-pine"><div className="k">Ready</div><div className="v">{data.summary.ready}</div><div className="s">can take a parcel today</div></div>
            <div className="stat"><div className="k">Needs attention</div><div className="v">{data.summary.needs_attention}</div><div className="s">works, but something will bite</div></div>
            <div className={`stat ${data.summary.cannot_ship > 0 ? 'alert' : ''}`}><div className="k">Cannot ship</div><div className="v">{data.summary.cannot_ship}</div><div className="s">missing something essential</div></div>
          </div>

          {data.carriers.map((c) => (
            <div className="card" key={c.courier_id} style={{ marginBottom: 14 }}>
              <div className="spread">
                <div>
                  <h3 style={{ margin: 0 }}>{c.courier}</h3>
                  <div className="hint mono" style={{ fontSize: 11 }}>
                    {c.slug} · {human(c.integration_type, 'integration')} · {human(c.environment)}
                    {c.is_default ? ' · default' : ''} · {c.shipments} parcel(s) so far
                  </div>
                </div>
                <Badge tone={c.status === 'READY' ? 'go' : c.status === 'CANNOT_SHIP' ? 'bad' : 'warn'}>
                  {human(c.status)}
                </Badge>
              </div>

              <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                <Badge tone={c.active_services > 0 ? '' : 'bad'} plain>{c.active_services}/{c.services} active service(s)</Badge>
                <Badge tone={c.zones > 0 ? '' : 'bad'} plain>{c.zones} zone(s)</Badge>
                <Badge tone={c.serviceable_lanes > 0 ? '' : 'bad'} plain>{c.serviceable_lanes} serviceable lane(s)</Badge>
                <Badge tone={c.pricing_rules > 0 ? '' : 'bad'} plain>{c.pricing_rules} rate row(s)</Badge>
              </div>

              {c.problems.length === 0 ? (
                <p className="hint" style={{ marginTop: 12 }}>Nothing outstanding — this company can be quoted, booked and priced.</p>
              ) : (
                <div className="tablewrap" style={{ marginTop: 12 }}><table>
                  <thead><tr><th style={{ width: 110 }}>Severity</th><th>What is wrong</th><th>How to fix it</th></tr></thead>
                  <tbody>{c.problems.map((pr) => (
                    <tr key={pr.code}>
                      <td><Badge tone={pr.severity === 'blocking' ? 'bad' : 'warn'}>{pr.severity}</Badge></td>
                      <td>{pr.detail}<div className="hint mono" style={{ fontSize: 10.5 }}>{pr.code}</div></td>
                      <td className="hint">{pr.fix}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
          ))}
        </>
      )}
    </Page>
  );
}

export function CarrierHealth() {
  const { data, error, loading, reload } = useResource<Health[]>('/v1/admin/carrier-health');
  if (error) return <Page title="Carrier health"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Carrier health" actions={<button className="btn" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button>}>
      <p className="hint" style={{ marginTop: -6, marginBottom: 14, maxWidth: '80ch' }}>
        Last 24 hours. A manual carrier's health is its booking queue, not an API — reporting it as
        healthy because there is nothing to call would hide a backlog.
      </p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Carrier</th><th>Status</th><th>Success rate</th><th>Avg response</th>
              <th>Requests</th><th>Failures</th><th>Last success</th><th>Last failure</th></tr>
          </thead>
          <tbody>
            {!data ? (
              <tr><td colSpan={8} className="empty">Loading…</td></tr>
            ) : data.map((h) => (
              <tr key={h.courier_id}>
                <td><strong>{h.name}</strong><div className="hint">{h.integration_type}</div></td>
                <td>
                  <Badge tone={HEALTH_TONE[h.status] ?? ''}>{human(h.status)}</Badge>
                  {h.detail ? <div className="hint" style={{ marginTop: 3 }}>{h.detail}</div> : null}
                </td>
                <td className="num">{h.success_rate != null ? `${h.success_rate}%` : '—'}</td>
                <td className="num">{h.avg_response_ms != null ? `${h.avg_response_ms} ms` : '—'}</td>
                <td className="num">{h.requests_24h}</td>
                <td className="num">{h.failures_24h > 0 ? <span style={{ color: 'var(--rust)' }}>{h.failures_24h}</span> : 0}</td>
                <td className="mono" style={{ fontSize: 12 }}>{when(h.last_success_at)}</td>
                <td className="mono" style={{ fontSize: 12 }}>{when(h.last_failure_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}

interface Webhook {
  courier_id: number; courier: string; url: string; is_active: boolean;
  events_total: number; last_received_at: string | null; last_processed_at: string | null;
  signature_failures: number; unmapped_events: number; status: string;
}

export function Webhooks() {
  const { data, error, loading, reload } = useResource<Webhook[]>('/v1/admin/webhooks');
  if (error) return <Page title="Webhooks"><ErrorNote error={error} /></Page>;

  return (
    <Page title="Webhooks" description={<>Give each carrier its URL below. Events are stored raw and acknowledged immediately, then
        processed on a queue — a carrier retrying because we were slow is how duplicates start.</>} actions={<button className="btn" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button>}>
      <div className="stack">
        {(data ?? []).map((w) => (
          <div className="card" key={w.courier_id}>
            <div className="spread">
              <div>
                <div className="row" style={{ gap: 8 }}>
                  <strong>{w.courier}</strong>
                  <Badge tone={w.status === 'RECEIVING' ? 'go' : w.status === 'SIGNATURE_FAILING' ? 'bad' : w.status === 'DISABLED' ? '' : 'warn'}>
                    {human(w.status)}
                  </Badge>
                </div>
                <code style={{ display: 'inline-block', marginTop: 8, fontSize: 12 }}>{w.url}</code>
              </div>
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(w.url)}>Copy URL</button>
            </div>
            <div className="grid g4" style={{ marginTop: 12 }}>
              <div className="stat"><div className="k">Events</div><div className="v sm">{w.events_total}</div></div>
              <div className="stat"><div className="k">Last received</div><div className="v sm" style={{ fontSize: 13 }}>{when(w.last_received_at)}</div></div>
              <div className={`stat ${w.signature_failures > 0 ? 'alert' : ''}`}><div className="k">Signature failures</div><div className="v sm">{w.signature_failures}</div></div>
              <div className={`stat ${w.unmapped_events > 0 ? 'alert' : ''}`}><div className="k">Unmapped</div><div className="v sm">{w.unmapped_events}</div></div>
            </div>
            {w.signature_failures > 0 ? (
              <div className="note bad" style={{ marginTop: 12 }}>
                <strong>Signature verification is failing.</strong>
                <div className="hint" style={{ marginTop: 3 }}>
                  Usually the carrier rotated its secret without telling us. The events are still
                  stored and can be replayed once the secret is corrected.
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </Page>
  );
}

interface Mapping {
  statuses: string[];
  mappings: { id: string; courier_id: number | null; courier: string; raw_code: string | null; raw_text_pattern: string | null; internal_status: string; is_terminal: boolean; priority: number }[];
  unmapped: { id: string; courier_id: number; courier: string; awb: string | null; payload: unknown; received_at: string }[];
}

export function StatusMapping() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Mapping>('/v1/admin/status-mappings');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error) return <Page title="Status mapping"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Status mapping"><Spinner /></Page>;

  const mapUnmapped = async (courierId: number, rawCode: string, status: string) => {
    setBusy(true); setActionError(null);
    try {
      await api(`/v1/admin/carriers/${courierId}/status-mappings`, {
        method: 'POST', body: { rawCode, internalStatus: status },
      });
      reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="Status mapping" description={<>Carriers describe the same event in incompatible words — "Shipment picked", "Collected",
        "3". All of them resolve to one of our statuses. An unrecognised status never breaks
        tracking; it lands below for one-click mapping, then applies retroactively.</>}>

      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      {data.unmapped.length > 0 ? (
        <div className="card" style={{ marginBottom: 18, borderColor: 'var(--amber)' }}>
          <h3>Unmapped events · {data.unmapped.length}</h3>
          <p className="hint" style={{ marginBottom: 12 }}>
            A carrier sent a status we do not recognise. Map it and every stored event matching it
            is reprocessed.
          </p>
          <div className="tablewrap" style={{ border: 0 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>Carrier</th><th>AWB</th><th>Payload</th><th>Received</th><th>Map to</th></tr></thead>
              <tbody>
                {data.unmapped.map((u) => {
                  const raw = (u.payload as Record<string, string>) ?? {};
                  const code = raw.status ?? raw.code ?? raw.event ?? '';
                  return (
                    <tr key={u.id}>
                      <td>{u.courier}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{u.awb ?? '—'}</td>
                      <td className="mono" style={{ fontSize: 11, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {JSON.stringify(u.payload).slice(0, 90)}
                      </td>
                      <td className="mono" style={{ fontSize: 11 }}>{when(u.received_at)}</td>
                      <td>
                        {can('status_mapping.manage') && code ? (
                          <select disabled={busy} defaultValue=""
                            onChange={(e) => e.target.value && mapUnmapped(u.courier_id, code, e.target.value)}>
                            <option value="">Choose status…</option>
                            {data.statuses.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        ) : <span className="hint">no code in payload</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="note" style={{ marginBottom: 18 }}>
          <strong>No unmapped events.</strong>
          <div className="hint" style={{ marginTop: 3 }}>Every carrier status received so far is understood.</div>
        </div>
      )}

      <div className="tablewrap">
        <table>
          <thead><tr><th>Carrier</th><th>Carrier code</th><th>Text pattern</th><th>Maps to</th><th>Terminal</th><th>Priority</th></tr></thead>
          <tbody>
            {data.mappings.length === 0 ? (
              <tr><td colSpan={6} className="empty">No mappings configured yet.</td></tr>
            ) : data.mappings.map((m) => (
              <tr key={m.id}>
                <td>{m.courier}</td>
                <td className="mono">{m.raw_code ?? '—'}</td>
                <td className="mono" style={{ fontSize: 11 }}>{m.raw_text_pattern ?? '—'}</td>
                <td><Badge tone="info">{m.internal_status}</Badge></td>
                <td>{m.is_terminal ? <Badge tone="go">yes</Badge> : '—'}</td>
                <td className="num">{m.priority}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
