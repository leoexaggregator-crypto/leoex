import {
  CarrierError,
  type AdapterContext, type CarrierCapabilities, type CodStatusResult,
  type CreateShipmentRequest, type CreateShipmentResult,
  type PartyDetails, type PickupRequestInput, type PickupResult,
  type RawTrackingEvent, type WarehouseInput, type WarehouseResult,
} from '../adapter.contract.js';
import { getPath } from '../field-map.js';
import { canonicalPhone } from '../../../common/phone.js';
import { LazopAdapter, type LazopEndpoint } from './lazop.adapter.js';
import type { DexIdentity } from './dex-identity.js';
import { describeDexError } from './dex-errors.js';

/**
 * Daraz Express (DEX) — the EPIS logistics API.
 *
 * DEX is reached through the Daraz Open Platform, so the transport is the
 * Lazada one this class inherits: `app_key`, `timestamp`, `sign_method=sha256`,
 * `sign` = HMAC-SHA256 over the path plus every parameter sorted by name, and
 * each business parameter sent as a form field with objects JSON-encoded.
 *
 * What this class adds is the *contract* — `/logistics/epis/*`, documented at
 * open.daraz.com under the Logistics API category. That contract is nothing
 * like the flat "create shipment, get waybill" shape a generic field map can
 * express: a package carries an item list, an origin and destination contact
 * each with a nested address and geolocation, a payment block and a package
 * dim-weight. Writing that as an admin-edited JSON request map would be a
 * puzzle nobody could maintain, which is why it lives in code.
 *
 * The lifecycle, in the order we use it:
 *
 *   consign   create the package *and* consign it in one call, which is what
 *             returns the tracking number. (`/packages` alone creates a
 *             package with no waybill, so it is not what a booking wants.)
 *   rts       tell DEX the parcel is packed and ready — this is what puts it
 *             on a pickup run, so it is our "request pickup".
 *   awb       a short-lived URL to the shipping label PDF.
 *   history   the status timeline, by tracking number.
 *   cancel    before it moves.
 *   reattempt after a failed delivery: try again, or send it back.
 *
 * Everything downstream of a booking is keyed on DEX's `packageCode`, which
 * only the create response and the history call return. Rather than add a
 * column that could drift from the carrier, it is resolved from the tracking
 * number through `history` and memoised for the life of this adapter instance
 * (one per request), so a label or a cancellation costs one extra read.
 */

/** Sri Lanka's Daraz REST host. The other Daraz markets differ only by host. */
export const DEX_BASE_URL = 'https://api.daraz.lk/rest';

export const EPIS_PATHS = {
  CREATE_SHIPMENT: '/logistics/epis/packages/consign',
  PACKAGE_CREATE: '/logistics/epis/packages',
  WAREHOUSE: '/logistics/epis/customers/warehouses',
  ACCOUNT_LINK: '/logistics/epis/customers/external_relationships_bundle',
  PICKUP: '/logistics/epis/packages/rts',
  LABEL: '/logistics/epis/packages/awb',
  TRACK: '/logistics/epis/packages/history',
  CANCEL: '/logistics/epis/packages/cancel',
  RETURN: '/logistics/epis/packages/reattempt',
  UPDATE: '/logistics/epis/packages/update',
} as const;

const GET_OPERATIONS = new Set(['LABEL', 'TRACK']);
const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * A parcel with no measurements still has to declare some, because EPIS
 * refuses a package without a dim-weight. These are the dimensions of an
 * ordinary small courier box, and they are only ever used when the booking
 * carries none — DEX re-measures at the hub anyway and bills on what it
 * finds, so a placeholder costs nothing except a slightly wrong first quote.
 */
export const FALLBACK_PARCEL_CM = { length: 20, width: 15, height: 10 } as const;

/** Our service codes → the two delivery tiers EPIS accepts. */
function deliveryOptionOf(serviceCode: string): 'standard' | 'economy' {
  return /eco/i.test(serviceCode) ? 'economy' : 'standard';
}

