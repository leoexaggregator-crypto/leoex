import { colomboDayKey, colomboRange } from '../../common/dates.js';

/**
 * When a seller gets paid, and for what.
 *
 * `sellers.settlementCycle` and `sellers.settlementDay` have existed since the
 * schema was written but nothing ever read them: an operator typed two dates
 * into a form for one seller at a time. That makes the schedule whatever the
 * operator remembered on the day, gives the seller nothing to plan against,
 * and is how a shop gets skipped for a fortnight without anyone noticing.
 *
 * This turns the two columns into an actual calendar. Pure, and in Colombo
 * days throughout — a payout "on Monday" means Monday in Sri Lanka.
 */

export type SettlementCycle = 'DAILY' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'ON_DEMAND' | 'THRESHOLD';

/** A payout date and the trading window it settles. */
export interface PayoutSchedule {
  /** The Colombo day the money is sent, `YYYY-MM-DD`. */
  readonly payoutOn: string;
  /** First Colombo day covered, inclusive. */
  readonly from: string;
  /** Last Colombo day covered, inclusive. */
  readonly to: string;
  /** The same window as UTC instants: `[gte, lt)`, for a Prisma filter or `buildStatement`. */
  readonly window: { readonly gte: Date; readonly lt: Date };
}

const DAY = 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** ISO weekday of a `YYYY-MM-DD`: 1 = Monday … 7 = Sunday. */
const isoDow = (day: string) => ((new Date(parse(day)).getUTCDay() + 6) % 7) + 1;

/**
 * A fixed Monday, so "every other week" means the same weeks for every seller
 * regardless of when their account was opened. Two shops on BIWEEKLY are paid
 * on the same days, which is what makes a payout run reviewable.
 */
const BIWEEKLY_ANCHOR = parse('1970-01-05'); // a Monday

/** How many whole days a cycle covers. Null when the cycle has no calendar. */
export function cycleLengthDays(cycle: SettlementCycle): number | null {
  switch (cycle) {
    case 'DAILY': return 1;
    case 'WEEKLY': return 7;
    case 'BIWEEKLY': return 14;
    // A month is not a fixed number of days; MONTHLY is handled by calendar.
    case 'MONTHLY': return null;
    default: return null;
  }
}

/** True when the cycle runs on a calendar rather than when someone asks. */
export function isScheduled(cycle: SettlementCycle): boolean {
  return cycle === 'DAILY' || cycle === 'WEEKLY' || cycle === 'BIWEEKLY' || cycle === 'MONTHLY';
}

/** Whether `day` is a payout day for this cycle. */
function isPayoutDay(day: string, cycle: SettlementCycle, settlementDay: number | null): boolean {
  switch (cycle) {
    case 'DAILY':
      return true;
    case 'WEEKLY':
      return isoDow(day) === (settlementDay ?? 1);
    case 'BIWEEKLY': {
      if (isoDow(day) !== (settlementDay ?? 1)) return false;
      // Anchored so the alternating weeks are the same for everyone.
      return Math.floor((parse(day) - BIWEEKLY_ANCHOR) / (7 * DAY)) % 2 === 0;
    }
    case 'MONTHLY':
      return new Date(parse(day)).getUTCDate() === Math.min(settlementDay ?? 1, 28);
    default:
      return false;
  }
}

/** The window a payout on `payoutOn` settles: the completed cycle before it. */
function periodFor(payoutOn: string, cycle: SettlementCycle): { from: string; to: string } {
  // Always ends the day *before* the payout: a day is only settled once it is
  // over, so nothing booked on payout morning is half-counted.
  const to = ymd(parse(payoutOn) - DAY);
  if (cycle === 'MONTHLY') {
    const end = new Date(parse(to));
    return { from: `${end.toISOString().slice(0, 7)}-01`, to };
  }
  const length = cycleLengthDays(cycle) ?? 7;
  return { from: ymd(parse(to) - (length - 1) * DAY), to };
}

const schedule = (payoutOn: string, cycle: SettlementCycle): PayoutSchedule => {
  const { from, to } = periodFor(payoutOn, cycle);
  return { payoutOn, from, to, window: colomboRange(from, to) };
};

/**
 * The next payout on or after `asOf`.
 *
 * "On or after" rather than "after": if today is the payout day and the run has
 * not happened yet, today is still the answer — a seller checking at 9am on
 * payout morning should be told "today", not "next week".
 *
 * Null for ON_DEMAND and THRESHOLD, which have no calendar by definition.
 */
export function nextPayout(
  cycle: SettlementCycle,
  settlementDay: number | null,
  asOf: Date = new Date(),
): PayoutSchedule | null {
  if (!isScheduled(cycle)) return null;
  let day = colomboDayKey(asOf);
  // A month is the longest gap between payout days, so 31 days is always enough.
  for (let i = 0; i <= 31; i += 1) {
    if (isPayoutDay(day, cycle, settlementDay)) return schedule(day, cycle);
    day = ymd(parse(day) + DAY);
  }
  return null;
}

/**
 * The most recent payout that is already due — the one a run should be
 * producing now. Null when none has come round yet, or the cycle has no
 * calendar.
 */
export function lastDuePayout(
  cycle: SettlementCycle,
  settlementDay: number | null,
  asOf: Date = new Date(),
): PayoutSchedule | null {
  if (!isScheduled(cycle)) return null;
  let day = colomboDayKey(asOf);
  for (let i = 0; i <= 31; i += 1) {
    if (isPayoutDay(day, cycle, settlementDay)) return schedule(day, cycle);
    day = ymd(parse(day) - DAY);
  }
  return null;
}

/** Plain English for a seller: "Every Monday", "On the 1st of each month". */
export function describeCycle(cycle: SettlementCycle, settlementDay: number | null): string {
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  switch (cycle) {
    case 'DAILY': return 'Every day';
    case 'WEEKLY': return `Every ${days[(settlementDay ?? 1) - 1]}`;
    case 'BIWEEKLY': return `Every other ${days[(settlementDay ?? 1) - 1]}`;
    case 'MONTHLY': {
      const d = Math.min(settlementDay ?? 1, 28);
      const suffix = d === 1 ? 'st' : d === 2 ? 'nd' : d === 3 ? 'rd' : 'th';
      return `On the ${d}${suffix} of each month`;
    }
    case 'THRESHOLD': return 'Whenever the balance passes the payout threshold';
    default: return 'On request';
  }
}
