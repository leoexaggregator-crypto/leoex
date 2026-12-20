import { createHmac } from 'node:crypto';
import {
  CarrierError,
  type AdapterContext, type CarrierAdapter, type CarrierCapabilities,
  type CodStatusResult, type CreateShipmentRequest, type CreateShipmentResult,
  type PickupRequestInput, type PickupResult, type RateQuote, type RateRequest,
  type RawTrackingEvent,
} from '../adapter.contract.js';
import { applyRequestMap, applyResponseMap, getPath } from '../field-map.js';
import { UnsafeUrlError, assertSafeOutboundUrl } from '../../../common/url-guard.js';

/**
 * Lazada Open Platform protocol adapter — Daraz Express (DEX) / Daraz Logistics.
 *
 * DEX's merchant OMS (oms-logistics.dex.lk) runs on the Lazada seller-center
 * stack, and its partner APIs use the Lazada Open Platform request format:
 * every call carries `app_key`, `timestamp`, `sign_method=sha256`, an
 * optional `access_token`, and `sign` = HMAC-SHA256(app_secret, api_path +
 * every parameter sorted by name and concatenated) in upper-case hex.
 *
 * Which paths to call and how DEX names the fields is deliberately *not*
 * hard-coded: each operation is a `CourierEndpoint` row (base URL, path,
 * method) whose `requestMap` / `responseMap` translate between our canonical
 * shipment shape and DEX's. When DEX hands over its OMS-partner document the
 * integration is a configuration task, not a deployment.
 *
 * Canonical request shape offered to `requestMap` (dot paths):
 *   reference, service_code, weight_grams, weight_kg, pieces, cod_amount,
 *   cod_amount_minor, declared_value, currency, description, notes,
 *   sender.{name,phone,email,line1,line2,city,district,postal_code,country},
 *   recipient.{same}, integration_code, environment
 * Canonical response paths read via `responseMap`:
 *   awb, label_url, label_base64, error_code, error_message,
 *   events (array) with events[].{awb,code,text,time,location}
 */
export interface LazopEndpoint {
  readonly operation: string;
  readonly baseUrl: string;
  readonly path: string;
  readonly method: string;
  readonly headers?: Record<string, unknown> | null;
  readonly requestMap?: Record<string, string> | null;
  readonly responseMap?: Record<string, string> | null;
  readonly timeoutMs: number;
}

export interface LazopCredentials {
  readonly appKey: string | null;
  readonly appSecret: string | null;
  /** The merchant's DEX "integration code" — binds our bookings to their DEX account. */
  readonly integrationCode: string | null;
  readonly accessToken: string | null;
}

export interface LazopCallLog {
  readonly operation: string;
  readonly url: string;
  readonly request: unknown;
  readonly response: unknown;
  readonly httpStatus: number | null;
  readonly latencyMs: number;
  readonly success: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error' },
) => Promise<FetchResponseLike>;

/** The subset of `Response` the adapter reads; `body`/`headers` are optional so a test double can return only `text()`. */
export interface FetchResponseLike {
  readonly status: number;
  text(): Promise<string>;
  readonly body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  readonly headers?: { get(name: string): string | null };
}

/** A carrier answer larger than this is not JSON we can use; it is a memory attack or a broken proxy. */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Reads at most `max` bytes; aborts the stream and throws beyond that. */
export async function readCapped(res: FetchResponseLike, max = MAX_RESPONSE_BYTES): Promise<Buffer> {
  const tooBig = () => new CarrierError(`Response exceeds ${max} bytes`, 'UPSTREAM_ERROR', false, res.status);
  const declared = Number(res.headers?.get('content-length') ?? 0);
  if (declared > max) throw tooBig();
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > max) { await reader.cancel().catch(() => undefined); throw tooBig(); }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.text(), 'utf8');
  if (buf.byteLength > max) throw tooBig();
  return buf;
}

/** Origin and path only: the query string carries app_key, access_token and sign. */
export function urlForLog(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return url.split('?')[0] ?? url; }
}