/** Rupees as a decimal string — EPIS takes money as strings, never as minor units. */
const major = (minor: bigint): string => {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

/**
 * A Sri Lankan number in the local form DEX's riders and SMS expect.
 * `+94771234567` and `0771234567` are the same phone; sending the first would
 * have the driver dialling a number their handset does not recognise.
 */
function localPhone(raw: string): string {
  return canonicalPhone(raw) ?? (raw ?? '').replace(/[^\d+]/g, '');
}

function contactOf(p: PartyDetails) {
  const details = [p.line1, p.line2, p.district].filter((x) => x && String(x).trim()).join(', ');
  return {
    name: p.name,
    phone: localPhone(p.phone),
    ...(p.email ? { email: p.email } : {}),
    address: {
      // EPIS wants a Daraz level-4 address id when you have one; we do not, so
      // the city name plus a full address line is what it routes on.
      city: p.city,
      details: details || p.city,
      type: 'home',
    },
    ...(p.latitude != null && p.longitude != null
      ? { geoLocation: { latitude: String(p.latitude), longitude: String(p.longitude) } }
      : {}),
  };
}

export class DexEpisAdapter extends LazopAdapter {
  /** trackingNumber → packageCode, for the life of one request. */
  private readonly packageCodes = new Map<string, string>();

  /**
   * Who we are to DEX. Agreed at onboarding, so it is configuration rather
   * than a constant — and defaulted, so an unconfigured install still builds a
   * well-formed request that fails with a message naming the missing setting
   * rather than with a silent empty field.
   */
  private identity: DexIdentity = { externalSellerId: null, partnerName: 'LEOEX', platformName: 'LEOEX', solutionCodes: [] };

  withIdentity(identity: DexIdentity): this {
    this.identity = identity;
    return this;
  }

  capabilities(): CarrierCapabilities {
    return {
      rate: false,              // priced from our own rate card, not DEX's
      createShipment: true,
      pickup: true,             // "ready to ship" is what schedules the collection
      cancel: true,
      tracking: true,
      label: true,
      // EPIS reports a shipping fee, never the cash a rider collected, so COD
      // reconciliation stays on the remittance file DEX sends.
      cod: false,
      returns: true,
      webhooks: true,
      // `externalOrderId` is ours and DEX de-duplicates on it: the first
      // request wins and every repeat returns the same package.
      idempotentCreate: true,
    };
  }

  /** EPIS paths are fixed, so an operator only configures the base URL and timeouts. */
  protected defaultEndpoint(operation: string): LazopEndpoint | null {
    const path = EPIS_PATHS[operation as keyof typeof EPIS_PATHS];
    if (!path) return null;
    // Inherit the base URL from whatever the operator did configure, so a
    // sandbox host set once applies to every operation.
    const baseUrl = this.endpoints[0]?.baseUrl ?? DEX_BASE_URL;
    const timeoutMs = this.endpoints[0]?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return { operation, baseUrl, path, method: GET_OPERATIONS.has(operation) ? 'GET' : 'POST', timeoutMs };
  }

  /**
   * EPIS answers HTTP 200 with the platform-level code "0" even when it has
   * refused the request; the verdict is `success`, and `errors[]` says which
   * field was wrong. Without this a rejected booking would be logged as a
   * success and the parcel would sit with a tracking number DEX never issued.
   */
  protected businessOutcome(body: unknown): { ok: boolean; code: string; message: string } | null {
    if (body == null || typeof body !== 'object') return null;
    const raw = getPath(body, 'success');
    if (raw === undefined) return null;
    const ok = raw === true || String(raw) === 'true';
    if (ok) return { ok: true, code: '', message: '' };
    const errors = getPath(body, 'errors');
    const detail = Array.isArray(errors)
      ? errors.map((e) => `${getPath(e, 'field') ?? ''} ${getPath(e, 'errorMessage') ?? ''}`.trim()).filter(Boolean).join('; ')
      : '';
    const message = String(getPath(body, 'errorMessage') ?? '') || detail || 'DEX refused the request';
    return { ok: false, code: String(getPath(body, 'errorCode') ?? 'EPIS_ERROR'), message: detail ? `${message} (${detail})` : message };
  }

  /** Every refusal says which layer refused, what it means and who acts — see dex-errors.ts. */
  protected explainRefusal(operation: string, body: unknown): string | null {
    return describeDexError(body, operation);
  }

  // ── Booking ─────────────────────────────────────────────────────────────

  async createShipment(req: CreateShipmentRequest, _idempotencyKey: string, ctx: AdapterContext): Promise<CreateShipmentResult> {
    const isCod = req.codAmountMinor > 0n;
    // The declared value is what a claim is settled on; the paid price is what
    // the recipient actually hands over. On a prepaid parcel nothing is
    // collected at the door, so the paid price is zero and the goods are still
    // insured for what they are worth.
    const goods = major(req.declaredValueMinor);
    const dims = {
      length: String(req.lengthCm ?? FALLBACK_PARCEL_CM.length),
      width: String(req.widthCm ?? FALLBACK_PARCEL_CM.width),
      height: String(req.heightCm ?? FALLBACK_PARCEL_CM.height),
      weight: String(req.weightGrams),
    };

    const business = {
      packageType: 'Sales_order',
      externalOrderId: req.trackingNumber,
      platformOrderCreationTime: (this.deps.now?.() ?? new Date()).getTime(),
      dangerousGood: false,
      items: [{
        name: req.description?.trim() || 'Parcel',
        quantity: req.pieces > 0 ? req.pieces : 1,
        unitPrice: goods,
        paidPrice: isCod ? major(req.codAmountMinor) : '0',
        sku: req.trackingNumber,
        dimWeight: dims,
      }],
      shipper: {
        // One shipper account, many collection points: DEX sees LEOEX, and the
        // warehouse code says which branch the parcel is leaving from. Both
        // have to match what was registered with them at onboarding.
        externalSellerId: this.identity.externalSellerId ?? '',
        platformName: this.identity.platformName,
        ...(req.warehouseCode ? { externalWarehouseCode: req.warehouseCode } : {}),
        ...(req.warehouseName ? { warehouseName: req.warehouseName } : {}),
      },
      origin: contactOf(req.sender),
      destination: contactOf(req.recipient),
      payment: {
        totalAmount: isCod ? major(req.codAmountMinor) : '0',
        insuranceAmount: goods,
        currency: req.currency,
        paymentType: isCod ? 'COD' : 'NON-COD',
      },
      dimWeight: dims,
      options: {
        // A parcel the recipient will not take comes back to us rather than
        // being scrapped: it is the seller's stock and their decision.
        undeliverableOption: 'RETURN',
        orderSource: 'LEOEX',
        partnerOrderId: req.trackingNumber,
        ...(req.handlingNotes ? { deliveryNote: req.handlingNotes.slice(0, 500) } : {}),
      },
      deliveryOption: deliveryOptionOf(req.serviceCode),
    };

    if (!business.shipper.externalSellerId) {
      throw new CarrierError('The DEX external seller id is not configured — set carriers.dex.externalSellerId to the value agreed with DEX', 'VALIDATION', false);
    }

    const { body } = await this.call('CREATE_SHIPMENT', business, { ctx });
    const awb = str(getPath(body, 'data.trackingNumber'));
    const packageCode = str(getPath(body, 'data.packageCode'));
    if (!awb) {
      throw new CarrierError('DEX consigned the package but returned no tracking number', 'UPSTREAM_ERROR', true, undefined, body);
    }
    if (packageCode) this.packageCodes.set(awb, packageCode);
    return { awb, labelUrl: null, labelBase64: null, state: 'BOOKED', raw: body };
  }

  /**
   * Ready to ship.
   *
   * EPIS has no "book me a pickup slot" call: a consigned package joins a
   * collection run once it is marked ready, so that is what a pickup request
   * means here. Marked per parcel, because that is the unit EPIS accepts.
   */
  async requestPickup(req: PickupRequestInput, ctx: AdapterContext): Promise<PickupResult> {
    const failures: string[] = [];
    for (const ref of req.shipmentRefs) {
      try {
        await this.call('PICKUP', { trackingNumber: ref }, { ctx });
      } catch (err) {
        failures.push(`${ref}: ${(err as Error).message}`);
      }
    }
    if (failures.length === req.shipmentRefs.length && failures.length > 0) {
      throw new CarrierError(`DEX would not accept any parcel as ready to ship — ${failures[0]}`, 'UPSTREAM_ERROR', true);
    }
    return {
      pickupRef: null,
      windowFrom: req.windowFrom,
      windowTo: req.windowTo,
      // DEX schedules its own run; the window we asked for is a preference.
      state: failures.length === 0 ? 'CONFIRMED' : 'PENDING',
      raw: { readied: req.shipmentRefs.length - failures.length, failures },
    };
  }

  async cancelShipment(shipmentRef: string, ctx: AdapterContext): Promise<{ cancelled: boolean; raw: unknown }> {
    const packageCode = await this.packageCodeOf(shipmentRef, ctx);
    const { body } = await this.call('CANCEL', { packageCode, reason: 'Cancelled by the sender' }, { ctx });
    return { cancelled: true, raw: body };
  }

  /**
   * Return to sender after a failed delivery.
   *
   * EPIS treats "try again" and "send it back" as the same call with a
   * different verdict, which is exactly the decision our failed-delivery desk
   * makes. `reattempt()` below is the other half of it.
   */
  async createReturn(shipmentRef: string, reason: string, ctx: AdapterContext): Promise<{ returnRef: string | null; raw: unknown }> {
    const packageCode = await this.packageCodeOf(shipmentRef, ctx);
    const { body } = await this.call('RETURN', {
      packageCode, feedbackType: 'RETURN', sellerNote: reason.slice(0, 500),
    }, { ctx });
    // EPIS returns the parcel under its own tracking number; there is no
    // separate return waybill to record.
    return { returnRef: null, raw: body };
  }

  /** Ask DEX to attempt delivery again, optionally at a chosen time. */
  async reattempt(shipmentRef: string, note: string, at: Date | null, ctx: AdapterContext): Promise<{ raw: unknown }> {
    const packageCode = await this.packageCodeOf(shipmentRef, ctx);
    const { body } = await this.call('RETURN', {
      packageCode, feedbackType: 'REATTEMPT', sellerNote: note.slice(0, 500),
      ...(at ? { reAttemptDateTime: at.getTime() } : {}),
    }, { ctx });
    return { raw: body };
  }

  // ── Tracking ────────────────────────────────────────────────────────────

  async fetchTracking(shipmentRef: string, ctx: AdapterContext): Promise<RawTrackingEvent[]> {
    const { body } = await this.call('TRACK', {
      trackingNumber: shipmentRef, includeTimeline: true,
    }, { ctx });
    const packageCode = str(getPath(body, 'data.packageCode'));
    if (packageCode) this.packageCodes.set(shipmentRef, packageCode);
    return this.timelineToEvents(body, shipmentRef);
  }

  /**
   * EPIS's timeline into our raw events.
   *
   * Note what is carried into the payload and not thrown away: the proof of
   * delivery, the photos, the driver and the failure reason code. Those are
   * the fields a seller asks about when a delivery is disputed, and an event
   * row that dropped them would leave the answer only in DEX's own portal.
   */
  private timelineToEvents(body: unknown, fallbackAwb: string): RawTrackingEvent[] {
    const awb = str(getPath(body, 'data.trackingNumber')) ?? fallbackAwb;
    const rows = getPath(body, 'data.timeline');
    const timeline = Array.isArray(rows) ? rows : [];
    if (timeline.length === 0) {
      // No timeline asked for, or none yet — the package's latest status is
      // still a fact worth recording.
      const status = str(getPath(body, 'data.status'));
      if (!status) return [];
      return [{
        awb, rawCode: status, rawText: status, occurredAt: new Date(),
        locationText: null, payload: getPath(body, 'data') ?? body,
      }];
    }
    return timeline.map((row): RawTrackingEvent => {
      const status = str(getPath(row, 'status'));
      const reason = str(getPath(row, 'reasonCode'));
      const at = Number(getPath(row, 'processTime') ?? 0);
      return {
        awb,
        rawCode: status,
        rawText: [status, reason].filter(Boolean).join(' — ') || null,
        // EPIS timestamps are unix milliseconds, so there is no local-time
        // ambiguity to resolve here.
        occurredAt: Number.isFinite(at) && at > 0 ? new Date(at) : new Date(),
        locationText: str(getPath(row, 'location')),
        payload: row,
      };
    }).filter((e) => e.awb);
  }

  /**
   * A pushed message, in any of the three shapes Daraz sends.
   *
   * The history envelope, a bare event, or — the one the console actually
   * subscribes you to — a Message Service push:
   *
   *   { seller_id, message_type, timestamp, site,
   *     data: { trade_order_id, fulfillment_package_id, status,
   *             status_update_time } }
   *
   * Note the timestamps there are unix **seconds**, not milliseconds like
   * EPIS's own, and the parcel is identified by its fulfilment package rather
   * than by a waybill. Reading a seconds timestamp as milliseconds puts every
   * event in 1970 and no parcel ever moves.
   */
  parseWebhook(_headers: Record<string, string>, body: unknown): RawTrackingEvent[] {
    // No fallback waybill is available on a push, so an event the envelope
    // parser could not name a parcel for is not an event — it is the wrong
    // shape, and the Message Service reader below is the right one.
    const direct = this.timelineToEvents(body, '').filter((e) => e.awb);
    if (direct.length > 0) return direct;

    // Message Service push: the interesting fields are one level down.
    const data = getPath(body, 'data');
    if (data && typeof data === 'object') {
      const awb = str(getPath(data, 'trackingNumber')) ?? str(getPath(data, 'tracking_number'))
        ?? str(getPath(data, 'fulfillment_package_id')) ?? str(getPath(data, 'packageCode'));
      // `trade_order_id` is deliberately not a candidate: it names a Daraz
      // marketplace order, not a parcel, and matching on it would attach a
      // stranger's status to one of ours.
      // Order messages call it `order_status`; fulfilment messages `status`.
      const status = str(getPath(data, 'status')) ?? str(getPath(data, 'order_status'));
      if (awb && status) {
        const at = Number(getPath(data, 'status_update_time') ?? getPath(body, 'timestamp') ?? 0);
        return [{
          awb, rawCode: status, rawText: status,
          occurredAt: unixToDate(at),
          locationText: str(getPath(data, 'location')),
          payload: body,
        }];
      }
    }

    // Some pushes are a bare event rather than an envelope at all.
    const awb = str(getPath(body, 'trackingNumber')) ?? str(getPath(body, 'tracking_number'));
    const status = str(getPath(body, 'status'));
    if (!awb || !status) return [];
    return [{
      awb, rawCode: status, rawText: status,
      occurredAt: unixToDate(Number(getPath(body, 'processTime') ?? getPath(body, 'timestamp') ?? 0)),
      locationText: str(getPath(body, 'location')), payload: body,
    }];
  }

  // ── Label ───────────────────────────────────────────────────────────────

  /**
   * The shipping label.
   *
   * EPIS hands back a URL that lives for five minutes rather than the file, so
   * this fetches it immediately and stores the bytes. `zpl` is offered for a
   * thermal printer; anything else is a PDF.
   */
  async fetchLabel(shipmentRef: string, format: string, ctx: AdapterContext): Promise<Buffer | null> {
    const packageCode = await this.packageCodeOf(shipmentRef, ctx);
    const type = /zpl/i.test(format) ? 'zpl' : 'pdf';
    const { body } = await this.call('LABEL', { packageCode, type }, { ctx });
    const url = str(getPath(body, 'data.url'));
    if (!url) return null;
    return this.download(url, this.endpoint('LABEL').timeoutMs);
  }

  // ── Collection points ───────────────────────────────────────────────────

  /**
   * Registers a branch with DEX as one of our warehouses.
   *
   * This has to happen before a parcel can name that branch: a booking whose
   * `externalWarehouseCode` DEX does not hold is rejected. It is an upsert on
   * their side, keyed by the code, so re-sending a changed address is the
   * supported way to correct one.
   *
   * The address is the awkward part. DEX wants *their* last-level address id,
   * which we cannot invent — so the free-text address goes out and whatever
   * they resolve it to comes back in `convertedAddress.id`. That value is
   * stored and returned on the next call, which is the only way the two sides
   * ever agree on where a branch actually is.
   */
  async upsertWarehouse(w: WarehouseInput, ctx: AdapterContext): Promise<WarehouseResult> {
    if (!this.identity.externalSellerId) {
      throw new CarrierError('The DEX external seller id is not configured — set carriers.dex.externalSellerId to the value agreed with DEX', 'VALIDATION', false);
    }
    const p = w.contact;
    const details = [p.line1, p.line2, p.district, p.city].filter((x) => x && String(x).trim()).join(', ');

    const business = {
      externalSellerId: this.identity.externalSellerId,
      platformName: this.identity.platformName,
      warehouseCode: w.code,
      warehouseName: w.name,
      contactName: p.name,
      phone: localPhone(p.phone),
      ...(p.email ? { email: p.email } : {}),
      type: w.type,
      address: {
        details: details || p.city,
        // Sent only once they have given us one; an id we made up would point
        // at somewhere else entirely.
        ...(w.carrierAddressId ? { id: w.carrierAddressId } : {}),
      },
      // DEX publishes the usable values; an empty list is sent as an empty
      // list rather than omitted, so their error names the field.
      solutionCodes: this.identity.solutionCodes,
      dropshippingInfo: {
        originPartnerName: this.identity.partnerName,
        originPlatformName: this.identity.platformName,
      },
      ...(w.deliveryNote ? { configuration: { deliveryNote: w.deliveryNote.slice(0, 300) } } : {}),
    };

    const { body } = await this.call('WAREHOUSE', business, { ctx });
    return { carrierAddressId: str(getPath(body, 'data.convertedAddress.id')), raw: body };
  }

  /**
   * Links our shipper identity to our customer account at DEX.
   *
   * DEX keeps its customers in a CRM of its own (ours is the `L…TR` id), and a
   * parcel is billed and collected under that account. EPIS only knows us by
   * `externalSellerId` + `platformName`, so until the two are tied together a
   * booking names a shipper DEX cannot place. The tie is made with a one-time
   * *bundle code* generated on DEX's logistics website while signed in to the
   * CRM account — which is what proves the account's owner asked for it.
   *
   * The code is single-use, so a refusal is never retried with the same one.
   */
  async linkAccount(otp: string, ctx: AdapterContext): Promise<AccountLinkResult> {
    if (!this.identity.externalSellerId) {
      throw new CarrierError('The DEX external seller id is not configured — set carriers.dex.externalSellerId to the value agreed with DEX', 'VALIDATION', false);
    }
    const code = otp.trim();
    if (!code) throw new CarrierError('The bundle code from the DEX logistics website is required', 'VALIDATION', false);
    const { body } = await this.call('ACCOUNT_LINK', {
      externalSellerId: this.identity.externalSellerId,
      platformName: this.identity.platformName,
      otp: code,
    }, { ctx });
    return {
      externalSellerId: this.identity.externalSellerId,
      platformName: this.identity.platformName,
      traceId: str(getPath(body, 'traceId')) ?? str(getPath(body, 'request_id')),
      raw: body,
    };
  }

  async reportCod(): Promise<CodStatusResult | null> {
    // EPIS exposes the shipping fee, not the cash collected. What a rider took
    // at the door reaches us on DEX's remittance file, which the COD importer
    // reconciles parcel by parcel.
    return null;
  }

  // ── Plumbing ────────────────────────────────────────────────────────────

  /**
   * DEX's own id for a package, which every post-booking call needs.
   *
   * The create response carries it, but a label printed a day later runs in a
   * different process — so it is resolved from the tracking number through
   * `history`, which is DEX's own record and therefore cannot go stale.
   */
  private async packageCodeOf(trackingNumber: string, ctx: AdapterContext): Promise<string> {
    const cached = this.packageCodes.get(trackingNumber);
    if (cached) return cached;
    const { body } = await this.call('TRACK', { trackingNumber, includeTimeline: false }, { ctx });
    const code = str(getPath(body, 'data.packageCode'));
    if (!code) {
      throw new CarrierError(`DEX has no package for ${trackingNumber}`, 'NOT_FOUND', false, undefined, body);
    }
    this.packageCodes.set(trackingNumber, code);
    return code;
  }
}

export interface AccountLinkResult {
  readonly externalSellerId: string;
  readonly platformName: string;
  /** DEX's own reference for the call — what their support asks for. */
  readonly traceId: string | null;
  readonly raw: unknown;
}

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

/**
 * A unix timestamp in whichever unit it arrived in.
 *
 * EPIS's own calls use milliseconds and the Message Service uses seconds, and
 * the two are indistinguishable except by magnitude: anything below ~2001 in
 * milliseconds is a seconds value that has not been scaled yet.
 */
function unixToDate(value: number): Date {
  if (!Number.isFinite(value) || value <= 0) return new Date();
  return new Date(value < 1e11 ? value * 1000 : value);
}
