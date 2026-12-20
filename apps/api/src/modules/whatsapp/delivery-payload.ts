/**
 * The delivery record as the WhatsApp service reads it.
 *
 * The service maps fields by name, so the names in `DeliveryPayload` are fixed
 * by its contract and not by our own vocabulary — `customer` here is the
 * *recipient* (the person the parcel is going to), because that is who receives
 * the WhatsApp message and who chats with the bot. Our own `customers` table
 * holds senders; a sender's phone is still matched on lookup (a shop asking
 * where its parcel is), but the party named in the payload is always the one
 * the message is about.
 *
 * Every field is optional on their side, so anything we do not hold is sent as
 * null rather than guessed at.
 */
import type { Prisma } from '@prisma/client';
import type { ShipmentStatus } from '@avc/shared-types';
import { canonicalPhone } from '../../common/phone.js';
import { currentStage, reportedServiceStatus, type ServiceStatus } from './whatsapp-status.js';

export interface DeliveryPayload {
  readonly id: number;
  readonly customer_id: number | null;
  readonly customer: { readonly name: string | null; readonly phone: string | null } | null;
  readonly tracking_number: string | null;
  readonly order_number: string | null;
  readonly status: ServiceStatus;
  readonly pickup_address: string | null;
  readonly delivery_address: string | null;
  readonly expected_delivery_date: string | null;
  readonly estimated_time_window: string | null;
  readonly rider: { readonly name: string | null; readonly phone: string | null } | null;
  readonly current_stage: string;
  readonly updated_at: string | null;
  readonly delivered_at: string | null;
}

/** Everything the payload is built from, and nothing more. */
export const DELIVERY_INCLUDE = {
  trackingNumber: { select: { number: true } },
  destAddress: {
    select: { line1: true, line2: true, cityName: true, district: true, postalCode: true, contactName: true, contactPhone: true },
  },
  pickupLocation: {
    select: {
      label: true,
      address: { select: { line1: true, line2: true, cityName: true, district: true, postalCode: true } },
    },
  },
  order: {
    select: {
      sellerReference: true,
      recipient: { select: { id: true, name: true, phone: true } },
      customer: { select: { id: true, name: true, phone: true } },
    },
  },
} satisfies Prisma.ShipmentInclude;

export type DeliveryRow = Prisma.ShipmentGetPayload<{ include: typeof DELIVERY_INCLUDE }>;

type AddressParts = {
  line1: string | null; line2: string | null; cityName: string | null;
  district: string | null; postalCode: string | null;
} | null | undefined;

/** One line, the way it would be written on an envelope. */
export function formatAddress(address: AddressParts): string | null {
  if (!address) return null;
  const parts = [address.line1, address.line2, address.cityName, address.district, address.postalCode]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p);
  // The district repeats the city often enough ("Moratuwa, Colombo") to be
  // worth keeping, but an exact duplicate reads as a mistake.
  const deduped = parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i);
  return deduped.length > 0 ? deduped.join(', ') : null;
}

/**
 * The phone format on the wire between this app and webchat.lk.
 *
 * Ten digits, leading zero, no punctuation — `0771234567`. The bridge accepts
 * it and converts to E.164 itself, which makes this an agreement between two
 * codebases on two servers with nothing but this line and the assertion below
 * holding it in place. If the bridge is ever changed to expect `947…`, this is
 * the constant to change, and the test that names it will fail first.
 */
export const WIRE_PHONE_FORMAT = /^0\d{9}$/;

/** `2026-09-15` — the service shows a date, not a timestamp. */
function dateOnly(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

export function buildDelivery(row: DeliveryRow): DeliveryPayload {
  const status = row.status as ShipmentStatus;
  // The address contact is this parcel's own copy of who receives it, and it is
  // what a failed-delivery correction edits — so it wins over the recipient
  // row, which is shared across every seller that ever sent to that phone.
  const name = row.destAddress.contactName?.trim() || row.order.recipient.name || null;
  const stored = row.destAddress.contactPhone?.trim() || row.order.recipient.phone || null;
  // Sent in one canonical shape (`0771234567`), never as stored. Rows here hold
  // `782552895` and `940766060771` as well, and the service normalises what we
  // send by its own rule — a number it cannot read is a message nobody gets.
  const phone = stored ? canonicalPhone(stored) ?? stored : null;
  // Asserted, not assumed: a number we could canonicalise must leave here in
  // the wire format. One that we could not is passed through as typed — the
  // service will make of it what it can, which beats sending nothing.
  if (phone && canonicalPhone(stored ?? '') && !WIRE_PHONE_FORMAT.test(phone)) {
    throw new Error(`WhatsApp payload phone "${phone}" is not the agreed wire format (0XXXXXXXXX)`);
  }
  return {
    // Shipment ids are well inside the safe integer range, and sending a JSON
    // number rather than a string keeps the service's own casts happy.
    id: Number(row.id),
    customer_id: Number(row.order.recipient.id),
    customer: { name, phone },
    tracking_number: row.trackingNumber?.number ?? null,
    order_number: row.order.sellerReference ?? null,
    status: reportedServiceStatus(status),
    pickup_address: formatAddress(row.pickupLocation?.address) ?? row.pickupLocation?.label ?? null,
    delivery_address: formatAddress(row.destAddress),
    expected_delivery_date: dateOnly(row.etaAt),
    // We quote a delivery date, never a time window: the carriers we hand
    // parcels to do not commit to one, and a window we invented would be read
    // as a promise.
    estimated_time_window: null,
    // Deliberately null. The only rider we record is the one who *collected*
    // the parcel from the seller (on the pickup manifest), which is a
    // different person from whoever delivers it — and publishing their
    // number to recipients would be wrong on both counts.
    rider: null,
    current_stage: currentStage(status),
    updated_at: (row.lastEventAt ?? row.updatedAt).toISOString(),
    delivered_at: row.deliveredAt ? row.deliveredAt.toISOString() : null,
  };
}

export { dateOnly };