/**
 * Daraz/Lazada Open Platform signature, step for step from their "Signature
 * algorithm" page:
 *   1. sort every parameter except `sign` by name in ASCII order;
 *   2. concatenate them as key + value, skipping an empty key or value (the
 *      official Java and C# SDKs do; the Python sample has no empties to skip);
 *   3. put the API path in front;
 *   4. HMAC-SHA256 the UTF-8 string with the app secret;
 *   5. upper-case hex.
 * Byte-array (file) parameters are never signed; this client sends none.
 */
export function lazopSign(appSecret: string, apiPath: string, params: Record<string, string>): string {
  const sorted = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== '' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    // Code-unit order, not localeCompare: for ASCII names this is the ASCII table.
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}${params[k]}`)
    .join('');
  return createHmac('sha256', Buffer.from(appSecret, 'utf8')).update(Buffer.from(`${apiPath}${sorted}`, 'utf8')).digest('hex').toUpperCase();
}

const DEFAULT_RESPONSE_MAP: Record<string, string> = {
  awb: 'data.tracking_number',
  label_url: 'data.label_url',
  label_base64: 'data.label',
  error_code: 'code',
  error_message: 'message',
  events: 'data.events',
};

export class LazopAdapter implements CarrierAdapter {
  constructor(
    readonly slug: string,
    protected readonly endpoints: readonly LazopEndpoint[],
    protected readonly credentials: LazopCredentials,
    protected readonly deps: {
      readonly fetch: FetchLike;
      readonly log: (entry: LazopCallLog) => Promise<void> | void;
      readonly now?: () => Date;
    },
  ) {}

  capabilities(): CarrierCapabilities {
    const has = (op: string) => this.endpoints.some((e) => e.operation === op);
    return {
      rate: false,                     // priced from our own rate card
      createShipment: has('CREATE_SHIPMENT'),
      pickup: has('PICKUP'),
      cancel: has('CANCEL'),
      tracking: has('TRACK'),
      label: has('LABEL'),
      cod: has('COD'),
      returns: has('RETURN'),
      webhooks: true,
      // Our reference travels as the client order id; DEX de-duplicates on it.
      idempotentCreate: true,
    };
  }

  protected endpoint(operation: string): LazopEndpoint {
    const configured = this.endpoints.find((x) => x.operation === operation);
    if (configured) return configured;
    // A carrier whose protocol is fully known can supply its own paths, so an
    // operator only has to configure the operations they want switched on.
    const built = this.defaultEndpoint(operation);
    if (built) return built;
    throw new CarrierError(`No ${operation} endpoint configured for ${this.slug}`, 'NOT_SUPPORTED', false);
  }

  /** Built-in endpoint for a protocol with fixed paths. Null here: the generic adapter knows none. */
  protected defaultEndpoint(operation: string): LazopEndpoint | null {
    // Authorisation is part of the protocol, not of any one carrier's API, so
    // it never needs a configured row — only somewhere to send it.
    if (operation === 'AUTH_TOKEN_CREATE' || operation === 'AUTH_TOKEN_REFRESH') {
      const baseUrl = this.endpoints[0]?.baseUrl;
      if (!baseUrl) return null;
      return { operation, baseUrl, path: operation === 'AUTH_TOKEN_CREATE' ? '/auth/token/create' : '/auth/token/refresh', method: 'POST', timeoutMs: this.endpoints[0]?.timeoutMs ?? 15_000 };
    }
    return null;
  }

  /**
   * A second opinion on whether a 200 with a success envelope really succeeded.
   *
   * Some carriers answer HTTP 200 with the transport-level code "0" and then
   * report the business failure inside the body. Returning null means "no
   * opinion" and leaves the transport-level verdict standing.
   */
  protected businessOutcome(_body: unknown): { ok: boolean; code: string; message: string } | null {
    return null;
  }

  /**
   * A carrier's plain-language reading of a refusal — what it means and who
   * has to act — appended to the message that is logged and thrown. Null
   * leaves the carrier's own message as it is.
   */
  protected explainRefusal(_operation: string, _body: unknown): string | null {
    return null;
  }

  /**
   * One signed call. Business parameters are flattened to strings and signed
   * together with the system parameters, exactly as the official SDKs do.
   * Nested objects are JSON-encoded as a single parameter value.
   */
  protected async call(operation: string, business: Record<string, unknown>, opts: { readonly ctx: AdapterContext; readonly path?: string; readonly omitAccessToken?: boolean }): Promise<{ body: unknown; status: number }> {
    const e = this.endpoint(operation);
    if (!this.credentials.appKey || !this.credentials.appSecret) {
      throw new CarrierError('DEX app key and secret are not configured', 'AUTH_FAILED', false);
    }
    const path = opts.path ?? e.path;
    const params: Record<string, string> = {
      app_key: this.credentials.appKey,
      timestamp: String((this.deps.now?.() ?? new Date()).getTime()),
      sign_method: 'sha256',
    };
    // The token endpoints are how a token is obtained in the first place, so
    // they are signed with the app credentials alone.
    if (this.credentials.accessToken && !opts.omitAccessToken) params.access_token = this.credentials.accessToken;
    for (const [k, v] of Object.entries(business)) {
      if (v === undefined || v === null) continue;
      const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
      // Unsigned (see lazopSign) and so not sent either: what goes on the wire
      // is exactly what was signed.
      if (text === '') continue;
      params[k] = text;
    }
    params.sign = lazopSign(this.credentials.appSecret, path, params);

    const method = (e.method || 'POST').toUpperCase();
    const encoded = new URLSearchParams(params).toString();
    const url = method === 'GET' ? `${e.baseUrl}${path}?${encoded}` : `${e.baseUrl}${path}`;
    // Never the full URL: for GET it carries the signed credentials.
    const loggedUrl = urlForLog(url);
    const loggedRequest = { ...params, sign: '[redacted]', app_key: '[redacted]', access_token: params.access_token ? '[redacted]' : undefined, ...(params.integration_code ? { integration_code: '[redacted]' } : {}), ...(params.merchant_code ? { merchant_code: '[redacted]' } : {}), ...(params.otp ? { otp: '[redacted]' } : {}) };
    const started = Date.now();
    try {
      assertSafeOutboundUrl(url);
    } catch (err) {
      const message = (err as Error).message;
      await this.deps.log({ operation, url: loggedUrl, request: loggedRequest, response: null, httpStatus: null, latencyMs: 0, success: false, errorCode: 'VALIDATION', errorMessage: `Endpoint URL rejected: ${message}` });
      throw new CarrierError(`Endpoint URL rejected: ${message}`, 'VALIDATION', false);
    }
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Trace-Id': opts.ctx.traceId };
    if (method !== 'GET') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    for (const [k, v] of Object.entries(e.headers ?? {})) if (typeof v === 'string') headers[k] = v;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), e.timeoutMs);
    let status: number | null = null;
    let text = '';
    try {
      // `redirect: 'error'`: a 3xx from the carrier must not turn a vetted URL into an unvetted one.
      const res = await this.deps.fetch(url, { method, headers, body: method === 'GET' ? undefined : encoded, signal: controller.signal, redirect: 'error' });
      status = res.status;
      text = (await readCapped(res)).toString('utf8');
    } catch (err) {
      const aborted = (err as { name?: string })?.name === 'AbortError';
      const code = err instanceof CarrierError ? err.code : aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR';
      await this.deps.log({ operation, url: loggedUrl, request: loggedRequest, response: null, httpStatus: status, latencyMs: Date.now() - started, success: false, errorCode: code, errorMessage: String((err as Error)?.message ?? err) });
      if (err instanceof CarrierError) throw err;
      throw new CarrierError(aborted ? `DEX did not answer within ${e.timeoutMs} ms` : `Could not reach DEX: ${(err as Error)?.message ?? err}`, aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR', true);
    } finally {
      clearTimeout(timer);
    }

    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* keep raw text */ }
    const map = { ...DEFAULT_RESPONSE_MAP, ...(e.responseMap ?? {}) };
    let code = String(getPath(body, map.error_code!) ?? '');
    let message = String(getPath(body, map.error_message!) ?? '');
    // Lazada convention: code "0" is success; anything else is a business error.
    let ok = status >= 200 && status < 300 && (code === '' || code === '0' || code.toLowerCase() === 'success');
    // …but a carrier can accept the envelope and refuse the request inside it.
    // Logging that as a success would leave the api-log table saying the
    // booking worked when nothing was booked.
    const business2 = ok ? this.businessOutcome(body) : null;
    if (business2 && !business2.ok) { ok = false; code = business2.code || code; message = business2.message || message; }
    const errorCode = !ok ? classify(status, code) : undefined;
    if (!ok) {
      const explained = this.explainRefusal(operation, body);
      if (explained) message = message ? `${message} ${explained}` : explained;
    }
    await this.deps.log({ operation, url: loggedUrl, request: loggedRequest, response: body, httpStatus: status, latencyMs: Date.now() - started, success: ok, errorCode, errorMessage: ok ? undefined : (message || `HTTP ${status}`) });
    if (!ok) {
      // The carrier's own `retryable` flag beats our guess when it is present:
      // it knows whether the request failed on data or on its own capacity.
      const declared = getPath(body, 'retryable');
      const retryable = typeof declared === 'boolean' ? declared
        : String(declared ?? '') === 'true' ? true
        : String(declared ?? '') === 'false' ? false
        : errorCode === 'RATE_LIMITED' || errorCode === 'UPSTREAM_ERROR' || errorCode === 'TIMEOUT';
      throw new CarrierError(message || `${this.slug} returned ${code || status}`, errorCode!, retryable, status, body);
    }
    return { body, status };
  }

  // ─── Seller authorisation ────────────────────────────────────────────────

  /**
   * The URL a seller opens to authorise us against their Daraz account.
   *
   * OAuth 2.0 "code for token": the seller logs in, Daraz redirects to the
   * application's registered callback with `?code=…`, and that code is
   * exchanged below. `redirectUri` must match the callback registered on the
   * app console exactly or Daraz refuses the request — which is why it is
   * passed in rather than guessed.
   */
  static authorizeUrl(baseUrl: string, appKey: string, redirectUri: string, state?: string): string {
    // The authorize endpoint sits at the host root, not under /rest.
    const origin = new URL(baseUrl).origin;
    const url = new URL('/oauth/authorize', origin);
    url.searchParams.set('response_type', 'code');
    // Forces a fresh login rather than reusing a browser session that may
    // belong to a different seller — the usual cause of a token bound to the
    // wrong account.
    url.searchParams.set('force_auth', 'true');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('client_id', appKey);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  }

  /** What a token exchange or refresh hands back. */
  async exchangeAuthCode(code: string, ctx: AdapterContext): Promise<LazopToken> {
    const { body } = await this.call('AUTH_TOKEN_CREATE', { code }, { ctx, path: '/auth/token/create', omitAccessToken: true });
    return readToken(body);
  }

  async refreshAccessToken(refreshToken: string, ctx: AdapterContext): Promise<LazopToken> {
    const { body } = await this.call('AUTH_TOKEN_REFRESH', { refresh_token: refreshToken }, { ctx, path: '/auth/token/refresh', omitAccessToken: true });
    return readToken(body);
  }

  async rate(_req: RateRequest, _ctx: AdapterContext): Promise<RateQuote[]> {
    throw new CarrierError('DEX rates come from our rate card', 'NOT_SUPPORTED', false);
  }

  async createShipment(req: CreateShipmentRequest, _idempotencyKey: string, ctx: AdapterContext): Promise<CreateShipmentResult> {
    const e = this.endpoint('CREATE_SHIPMENT');
    const canonical = canonicalShipment(req, this.credentials.integrationCode, ctx.environment);
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('CREATE_SHIPMENT', business, { ctx });
    const mapped = applyResponseMap(body, { ...DEFAULT_RESPONSE_MAP, ...(e.responseMap ?? {}) }) as Record<string, unknown>;
    const awb = mapped.awb != null ? String(mapped.awb) : null;
    if (!awb) {
      throw new CarrierError('DEX accepted the booking but returned no tracking number — check the response map', 'VALIDATION', false, undefined, body);
    }
    return {
      awb,
      labelUrl: mapped.label_url != null ? String(mapped.label_url) : null,
      labelBase64: mapped.label_base64 != null ? String(mapped.label_base64) : null,
      state: 'BOOKED',
      raw: body,
    };
  }

  async requestPickup(req: PickupRequestInput, ctx: AdapterContext): Promise<PickupResult> {
    const e = this.endpoint('PICKUP');
    const canonical = {
      references: req.shipmentRefs, window_from: req.windowFrom.toISOString(), window_to: req.windowTo.toISOString(),
      location: party(req.location), integration_code: this.credentials.integrationCode,
    };
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('PICKUP', business, { ctx });
    const ref = getPath(body, e.responseMap?.pickup_ref ?? 'data.pickup_id');
    return { pickupRef: ref != null ? String(ref) : null, windowFrom: req.windowFrom, windowTo: req.windowTo, state: 'CONFIRMED', raw: body };
  }

  async cancelShipment(shipmentRef: string, ctx: AdapterContext): Promise<{ cancelled: boolean; raw: unknown }> {
    const e = this.endpoint('CANCEL');
    const canonical = { awb: shipmentRef, tracking_number: shipmentRef, integration_code: this.credentials.integrationCode };
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('CANCEL', business, { ctx });
    return { cancelled: true, raw: body };
  }

  async fetchTracking(shipmentRef: string, ctx: AdapterContext): Promise<RawTrackingEvent[]> {
    const e = this.endpoint('TRACK');
    const canonical = { awb: shipmentRef, tracking_number: shipmentRef, integration_code: this.credentials.integrationCode };
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('TRACK', business, { ctx });
    const map = { ...DEFAULT_RESPONSE_MAP, ...(e.responseMap ?? {}) };
    return this.parseEvents(body, map, shipmentRef);
  }

  /** Shared by polling and webhooks: turn a DEX payload into raw events. */
  parseEvents(body: unknown, map: Record<string, string>, fallbackAwb: string | null): RawTrackingEvent[] {
    const list = getPath(body, map.events!);
    const rows = Array.isArray(list) ? list : (typeof body === 'object' && body !== null && (getPath(body, map['event.code'] ?? 'status') != null) ? [body] : []);
    const pick = (row: unknown, key: string, fallbacks: string[]) => {
      const explicit = map[`event.${key}`];
      const candidates = explicit ? [explicit, ...fallbacks] : fallbacks;
      for (const c of candidates) { const v = getPath(row, c); if (v != null && v !== '') return v; }
      return null;
    };
    return rows.map((row): RawTrackingEvent => {
      const awb = pick(row, 'awb', ['awb', 'tracking_number', 'trackingNumber', 'waybill', 'order_number']);
      const time = pick(row, 'time', ['time', 'timestamp', 'occurred_at', 'event_time', 'update_time', 'created_at']);
      // A timestamp with no zone designator is the carrier's local time
      // (Sri Lanka, +05:30) — parsing it as UTC would put every event 5½ h
      // into the future and keep delivered parcels out of settlement.
      const parseTime = (t: string): Date => (/(z|[+-]\d{2}:?\d{2})$/i.test(t.trim()) ? new Date(t) : new Date(`${t.trim().replace(' ', 'T')}+05:30`));
      const at = time == null ? new Date() : typeof time === 'number' ? new Date(time < 1e12 ? time * 1000 : time) : parseTime(String(time));
      return {
        awb: awb != null ? String(awb) : (fallbackAwb ?? ''),
        rawCode: (() => { const v = pick(row, 'code', ['status_code', 'code', 'status', 'state']); return v == null ? null : String(v); })(),
        rawText: (() => { const v = pick(row, 'text', ['status_text', 'description', 'message', 'status_name', 'status']); return v == null ? null : String(v); })(),
        occurredAt: Number.isNaN(at.getTime()) ? new Date() : at,
        locationText: (() => { const v = pick(row, 'location', ['location', 'hub', 'branch', 'city']); return v == null ? null : String(v); })(),
        payload: row,
      };
    }).filter((ev) => ev.awb);
  }

  async fetchLabel(shipmentRef: string, _format: string, ctx: AdapterContext): Promise<Buffer | null> {
    const e = this.endpoint('LABEL');
    const canonical = { awb: shipmentRef, tracking_number: shipmentRef, integration_code: this.credentials.integrationCode };
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('LABEL', business, { ctx });
    const map = { ...DEFAULT_RESPONSE_MAP, ...(e.responseMap ?? {}) };
    const b64 = getPath(body, map.label_base64!);
    if (typeof b64 === 'string' && b64.length > 0) return Buffer.from(b64, 'base64');
    const url = getPath(body, map.label_url!);
    if (typeof url === 'string' && url.startsWith('http')) return this.download(url, e.timeoutMs);
    return null;
  }

  /**
   * Fetches a file the carrier pointed us at.
   *
   * The carrier chose this URL, not us, so it gets the same scrutiny as a
   * configured endpoint: no private address, no redirect off the vetted host,
   * and the same size cap as any other response.
   */
  protected async download(url: string, timeoutMs: number): Promise<Buffer> {
    try { assertSafeOutboundUrl(url); } catch (err) {
      if (err instanceof UnsafeUrlError) throw new CarrierError(`Label URL rejected: ${err.message}`, 'VALIDATION', false, undefined, { label_url: urlForLog(url) });
      throw err;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.deps.fetch(url, { method: 'GET', headers: {}, signal: controller.signal, redirect: 'error' });
      return await readCapped(res);
    } finally { clearTimeout(timer); }
  }

  parseWebhook(_headers: Record<string, string>, body: unknown): RawTrackingEvent[] {
    const e = this.endpoints.find((x) => x.operation === 'TRACK');
    const map = { ...DEFAULT_RESPONSE_MAP, ...(e?.responseMap ?? {}) };
    // A webhook is usually one event at the top level; a batch under `events` also works.
    const events = this.parseEvents(body, map, null);
    if (events.length > 0) return events;
    return this.parseEvents({ data: { events: [body] } }, { ...map, events: 'data.events' }, null);
  }

  verifyWebhook(): boolean {
    // Verified by the webhook controller against the TRACK endpoint's signature config.
    return true;
  }

  async reportCod(): Promise<CodStatusResult | null> {
    return null;
  }

  async createReturn(shipmentRef: string, reason: string, ctx: AdapterContext): Promise<{ returnRef: string | null; raw: unknown }> {
    const e = this.endpoint('RETURN');
    const canonical = { awb: shipmentRef, tracking_number: shipmentRef, reason, integration_code: this.credentials.integrationCode };
    const business = e.requestMap ? applyRequestMap(canonical, e.requestMap) : canonical;
    const { body } = await this.call('RETURN', business, { ctx });
    const ref = getPath(body, e.responseMap?.return_ref ?? 'data.return_id');
    return { returnRef: ref != null ? String(ref) : null, raw: body };
  }

  /**
   * Connectivity probe: a signed TRACK call for a reference that cannot
   * exist. Reachability, signature acceptance and the shape of DEX's error
   * envelope are all learned from the response without booking anything.
   */
  async probe(ctx: AdapterContext): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.fetchTracking('LEOEX-PROBE-000000', ctx);
      return { ok: true, detail: 'DEX answered a signed request' };
    } catch (err) {
      if (err instanceof CarrierError) {
        if (err.code === 'NOT_FOUND' || err.code === 'VALIDATION') return { ok: true, detail: `Signature accepted; DEX replied "${err.message}" for a probe reference` };
        return { ok: false, detail: `${err.code}: ${err.message}` };
      }
      return { ok: false, detail: String((err as Error)?.message ?? err) };
    }
  }
}

function classify(status: number, code: string): CarrierError['code'] {
  const c = code.toLowerCase();
  if (status === 401 || status === 403 || /token|sign|auth|app_?key|permission|forbidden/.test(c)) return 'AUTH_FAILED';
  if (status === 429 || /limit|throttl|frequen/.test(c)) return 'RATE_LIMITED';
  if (status === 404 || /not_?found|no_?record|not_?exist/.test(c)) return 'NOT_FOUND';
  if (status >= 500 || /system|internal|timeout|busy/.test(c)) return 'UPSTREAM_ERROR';
  return 'VALIDATION';
}

function party(p: CreateShipmentRequest['sender']) {
  return {
    name: p.name, phone: p.phone, email: p.email ?? null,
    line1: p.line1, line2: p.line2 ?? null, city: p.city, district: p.district ?? null,
    postal_code: p.postalCode ?? null, country: p.countryIso2,
    latitude: p.latitude ?? null, longitude: p.longitude ?? null,
  };
}

export function canonicalShipment(req: CreateShipmentRequest, integrationCode: string | null, environment: string): Record<string, unknown> {
  const rupees = (minor: bigint) => (Number(minor) / 100).toFixed(2);
  return {
    reference: req.trackingNumber,
    service_code: req.serviceCode,
    weight_grams: req.weightGrams,
    weight_kg: (req.weightGrams / 1000).toFixed(3),
    pieces: req.pieces,
    cod_amount_minor: req.codAmountMinor.toString(),
    cod_amount: rupees(req.codAmountMinor),
    declared_value: rupees(req.declaredValueMinor),
    currency: req.currency,
    description: req.description ?? 'Parcel',
    notes: req.handlingNotes ?? null,
    sender: party(req.sender),
    recipient: party(req.recipient),
    integration_code: integrationCode,
    environment,
  };
}

/** A seller authorisation, as both token endpoints return it. */
export interface LazopToken {
  readonly accessToken: string;
  readonly expiresAt: Date;
  readonly refreshToken: string | null;
  readonly refreshExpiresAt: Date | null;
  /** Which Daraz seller this token belongs to — worth recording, because a token bound to the wrong account fails in a confusing way. */
  readonly account: string | null;
  readonly sellerId: string | null;
  readonly shortCode: string | null;
  readonly country: string | null;
}

function readToken(body: unknown): LazopToken {
  const accessToken = getPath(body, 'access_token');
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new CarrierError('The authorisation succeeded but no access token came back', 'UPSTREAM_ERROR', false, undefined, body);
  }
  const seconds = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
  const expiresIn = seconds(getPath(body, 'expires_in'));
  const refreshIn = seconds(getPath(body, 'refresh_expires_in'));
  // `user_info` on create, `country_user_info[0]` on refresh — the same facts
  // under two different names.
  const user = (getPath(body, 'user_info') ?? getPath(body, 'country_user_info[0]')) as Record<string, unknown> | undefined;
  const text = (v: unknown) => (v == null || v === '' ? null : String(v));
  return {
    accessToken,
    // A missing expiry is treated as an hour rather than as forever: a token
    // we believe is valid but is not produces AUTH_FAILED on every call.
    expiresAt: new Date(Date.now() + (expiresIn ?? 3600) * 1000),
    refreshToken: text(getPath(body, 'refresh_token')),
    refreshExpiresAt: refreshIn ? new Date(Date.now() + refreshIn * 1000) : null,
    account: text(getPath(body, 'account')),
    sellerId: text(user?.seller_id),
    shortCode: text(user?.short_code),
    country: text(getPath(body, 'country')),
  };
}
