import {
  CarrierError,
  type AdapterContext, type CarrierCapabilities, type CodStatusResult,
  type CreateShipmentRequest, type CreateShipmentResult,
  type PickupResult, type RateQuote, type RateRequest, type RawTrackingEvent,
} from '../adapter.contract.js';
import { getPath } from '../field-map.js';
import { canonicalPhone } from '../../../common/phone.js';
import { assertSafeOutboundUrl } from '../../../common/url-guard.js';
import { LazopAdapter, readCapped, urlForLog, type LazopToken } from './lazop.adapter.js';

/**
 * Magnum Xpress — international parcels, over their Partner API v1.
 *
 * A plain JSON API, nothing like the Lazada transport the base class speaks:
 * one bearer key for every branch, a `{ ok, data | error, request_id }`
 * envelope on every answer, and HMAC-SHA256 over the raw body on the webhooks
 * they push. The class extends `LazopAdapter` only so the registry can hand it
 * out like every other API carrier; every operation it supports is its own.
 *
 *   POST /orders               create the shipment → invoice number, price, tracking link
 *   GET  /orders/{order_ref}   current status and every scan
 *   GET  /quote                their price for a country and a weight
 *   GET  /countries            the destinations they price
 *   GET  /ping                 "does the key work"
 *
 * Identifiers. `order_ref` is ours (the LEOEX tracking number), unique forever
 * and what makes a retried create return the first order rather than book a
 * second. The waybill we store is their **invoice number** (`MXP…`): it exists
 * from the moment the order does, it is what their staff and their tracking
 * page know the parcel by, and every webhook carries it. The international
 * courier's own number (UPS etc.) arrives later and is only informational.
 *
 * Credentials: the API key is the stored app key; the webhook signing secret
 * they issue with it is the stored app secret, which the webhook controller
 * reads through `useAppCredentials` (see seed-magnum.ts).
 *
 * Docs: /root/magnum-xpress-partner-api-v1.html (as handed over, 2026-10-03).
 */

export const MAGNUM_BASE_URL = 'https://pos.magnumxpress.com/api/v1';
export const MAGNUM_SLUG = 'magnum-xpress';
const DEFAULT_TIMEOUT_MS = 20_000;

/** One destination Magnum prices, as `/countries` lists it. */
export interface MagnumCountry {
  readonly countryId: number;
  readonly iso2: string;
  readonly name: string;
  readonly packageTypes: readonly string[];
  readonly minWeightKg: number;
  readonly maxWeightKg: number;
}

