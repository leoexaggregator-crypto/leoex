/**
 * The canonical shipment status set. Every carrier vocabulary in the world maps
 * into exactly one of these (see the status mapping engine).
 */
export const SHIPMENT_STATUSES = [
  'CREATED',
  'CONFIRMED',
  'PICKUP_REQUESTED',
  'PICKED_UP',
  'PROCESSING',
  'IN_TRANSIT',
  'AT_HUB',
  'OUT_FOR_DELIVERY',
  'DELIVERY_ATTEMPTED',
  'DELIVERED',
  'CANCELLED',
  'FAILED',
  'RETURN_REQUESTED',
  'RETURNING',
  'RETURNED',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export interface StatusMeta {
  /**
   * Monotonic progress rank. A late-arriving event with a lower rank can never
   * move a shipment backwards — this is what makes out-of-order carrier
   * webhooks harmless. Exception statuses share the rank of the point in the
   * journey where they occur.
   */
  readonly rank: number;
  readonly isTerminal: boolean;
  readonly customerVisible: boolean;
  readonly notifyCustomer: boolean;
  readonly notifySeller: boolean;
  /** Whether the shipment is still moving and should be polled for updates. */
  readonly isActive: boolean;
  readonly label: string;
}

export const STATUS_META: Readonly<Record<ShipmentStatus, StatusMeta>> = {
  CREATED:            { rank: 10,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: false, isActive: true,  label: 'Order created' },
  CONFIRMED:          { rank: 20,  isTerminal: false, customerVisible: true,  notifyCustomer: false, notifySeller: false, isActive: true,  label: 'Confirmed' },
  PICKUP_REQUESTED:   { rank: 30,  isTerminal: false, customerVisible: false, notifyCustomer: false, notifySeller: true,  isActive: true,  label: 'Pickup requested' },
  PICKED_UP:          { rank: 40,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: true,  label: 'Picked up' },
  PROCESSING:         { rank: 50,  isTerminal: false, customerVisible: true,  notifyCustomer: false, notifySeller: false, isActive: true,  label: 'Processing' },
  IN_TRANSIT:         { rank: 60,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: false, isActive: true,  label: 'In transit' },
  AT_HUB:             { rank: 65,  isTerminal: false, customerVisible: true,  notifyCustomer: false, notifySeller: false, isActive: true,  label: 'Arrived at hub' },
  OUT_FOR_DELIVERY:   { rank: 80,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: true,  label: 'Out for delivery' },
  DELIVERY_ATTEMPTED: { rank: 85,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: true,  label: 'Delivery attempted' },
  DELIVERED:          { rank: 100, isTerminal: true,  customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: false, label: 'Delivered' },
  RETURN_REQUESTED:   { rank: 86,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: true,  label: 'Return requested' },
  RETURNING:          { rank: 90,  isTerminal: false, customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: true,  label: 'Returning to sender' },
  RETURNED:           { rank: 100, isTerminal: true,  customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: false, label: 'Returned to sender' },
  FAILED:             { rank: 100, isTerminal: true,  customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: false, label: 'Delivery failed' },
  CANCELLED:          { rank: 100, isTerminal: true,  customerVisible: true,  notifyCustomer: true,  notifySeller: true,  isActive: false, label: 'Cancelled' },
};

/**
 * Legal forward transitions. An event proposing a transition outside this map
 * is recorded as an anomaly for an operator rather than applied silently —
 * except for admin-forced overrides, which are always permitted and audited.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<ShipmentStatus, readonly ShipmentStatus[]>> = {
  CREATED:            ['CONFIRMED', 'CANCELLED', 'FAILED'],
  CONFIRMED:          ['PICKUP_REQUESTED', 'PICKED_UP', 'CANCELLED', 'FAILED'],
  PICKUP_REQUESTED:   ['PICKED_UP', 'CANCELLED', 'FAILED'],
  PICKED_UP:          ['PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'RETURN_REQUESTED', 'FAILED'],
  PROCESSING:         ['IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'RETURN_REQUESTED', 'FAILED'],
  IN_TRANSIT:         ['AT_HUB', 'OUT_FOR_DELIVERY', 'IN_TRANSIT', 'RETURN_REQUESTED', 'FAILED'],
  AT_HUB:             ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_REQUESTED', 'FAILED'],
  OUT_FOR_DELIVERY:   ['DELIVERED', 'DELIVERY_ATTEMPTED', 'AT_HUB', 'RETURN_REQUESTED', 'FAILED'],
  DELIVERY_ATTEMPTED: ['OUT_FOR_DELIVERY', 'AT_HUB', 'DELIVERED', 'RETURN_REQUESTED', 'FAILED'],
  RETURN_REQUESTED:   ['RETURNING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
  RETURNING:          ['RETURNED', 'AT_HUB', 'IN_TRANSIT', 'FAILED'],
  DELIVERED:          [],
  RETURNED:           [],
  FAILED:             ['RETURN_REQUESTED', 'RETURNING'],
  CANCELLED:          [],
};

export function isShipmentStatus(value: string): value is ShipmentStatus {
  return (SHIPMENT_STATUSES as readonly string[]).includes(value);
}

export function statusRank(status: ShipmentStatus): number {
  return STATUS_META[status].rank;
}

export function isTerminal(status: ShipmentStatus): boolean {
  return STATUS_META[status].isTerminal;
}

export function canTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}
