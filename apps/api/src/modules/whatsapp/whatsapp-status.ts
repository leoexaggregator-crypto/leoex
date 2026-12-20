/**
 * Vocabulary translation between this platform and the WhatsApp service.
 *
 * The service on webchat.lk has exactly twelve status names, one message
 * template each. A value outside that list has no template, so it sends
 * nothing and reports nothing — which is why the mapping is a closed table
 * here rather than a string transformation of our own enum.
 *
 * Two maps, deliberately:
 *
 *   `notifiableServiceStatus` — what we are willing to *announce* to the
 *   person waiting for the parcel. Three of our statuses map to nothing:
 *   PICKUP_REQUESTED and RETURN_REQUESTED are internal decisions (the first is
 *   not even customer-visible), and RETURNING is a parcel on its way back that
 *   has not arrived back yet. Announcing "returned to sender" then would be a
 *   lie, and there is no other template that fits.
 *
 *   `reportedServiceStatus` — what we *answer* with when the service asks
 *   about a parcel. Here the three have to say something coherent, so each
 *   reports the nearest true stage: awaiting collection is still "confirmed",
 *   a return decision follows a failed attempt, and a parcel travelling back
 *   is on the returned-to-sender leg.
 *
 * Nothing invents a thirteenth value.
 */
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';

export const SERVICE_STATUSES = [
  'order_created', 'order_confirmed', 'picked_up', 'received_at_hub',
  'in_transit', 'arrived_at_hub', 'out_for_delivery', 'delivery_attempted',
  'delivered', 'delivery_failed', 'cancelled', 'returned_to_sender',
] as const;

export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

export function isServiceStatus(value: string): value is ServiceStatus {
  return (SERVICE_STATUSES as readonly string[]).includes(value);
}

/** Statuses worth a WhatsApp message, and the template they land on. */
const NOTIFY: Readonly<Record<ShipmentStatus, ServiceStatus | null>> = {
  CREATED:            'order_created',
  CONFIRMED:          'order_confirmed',
  PICKUP_REQUESTED:   null,
  PICKED_UP:          'picked_up',
  // Our PROCESSING is the parcel sitting at the first hub after collection;
  // AT_HUB is any hub it reaches later on the road. The service distinguishes
  // exactly those two ("received at hub" vs "arrived at hub").
  PROCESSING:         'received_at_hub',
  IN_TRANSIT:         'in_transit',
  AT_HUB:             'arrived_at_hub',
  OUT_FOR_DELIVERY:   'out_for_delivery',
  DELIVERY_ATTEMPTED: 'delivery_attempted',
  DELIVERED:          'delivered',
  RETURN_REQUESTED:   null,
  RETURNING:          null,
  RETURNED:           'returned_to_sender',
  FAILED:             'delivery_failed',
  CANCELLED:          'cancelled',
};

/** What a lookup reports as the parcel's status. Never null for a real parcel. */
const REPORT: Readonly<Record<ShipmentStatus, ServiceStatus>> = {
  ...(NOTIFY as Record<ShipmentStatus, ServiceStatus>),
  PICKUP_REQUESTED:   'order_confirmed',
  RETURN_REQUESTED:   'delivery_attempted',
  RETURNING:          'returned_to_sender',
};

/**
 * The sentence a recipient reads. Written from the parcel's point of view
 * towards them, because that is who the WhatsApp message goes to — "on the way
 * to you", not "out for delivery", which is our word for it.
 */
const STAGE: Readonly<Record<ShipmentStatus, string>> = {
  CREATED:            'Order received',
  CONFIRMED:          'Booked and waiting for collection',
  PICKUP_REQUESTED:   'Waiting for collection',
  PICKED_UP:          'Collected from the sender',
  PROCESSING:         'At our hub, being sorted',
  IN_TRANSIT:         'On the road',
  AT_HUB:             'Arrived at the delivery hub',
  OUT_FOR_DELIVERY:   'On the way to you',
  DELIVERY_ATTEMPTED: 'Delivery attempted — we will try again',
  DELIVERED:          'Delivered',
  RETURN_REQUESTED:   'Being sent back to the sender',
  RETURNING:          'On the way back to the sender',
  RETURNED:           'Returned to the sender',
  FAILED:             'Delivery unsuccessful',
  CANCELLED:          'Cancelled',
};

export function notifiableServiceStatus(status: ShipmentStatus): ServiceStatus | null {
  return NOTIFY[status] ?? null;
}

export function reportedServiceStatus(status: ShipmentStatus): ServiceStatus {
  return REPORT[status];
}

export function currentStage(status: ShipmentStatus): string {
  return STAGE[status] ?? STATUS_META[status]?.label ?? status;
}

/** Parcels still moving — what `?status=active` means. */
export const ACTIVE_STATUSES: readonly ShipmentStatus[] =
  (Object.keys(STATUS_META) as ShipmentStatus[]).filter((s) => STATUS_META[s].isActive);
