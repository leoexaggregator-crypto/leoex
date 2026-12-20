import type { ShipmentStatus } from '@avc/shared-types';

/**
 * The one interface every carrier implements — API-backed or manual.
 *
 * This is the whole point of the architecture: the order pipeline, the pricing
 * engine, the tracking engine and the ledger never branch on carrier name or
 * integration type. Adding a courier means writing an adapter and a row of
 * config, and touching nothing else. A lint rule keeps carrier-specific code
 * confined to the adapters directory.
 */

export interface CarrierCapabilities {
  /** Operations the carrier genuinely performs, as opposed to ones we simulate. */
  readonly rate: boolean;
  readonly createShipment: boolean;
  readonly pickup: boolean;
  readonly cancel: boolean;
  readonly tracking: boolean;
  readonly label: boolean;
  readonly cod: boolean;
  readonly returns: boolean;
  readonly webhooks: boolean;
  /**
   * True when the carrier honours an idempotency key on shipment creation.
   * When false the gateway must look up by our client reference before
   * retrying a timed-out booking, or risk a duplicate at our own expense.
   */
  readonly idempotentCreate: boolean;
}

export interface RateRequest {
  readonly originCityId: number;
  readonly destCityId: number;
  readonly originCountryIso2: string;
  readonly destCountryIso2: string;
  readonly weightGrams: number;
  readonly lengthCm?: number | null;
  readonly widthCm?: number | null;
  readonly heightCm?: number | null;
  readonly codAmountMinor: bigint;
  readonly declaredValueMinor: bigint;
  readonly currency: string;
}

export interface RateQuote {
  readonly serviceCode: string;
  readonly costMinor: bigint;
  readonly currency: string;
  readonly transitMinHours: number;
  readonly transitMaxHours: number;
}

export interface CreateShipmentRequest {
  /** Our master identifier. Sent as the carrier's client reference wherever the
   *  carrier supports one, which is what makes duplicate detection possible. */
  readonly trackingNumber: string;
  readonly serviceCode: string;
  readonly weightGrams: number;
  /**
   * Parcel dimensions, when the booking carried them.
   *
   * Optional because a counter booking often does not measure the box, but not
   * ignorable: carriers that price on volumetric weight reject a package with
   * no dim-weight outright, so an adapter has to supply something.
   */
  readonly lengthCm?: number | null;
  readonly widthCm?: number | null;
  readonly heightCm?: number | null;
  readonly pieces: number;
  readonly codAmountMinor: bigint;
  readonly declaredValueMinor: bigint;
  readonly currency: string;
  readonly sender: PartyDetails;
  readonly recipient: PartyDetails;
  readonly description?: string | null;
  readonly handlingNotes?: string | null;
  /**
   * The collection point, as the carrier registered it.
   *
   * Carriers that treat us as one shipper with many warehouses need the parcel
   * to name which one it is leaving from. It has to be the code they already
   * hold — inventing one at booking time names a warehouse that belongs to
   * nobody — so it is null until that branch has been registered with them.
   */
  readonly warehouseCode?: string | null;
  readonly warehouseName?: string | null;
  /**
   * The branch and the shop the parcel belongs to, for carriers that keep
   * their own record of both and register a branch the first time they see
   * its code. Codes are ours and stable (`LEOEX-B<id>`, `LEOEX-S<id>`).
   */
  readonly branch?: { readonly code: string; readonly name: string; readonly phone?: string | null } | null;
  readonly merchant?: {
    readonly code: string; readonly businessName: string;
    readonly contactName?: string | null; readonly phone?: string | null; readonly email?: string | null;
  } | null;
}

/** A collection point being registered with a carrier. */
export interface WarehouseInput {
  readonly code: string;
  readonly name: string;
  readonly contact: PartyDetails;
  readonly type: 'NORMAL' | 'RETURN';
  /** The carrier's own address id, if they have already resolved ours. */
  readonly carrierAddressId?: string | null;
  readonly deliveryNote?: string | null;
}

export interface WarehouseResult {
  /** The carrier's address id for this warehouse, when they return one — worth storing, it is required next time. */
  readonly carrierAddressId: string | null;
  readonly raw: unknown;
}

