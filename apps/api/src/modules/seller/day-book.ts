import { CUSTOMER_CHARGE_TYPES, sumTypes } from '../../common/charges.js';
import { parcelMoney } from '../../common/parcel-money.js';
import { colomboDayKey, colomboDays } from '../../common/dates.js';

/**
 * The day book — what a shop did on a given day.
 *
 * A seller's question at closing time is not "what is my pipeline"; it is
 * "how many did I send today, how much did I take, and how much of it is
 * mine". None of the existing surfaces answer that: the dashboard counts a
 * lifetime pipeline, COD shows money that is weeks away, and the settlement
 * arrives after the fact. This does, per Colombo calendar day.
 *
 * Two clocks run through it and they are deliberately kept apart:
 *
 *   **booked**    — keyed on when the parcel was handed over the counter.
 *                   This is the shop's own day: parcels, charges, margin, and
 *                   the notes that went into the till.
 *   **delivered** — keyed on when it was actually delivered, which for a
 *                   parcel booked on Monday is usually Wednesday.
 *
 * Folding those into one number is how a day book stops reconciling: takings
 * would move between days every time a carrier was late. So a day carries
 * both, and the totals carry both.
 */

/** One parcel, flattened to everything a day book needs from it. */
export interface DayBookShipment {
  readonly trackingNumber: string;
  /** When the parcel was booked — the shop's day. */
  readonly bookedAt: Date;
  readonly deliveredAt: Date | null;
  readonly status: string;
  readonly branchId: number | null;
  readonly branchName: string | null;
  /** The seller login that booked it, for the per-staff breakdown. */
  readonly bookedByUserId: string | null;
  readonly bookedByName: string | null;
  /** SENDER means the delivery charge was paid across the counter, in cash, that day. */
  readonly deliveryPayer: 'SENDER' | 'RECIPIENT';
  /** The shop's own sale — `orders.codAmountMinor`. Never merged with the charge. */
  readonly goodsMinor: bigint;
  /** What the rider is told to collect: the sale, plus the charge when the recipient pays it. */
  readonly codAmountMinor: bigint;
  readonly codCollectedMinor: bigint;
  readonly codCollectedAt: Date | null;
  readonly charges: readonly { readonly type: string; readonly amountMinor: bigint }[];
}

/** Everything booked in one bucket — a day, a branch, or one member of staff. */
export interface BookedTotals {
  parcels: number;
  delivered: number;
  failed: number;
  returned: number;
  cancelled: number;
  /**
   * The shop's own sales on the parcels booked today. Their money — the
   * platform takes nothing out of it.
   */
  goods_minor: string;
  /**
   * Delivery charges the recipients will hand over at the door. A different
   * thing from the sale, even though the rider collects both together.
   */
  delivery_at_door_minor: string;
  /** Goods + delivery at the door: everything the riders are due to collect. */
  cod_expected_minor: string;
  /** The full delivery charge on them — freight, both margins and any fees. */
  delivery_charges_minor: string;
  /** The seller's own cut inside that charge. */
  margin_minor: string;
  /** Of the charges, the part the sender paid in cash at the counter. */
  counter_cash_minor: string;
  /** Of that cash, the part the next settlement takes back. */
  counter_cash_owed_minor: string;
}

/** Money that actually landed in a bucket, on its own clock. */
export interface DeliveredTotals {
  parcels: number;
  cod_collected_minor: string;
}

export interface DayBookDay {
  date: string;
  booked: BookedTotals;
  delivered: DeliveredTotals;
}

export interface DayBookGroup extends DayBookDay {
  /** Branch id or user id, as a string; null for parcels with neither. */
  id: string | null;
  name: string;
}

export interface DayBook {
  from: string;
  to: string;
  currency: string;
  timezone: 'Asia/Colombo';
  totals: DayBookDay;
  days: DayBookDay[];
  by_branch: DayBookGroup[];
  by_staff: DayBookGroup[];
}

const FAILED_STATUSES = ['FAILED', 'DELIVERY_ATTEMPTED'];
const RETURNED_STATUSES = ['RETURN_REQUESTED', 'RETURNING', 'RETURNED'];

interface Acc {
  parcels: number; delivered: number; failed: number; returned: number; cancelled: number;
  goods: bigint; atDoor: bigint; cod: bigint;
  charges: bigint; margin: bigint; counter: bigint; counterMargin: bigint;
  deliveredParcels: number; codCollected: bigint;
}

const emptyAcc = (): Acc => ({
  parcels: 0, delivered: 0, failed: 0, returned: 0, cancelled: 0,
  goods: 0n, atDoor: 0n, cod: 0n,
  charges: 0n, margin: 0n, counter: 0n, counterMargin: 0n,
  deliveredParcels: 0, codCollected: 0n,
});

const shape = (a: Acc): { booked: BookedTotals; delivered: DeliveredTotals } => ({
  booked: {
    parcels: a.parcels, delivered: a.delivered, failed: a.failed,
    returned: a.returned, cancelled: a.cancelled,
    goods_minor: a.goods.toString(),
    delivery_at_door_minor: a.atDoor.toString(),
    cod_expected_minor: a.cod.toString(),
    delivery_charges_minor: a.charges.toString(),
    margin_minor: a.margin.toString(),
    counter_cash_minor: a.counter.toString(),
    // A reversal on a cancelled parcel can briefly leave the margin above the
    // charge. "We owe you counter cash" is not a thing, so floor it — the same
    // rule the account balance uses.
    counter_cash_owed_minor: (a.counter - a.counterMargin > 0n ? a.counter - a.counterMargin : 0n).toString(),
  },
  delivered: { parcels: a.deliveredParcels, cod_collected_minor: a.codCollected.toString() },
});