/** Rupees with cents, as Magnum quotes them, to our minor units. */
function minorOf(amount: unknown): bigint | null {
  const n = typeof amount === 'number' ? amount : Number(String(amount ?? '').trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return BigInt(Math.round(n * 100));
}

/** `Document` for papers, `Cargo` for everything else — the two types Magnum prices. */
export function packageTypeOf(description: string | null | undefined): 'Cargo' | 'Document' {
  return /\bdoc(ument)?s?\b|papers?\b/i.test(description ?? '') ? 'Document' : 'Cargo';
}

/**
 * A Sri Lankan number in local form; anything else as typed. The receiver is
 * abroad, so their `+61…` must survive untouched — only the sender's and the
 * branch's numbers are ours to normalise.
 */
function phoneOf(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  return canonicalPhone(text) ?? text;
}

const addressLine = (...parts: (string | null | undefined)[]) => parts.map((p) => (p ?? '').trim()).filter(Boolean).join(', ');

export class MagnumXpressAdapter extends LazopAdapter {
  capabilities(): CarrierCapabilities {
    return {
      rate: true,              // /quote — used to load the rate card, never at the counter
      createShipment: true,
      pickup: false,           // the pickup block travels with each order
      cancel: false,           // no cancel call in v1 — a person phones them
      tracking: true,
      label: false,            // we print our own label; they issue none
      cod: false,              // international parcels are prepaid
      returns: false,
      webhooks: true,
      idempotentCreate: true,  // `order_ref`: a repeat returns the original order
    };
  }

  private get baseUrl(): string {
    return (this.endpoints[0]?.baseUrl ?? MAGNUM_BASE_URL).replace(/\/$/, '');
  }

  private timeoutFor(operation: string): number {
    return this.endpoints.find((e) => e.operation === operation)?.timeoutMs ?? this.endpoints[0]?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** The Lazada transport does not apply here; every call goes through `send`. */
  protected override async call(): Promise<{ body: unknown; status: number }> {
    throw new CarrierError('Magnum Xpress is not a Lazada-protocol carrier', 'NOT_SUPPORTED', false);
  }

  /**
   * One authenticated JSON call, logged with the key masked.
   *
   * `operation` is what the api-log files it under, and that column is an
   * enum: a value outside it makes the log write fail silently. So `/ping`
   * and `/countries` are filed as RATE, the operation they serve.
   */
  private async send(
    operation: 'CREATE_SHIPMENT' | 'TRACK' | 'RATE',
    method: 'GET' | 'POST',
    path: string,
    ctx: AdapterContext,
    opts: { readonly query?: Record<string, string>; readonly body?: unknown } = {},
  ): Promise<{ data: unknown; status: number; requestId: string | null }> {
    const key = this.credentials.appKey;
    if (!key) throw new CarrierError('The Magnum Xpress API key is not stored', 'AUTH_FAILED', false);

    const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : '';
    const url = `${this.baseUrl}${path}${qs}`;
    const loggedUrl = `${urlForLog(url)}${qs}`;
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const started = Date.now();
    const log = (entry: { response: unknown; httpStatus: number | null; success: boolean; errorCode?: string; errorMessage?: string }) =>
      this.deps.log({ operation, url: loggedUrl, request: opts.body ?? opts.query ?? null, latencyMs: Date.now() - started, ...entry });

    try { assertSafeOutboundUrl(url); } catch (err) {
      const message = `Endpoint URL rejected: ${(err as Error).message}`;
      await log({ response: null, httpStatus: null, success: false, errorCode: 'VALIDATION', errorMessage: message });
      throw new CarrierError(message, 'VALIDATION', false);
    }

    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${key}`, 'X-Trace-Id': ctx.traceId };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    const timeoutMs = this.timeoutFor(operation);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status: number | null = null;
    let text = '';
    let retryAfter: string | null = null;
    try {
      const res = await this.deps.fetch(url, { method, headers, body: payload, signal: controller.signal, redirect: 'error' });
      status = res.status;
      retryAfter = res.headers?.get('retry-after') ?? null;
      text = (await readCapped(res)).toString('utf8');
    } catch (err) {
      const aborted = (err as { name?: string })?.name === 'AbortError';
      const code = err instanceof CarrierError ? err.code : aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR';
      await log({ response: null, httpStatus: status, success: false, errorCode: code, errorMessage: String((err as Error)?.message ?? err) });
      if (err instanceof CarrierError) throw err;
      throw new CarrierError(aborted ? `Magnum Xpress did not answer within ${timeoutMs} ms` : `Could not reach Magnum Xpress: ${(err as Error)?.message ?? err}`, aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR', true);
    } finally {
      clearTimeout(timer);
    }

    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* not JSON — kept as text for the log */ }
    const requestId = (() => { const v = getPath(body, 'request_id'); return v == null || v === '' ? null : String(v); })();
    const ok = status >= 200 && status < 300 && getPath(body, 'ok') === true;
    if (ok) {
      await log({ response: body, httpStatus: status, success: true });
      return { data: getPath(body, 'data'), status, requestId };
    }

    const code = String(getPath(body, 'error.code') ?? (typeof body === 'string' ? '' : 'UNKNOWN'));
    const fields = getPath(body, 'error.fields');
    const fieldText = fields && typeof fields === 'object'
      ? Object.entries(fields as Record<string, unknown>).map(([k, v]) => `${k}: ${String(v)}`).join('; ')
      : '';
    const base = String(getPath(body, 'error.message') ?? '') || `HTTP ${status}`;
    const message = [`${base}${fieldText ? ` (${fieldText})` : ''}`, code && code !== 'UNKNOWN' ? `[${code}]` : '', requestId ? `request_id ${requestId}` : '', retryAfter ? `retry after ${retryAfter}s` : '']
      .filter(Boolean).join(' ');
    const errorCode = classifyMagnum(status, code);
    await log({ response: body, httpStatus: status, success: false, errorCode, errorMessage: message });
    throw new CarrierError(`Magnum Xpress: ${message}`, errorCode, errorCode === 'RATE_LIMITED' || errorCode === 'UPSTREAM_ERROR', status, body);
  }

  // ── Booking ─────────────────────────────────────────────────────────────

  async createShipment(req: CreateShipmentRequest, _idempotencyKey: string, ctx: AdapterContext): Promise<CreateShipmentResult> {
    if (req.codAmountMinor > 0n) {
      throw new CarrierError('Magnum Xpress carries prepaid parcels only — this one has cash to collect', 'VALIDATION', false);
    }
    if (req.recipient.countryIso2 === 'LK') {
      throw new CarrierError('Magnum Xpress only ships abroad — the delivery address is in Sri Lanka', 'VALIDATION', false);
    }
    const s = req.sender;
    const r = req.recipient;
    const branch = req.branch ?? { code: req.warehouseCode ?? 'LEOEX-MAIN', name: req.warehouseName ?? s.name, phone: s.phone };
    const merchant = req.merchant ?? { code: 'LEOEX', businessName: s.name };
    const body = {
      order_ref: req.trackingNumber,
      branch: {
        code: branch.code, name: branch.name, city: s.city,
        address: addressLine(s.line1, s.line2, s.city), phone: phoneOf(branch.phone ?? s.phone),
      },
      merchant: {
        code: merchant.code, business_name: merchant.businessName,
        ...(merchant.contactName ? { contact_name: merchant.contactName } : {}),
        ...(merchant.phone ? { phone: phoneOf(merchant.phone) } : {}),
        ...(merchant.email ? { email: merchant.email } : {}),
      },
      sender: { name: s.name, phone: phoneOf(s.phone), address: addressLine(s.line1, s.line2, s.city, 'Sri Lanka') },
      receiver: {
        name: r.name, phone: (r.phone ?? '').trim(),
        address: addressLine(r.line1, r.line2, r.city, r.district, r.postalCode),
        country_code: r.countryIso2,
      },
      parcel: {
        package_type: packageTypeOf(req.description),
        weight_kg: Math.round(req.weightGrams) / 1000,
        ...(req.description ? { description: req.description } : {}),
      },
      // Where to collect it: the branch or pickup point the parcel is leaving
      // from, sent with every order because it differs from parcel to parcel.
      pickup: { contact_name: s.name, phone: phoneOf(s.phone), city: s.city, address: addressLine(s.line1, s.line2) || s.city },
      ...(req.handlingNotes ? { notes: req.handlingNotes } : {}),
    };
    const { data, requestId } = await this.send('CREATE_SHIPMENT', 'POST', '/orders', ctx, { body });
    const invoice = getPath(data, 'invoice_number');
    if (invoice == null || String(invoice).trim() === '') {
      throw new CarrierError(`Magnum Xpress accepted the order but returned no invoice number${requestId ? ` (request_id ${requestId})` : ''}`, 'UPSTREAM_ERROR', false, undefined, data);
    }
    return { awb: String(invoice), labelUrl: null, labelBase64: null, state: 'BOOKED', raw: data };
  }

  /** Before retrying a timed-out create: is the order already there? */
  async lookupByClientReference(reference: string, ctx: AdapterContext): Promise<{ awb: string } | null> {
    try {
      const { data } = await this.send('TRACK', 'GET', `/orders/${encodeURIComponent(reference)}`, ctx);
      const invoice = getPath(data, 'invoice_number');
      return invoice ? { awb: String(invoice) } : null;
    } catch (err) {
      if (err instanceof CarrierError && err.code === 'NOT_FOUND') return null;
      throw err;
    }
  }

  // ── Tracking ────────────────────────────────────────────────────────────

  /**
   * The order's current status, as one event.
   *
   * Looked up by `order_ref` — our tracking number — because that is the key
   * their API takes. Only the current status becomes an event: older timeline
   * scans are free text ("Handed to UPS at CMB hub") with no code of their
   * own, so they cannot be mapped to a status after the fact. The latest scan
   * lends the event its wording and location; the rest stay in the payload.
   */
  async fetchTracking(shipmentRef: string, ctx: AdapterContext, clientReference?: string | null): Promise<RawTrackingEvent[]> {
    const ref = clientReference || shipmentRef;
    const { data } = await this.send('TRACK', 'GET', `/orders/${encodeURIComponent(ref)}`, ctx);
    const ev = statusEvent(data, shipmentRef);
    return ev ? [ev] : [];
  }

  /** `order.created`, `order.status_changed` and `order.tracking_update` all carry the status. */
  parseWebhook(_headers: Record<string, string>, body: unknown): RawTrackingEvent[] {
    const data = getPath(body, 'data');
    if (data == null || typeof data !== 'object') return [];
    const ev = statusEvent(data, null, getPath(body, 'sent_at'));
    return ev ? [ev] : [];
  }

  // ── Prices and destinations ─────────────────────────────────────────────

  /** What Magnum charges us for one parcel — a cost, which the rate card marks up. */
  async rate(req: RateRequest, ctx: AdapterContext): Promise<RateQuote[]> {
    const q = await this.quote(req.destCountryIso2, req.weightGrams, 'Cargo', ctx);
    return [{ serviceCode: 'MXP-INTL', costMinor: q.costMinor, currency: q.currency, transitMinHours: 72, transitMaxHours: 240 }];
  }

  async quote(countryIso2: string, weightGrams: number, packageType: 'Cargo' | 'Document', ctx: AdapterContext): Promise<{
    costMinor: bigint; currency: string; billedWeightKg: number | null; extrapolated: boolean;
  }> {
    const { data } = await this.send('RATE', 'GET', '/quote', ctx, {
      query: { country_code: countryIso2, weight_kg: String(Math.round(weightGrams) / 1000), package_type: packageType },
    });
    const cost = minorOf(getPath(data, 'price.amount'));
    if (cost == null) throw new CarrierError('Magnum Xpress returned a quote with no price', 'UPSTREAM_ERROR', false, undefined, data);
    const billed = Number(getPath(data, 'price.billed_weight_kg'));
    return {
      costMinor: cost,
      currency: String(getPath(data, 'price.currency') ?? 'LKR'),
      billedWeightKg: Number.isFinite(billed) ? billed : null,
      extrapolated: getPath(data, 'price.extrapolated') === true,
    };
  }

  async countries(ctx: AdapterContext): Promise<MagnumCountry[]> {
    const { data } = await this.send('RATE', 'GET', '/countries', ctx);
    const list = getPath(data, 'countries');
    if (!Array.isArray(list)) return [];
    return list.flatMap((c): MagnumCountry[] => {
      const iso2 = String(getPath(c, 'country_code') ?? '').trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(iso2)) return [];
      const types = getPath(c, 'package_types');
      return [{
        countryId: Number(getPath(c, 'country_id') ?? 0),
        iso2,
        name: String(getPath(c, 'country_name') ?? iso2),
        packageTypes: Array.isArray(types) ? types.map(String) : ['Cargo'],
        minWeightKg: Number(getPath(c, 'min_weight_kg') ?? 0) || 0,
        maxWeightKg: Number(getPath(c, 'max_weight_kg') ?? 0) || 0,
      }];
    });
  }

  /** `GET /ping`: proves the key without creating anything. */
  async probe(ctx: AdapterContext): Promise<{ ok: boolean; detail: string }> {
    try {
      const { data } = await this.send('RATE', 'GET', '/ping', ctx);
      const partner = getPath(data, 'partner');
      const code = getPath(data, 'partner_code');
      return { ok: true, detail: `Key accepted — connected as ${partner ?? 'our partner account'}${code ? ` (${code})` : ''}` };
    } catch (err) {
      if (err instanceof CarrierError) return { ok: false, detail: `${err.code}: ${err.message}` };
      return { ok: false, detail: String((err as Error)?.message ?? err) };
    }
  }

  // ── Not offered by Partner API v1 ───────────────────────────────────────

  async requestPickup(): Promise<PickupResult> {
    throw new CarrierError('Magnum Xpress takes the pickup details with each order — there is no separate pickup call', 'NOT_SUPPORTED', false);
  }

  async cancelShipment(): Promise<{ cancelled: boolean; raw: unknown }> {
    throw new CarrierError('Magnum Xpress has no cancel call — ask them to cancel the invoice by phone (0333 133 333)', 'NOT_SUPPORTED', false);
  }

  async fetchLabel(): Promise<Buffer | null> {
    return null;
  }

  async reportCod(): Promise<CodStatusResult | null> {
    return null;
  }

  async createReturn(): Promise<{ returnRef: string | null; raw: unknown }> {
    throw new CarrierError('Magnum Xpress has no returns call', 'NOT_SUPPORTED', false);
  }

  async exchangeAuthCode(): Promise<LazopToken> {
    throw new CarrierError('Magnum Xpress authenticates with an API key — there is no seller authorisation', 'NOT_SUPPORTED', false);
  }

  async refreshAccessToken(): Promise<LazopToken> {
    throw new CarrierError('Magnum Xpress authenticates with an API key — there is no token to renew', 'NOT_SUPPORTED', false);
  }
}

/**
 * An order's status as one raw event, from a poll answer or a webhook's `data`.
 *
 * The time is when the status changed, never "now": a poll that sees the same
 * status twice must produce the same event, or every ten minutes would add a
 * duplicate to the raw-event table.
 */
function statusEvent(data: unknown, fallbackAwb: string | null, sentAt?: unknown): RawTrackingEvent | null {
  const status = getPath(data, 'status');
  if (status == null || String(status).trim() === '') return null;
  const awb = getPath(data, 'invoice_number') ?? fallbackAwb;
  if (awb == null || String(awb).trim() === '') return null;
  const timeline = getPath(data, 'timeline');
  const scans = Array.isArray(timeline) ? timeline : [];
  const lastScan = scans.length ? scans[scans.length - 1] : getPath(data, 'update');
  const when = [getPath(data, 'occurred_at'), getPath(data, 'status_changed_at'), getPath(data, 'updated_at'), getPath(lastScan, 'at'), getPath(data, 'created_at'), sentAt]
    .map((v) => (v == null || v === '' ? null : new Date(String(v))))
    .find((d) => d != null && !Number.isNaN(d.getTime()));
  const location = getPath(lastScan, 'location');
  return {
    awb: String(awb),
    rawCode: String(status),
    // The latest scan's own words when there is one: the status code is what
    // maps, so the text is free to say where the parcel actually is — and a
    // new scan under an unchanged status is then a new line on the timeline.
    rawText: String(getPath(lastScan, 'description') || getPath(data, 'status_label') || status),
    occurredAt: when ?? new Date(),
    locationText: location == null || location === '' ? null : String(location),
    payload: data,
  };
}

function classifyMagnum(status: number | null, code: string): CarrierError['code'] {
  if (status === 401 || status === 403 || code === 'UNAUTHORIZED' || code === 'PARTNER_DISABLED') return 'AUTH_FAILED';
  if (status === 429 || code === 'RATE_LIMITED') return 'RATE_LIMITED';
  if (status === 404 || code === 'ORDER_NOT_FOUND') return 'NOT_FOUND';
  if (status == null || status >= 500 || code === 'INTERNAL_ERROR') return 'UPSTREAM_ERROR';
  return 'VALIDATION';
}
