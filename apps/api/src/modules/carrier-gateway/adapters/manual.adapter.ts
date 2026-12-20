import {
  CarrierError,
  type AdapterContext, type CarrierAdapter, type CarrierCapabilities,
  type CodStatusResult, type CreateShipmentRequest, type CreateShipmentResult,
  type PickupRequestInput, type PickupResult, type RateQuote, type RateRequest,
  type RawTrackingEvent,
} from '../adapter.contract.js';

/**
 * A courier with no API.
 *
 * This adapter makes no network call at all, yet satisfies the identical
 * contract as a fully integrated carrier. `createShipment` returns immediately
 * with a PENDING state and the gateway raises a manual booking task for an
 * operator; tracking events are whatever staff entered by hand. The order
 * pipeline cannot tell the difference, which is what lets the platform launch
 * with local carriers that will never build an API.
 */
export class ManualCarrierAdapter implements CarrierAdapter {
  constructor(
    readonly slug: string,
    private readonly config: {
      /** Rate card lookup, injected so the adapter stays free of database access. */
      readonly rateLookup: (req: RateRequest) => Promise<RateQuote[]>;
      readonly defaultTransitMinHours?: number;
      readonly defaultTransitMaxHours?: number;
    },
  ) {}

  capabilities(): CarrierCapabilities {
    return {
      rate: true,              // from our own rate card
      createShipment: true,    // as a work-queue task
      pickup: true,            // recorded, not transmitted
      cancel: true,
      tracking: true,          // manual entry
      label: false,            // we render our own; the carrier supplies none
      cod: true,               // reconciled from remittance files
      returns: true,
      webhooks: false,
      idempotentCreate: true,  // trivially, since nothing is transmitted
    };
  }

  async rate(req: RateRequest): Promise<RateQuote[]> {
    return this.config.rateLookup(req);
  }

  async createShipment(req: CreateShipmentRequest): Promise<CreateShipmentResult> {
    // No AWB yet — an operator books with the carrier and enters it. The
    // shipment, its tracking number and its label all exist regardless, so the
    // seller is never blocked waiting for a human.
    return {
      awb: null,
      state: 'PENDING',
      raw: { manual: true, trackingNumber: req.trackingNumber, queuedAt: new Date().toISOString() },
    };
  }

  async requestPickup(req: PickupRequestInput): Promise<PickupResult> {
    return {
      pickupRef: null,
      windowFrom: req.windowFrom,
      windowTo: req.windowTo,
      state: 'PENDING',
      raw: { manual: true, shipmentCount: req.shipmentRefs.length },
    };
  }

  async cancelShipment(shipmentRef: string): Promise<{ cancelled: boolean; raw: unknown }> {
    return { cancelled: true, raw: { manual: true, shipmentRef } };
  }

  async fetchTracking(): Promise<RawTrackingEvent[]> {
    // Manual carriers have no source to poll. Events arrive through the admin
    // panel and are written directly as tracking events.
    return [];
  }

  async fetchLabel(): Promise<Buffer | null> {
    return null;
  }

  parseWebhook(): RawTrackingEvent[] {
    return [];
  }

  verifyWebhook(): boolean {
    return false;
  }

  async reportCod(): Promise<CodStatusResult | null> {
    return null;
  }

  async createReturn(shipmentRef: string, reason: string): Promise<{ returnRef: string | null; raw: unknown }> {
    return { returnRef: null, raw: { manual: true, shipmentRef, reason } };
  }

  async lookupByClientReference(): Promise<{ awb: string } | null> {
    throw new CarrierError('Manual carriers have no lookup endpoint', 'NOT_SUPPORTED', false);
  }
}