/**
 * Adds one parcel's *booking* to a bucket.
 *
 * A cancelled parcel still counts as a line in the day — the counter did the
 * work and the customer was there — but its charge lines have been reversed to
 * zero, so it contributes nothing to the money. That falls out of the
 * arithmetic rather than needing a special case: reversals are negative rows.
 */
function addBooking(acc: Acc, s: DayBookShipment): void {
  acc.parcels += 1;
  if (s.status === 'DELIVERED') acc.delivered += 1;
  else if (FAILED_STATUSES.includes(s.status)) acc.failed += 1;
  else if (RETURNED_STATUSES.includes(s.status)) acc.returned += 1;
  else if (s.status === 'CANCELLED') acc.cancelled += 1;

  // The sale and the delivery charge are two different amounts. The rider may
  // take both in one handful, but a day book that adds them into one figure
  // called "COD" is a day book nobody can check against their own takings.
  const m = parcelMoney({
    goodsMinor: s.goodsMinor,
    collectAtDoorMinor: s.codAmountMinor,
    deliveryPayer: s.deliveryPayer,
    chargeLines: s.charges,
  });
  acc.goods += m.goodsMinor;
  acc.atDoor += m.deliveryAtDoorMinor;
  acc.cod += s.codAmountMinor;
  const charge = m.deliveryChargeMinor;
  const margin = m.sellerMarginMinor;
  acc.charges += charge;
  acc.margin += margin;
  if (s.deliveryPayer === 'SENDER') {
    acc.counter += charge;
    acc.counterMargin += margin;
  }
}

/** Adds one parcel's *delivery* to a bucket. Keyed on a different day than the booking. */
function addDelivery(acc: Acc, s: DayBookShipment): void {
  acc.deliveredParcels += 1;
  acc.codCollected += s.codCollectedMinor;
}

export function buildDayBook(
  shipments: readonly DayBookShipment[],
  opts: { from: string; to: string; currency: string },
): DayBook {
  const days = new Map<string, Acc>();
  const branches = new Map<string, { name: string; acc: Acc }>();
  const staff = new Map<string, { name: string; acc: Acc }>();
  const totals = emptyAcc();

  // Zero-fill first: a day with no parcels is a fact about the shop, and a
  // chart that silently skips it reads as if the shop was busy every day.
  for (const d of colomboDays(opts.from, opts.to)) days.set(d, emptyAcc());

  const bucket = <T extends { acc: Acc }>(
    map: Map<string, T>, key: string, make: () => T,
  ): Acc => {
    let hit = map.get(key);
    if (!hit) { hit = make(); map.set(key, hit); }
    return hit.acc;
  };

  for (const s of shipments) {
    const bookedDay = colomboDayKey(s.bookedAt);
    const inRange = bookedDay >= opts.from && bookedDay <= opts.to;

    if (inRange) {
      addBooking(totals, s);
      let day = days.get(bookedDay);
      if (!day) { day = emptyAcc(); days.set(bookedDay, day); }
      addBooking(day, s);

      const branchKey = s.branchId == null ? '' : String(s.branchId);
      addBooking(bucket(branches, branchKey, () => ({ name: s.branchName ?? 'No branch', acc: emptyAcc() })), s);

      const staffKey = s.bookedByUserId ?? '';
      addBooking(bucket(staff, staffKey, () => ({ name: s.bookedByName ?? 'Not recorded', acc: emptyAcc() })), s);
    }

    // The delivery half runs on its own clock, so a parcel booked before the
    // range but delivered inside it still counts its cash here — and one
    // booked inside but delivered later does not.
    const deliveredDay = s.deliveredAt ? colomboDayKey(s.deliveredAt) : null;
    if (deliveredDay && deliveredDay >= opts.from && deliveredDay <= opts.to) {
      addDelivery(totals, s);
      let day = days.get(deliveredDay);
      if (!day) { day = emptyAcc(); days.set(deliveredDay, day); }
      addDelivery(day, s);

      // Branch and staff attribution follows the booking, not the delivery —
      // the counter that took the parcel is the one that earned it.
      const branchKey = s.branchId == null ? '' : String(s.branchId);
      addDelivery(bucket(branches, branchKey, () => ({ name: s.branchName ?? 'No branch', acc: emptyAcc() })), s);
      const staffKey = s.bookedByUserId ?? '';
      addDelivery(bucket(staff, staffKey, () => ({ name: s.bookedByName ?? 'Not recorded', acc: emptyAcc() })), s);
    }
  }

  const groups = (map: Map<string, { name: string; acc: Acc }>): DayBookGroup[] =>
    [...map.entries()]
      .map(([id, v]) => ({ id: id === '' ? null : id, name: v.name, date: '', ...shape(v.acc) }))
      .sort((a, b) => b.booked.parcels - a.booked.parcels || a.name.localeCompare(b.name));

  return {
    from: opts.from,
    to: opts.to,
    currency: opts.currency,
    timezone: 'Asia/Colombo',
    totals: { date: '', ...shape(totals) },
    days: [...days.entries()]
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([date, acc]) => ({ date, ...shape(acc) })),
    by_branch: groups(branches),
    by_staff: groups(staff),
  };
}