export interface PartyDetails {
  readonly name: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly line1: string;
  readonly line2?: string | null;
  readonly city: string;
  readonly district?: string | null;
  readonly postalCode?: string | null;
  readonly countryIso2: string;
  readonly latitude?: number | null;
  readonly longitude?: number | null;
}

export interface CreateShipmentResult {
  /** Null for a manual carrier until an operator enters it. */
  readonly awb: string | null;
  readonly labelUrl?: string | null;
  readonly labelBase64?: string | null;
  /** PENDING when the booking is queued for a human rather than complete. */
  readonly state: 'BOOKED' | 'PENDING';
  readonly raw: unknown;
}

export interface PickupRequestInput {
  readonly shipmentRefs: readonly string[];
  readonly windowFrom: Date;
  readonly windowTo: Date;
  readonly location: PartyDetails;
}

export interface PickupResult {
  readonly pickupRef: string | null;
  readonly windowFrom: Date;
  readonly windowTo: Date;
  readonly state: 'CONFIRMED' | 'PENDING';
  readonly raw: unknown;
}

export interface RawTrackingEvent {
  readonly awb: string;
  readonly rawCode: string | null;
  readonly rawText: string | null;
  readonly occurredAt: Date;
  readonly locationText: string | null;
  readonly latitude?: number | null;
  readonly longitude?: number | null;
  readonly payload: unknown;
}

export interface CodStatusResult {
  readonly awb: string;
  readonly collectedMinor: bigint;
  readonly currency: string;
  readonly collectedAt: Date | null;
  readonly remitted: boolean;
}

export interface AdapterContext {
  readonly courierId: number;
  readonly environment: 'SANDBOX' | 'PRODUCTION';
  /** Correlates every carrier call back to the originating API request. */
  readonly traceId: string;
}

export interface CarrierAdapter {
  readonly slug: string;
  capabilities(): CarrierCapabilities;

  rate(req: RateRequest, ctx: AdapterContext): Promise<RateQuote[]>;
  createShipment(req: CreateShipmentRequest, idempotencyKey: string, ctx: AdapterContext): Promise<CreateShipmentResult>;
  requestPickup(req: PickupRequestInput, ctx: AdapterContext): Promise<PickupResult>;
  cancelShipment(shipmentRef: string, ctx: AdapterContext): Promise<{ cancelled: boolean; raw: unknown }>;
  /**
   * `clientReference` is our own tracking number. Carriers that look an order
   * up by the reference we gave them, not by the number they issued, need it.
   */
  fetchTracking(shipmentRef: string, ctx: AdapterContext, clientReference?: string | null): Promise<RawTrackingEvent[]>;
  fetchLabel(shipmentRef: string, format: string, ctx: AdapterContext): Promise<Buffer | null>;
  parseWebhook(headers: Record<string, string>, body: unknown): RawTrackingEvent[];
  verifyWebhook(headers: Record<string, string>, rawBody: string): boolean;
  reportCod(shipmentRef: string, ctx: AdapterContext): Promise<CodStatusResult | null>;
  createReturn(shipmentRef: string, reason: string, ctx: AdapterContext): Promise<{ returnRef: string | null; raw: unknown }>;
  /** Used before retrying a timed-out create, to avoid booking twice. */
  lookupByClientReference?(reference: string, ctx: AdapterContext): Promise<{ awb: string } | null>;
}

export class CarrierError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'TIMEOUT' | 'RATE_LIMITED' | 'AUTH_FAILED' | 'VALIDATION'
      | 'NOT_SUPPORTED' | 'UPSTREAM_ERROR' | 'NOT_FOUND',
    readonly retryable: boolean,
    readonly httpStatus?: number,
    readonly raw?: unknown,
  ) {
    super(message);
    this.name = 'CarrierError';
  }
}

/** Statuses a manual operator may set directly from the admin panel. */
export const MANUAL_SETTABLE_STATUSES: readonly ShipmentStatus[] = [
  'PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY',
  'DELIVERY_ATTEMPTED', 'DELIVERED', 'FAILED', 'RETURNING', 'RETURNED',
];
