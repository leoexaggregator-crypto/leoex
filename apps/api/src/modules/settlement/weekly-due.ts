import type { Ageing, OpenItem } from './receivables.js';

/**
 * The weekly bill.
 *
 * The rule the business runs on: whatever a shop owes LEOEX at the start of
 * Monday is payable before 3:00 PM that Monday, Sri Lanka time. A shop that
 * has not paid by then is suspended until it does.
 *
 * "Owes at the start of Monday" is not a second calculation. It is the shop's
 * open items — the unpaid charges left after its payments and earnings were
 * taken off the oldest first — that were posted before Monday 00:00. Charges
 * posted from Monday onward belong to next Monday's bill. Because payments
 * always clear the oldest charge first, paying this week's bill is the same
 * act as clearing those items, and the two can never disagree.
 */

/** Sri Lanka keeps one offset all year. */
const COLOMBO_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Monday, 3:00 PM. */
export const DEADLINE_HOUR = 15;
/** Reminders for the day's bill go out from 9:00 AM that Monday. */
export const REMIND_HOUR = 9;

export interface WeekWindow {
  /** Monday 00:00 Colombo that started the current week. Charges before this are on the bill. */
  readonly cutoff: Date;
  /** That Monday, 3:00 PM Colombo. */
  readonly deadline: Date;
  readonly nextCutoff: Date;
  readonly nextDeadline: Date;
}

export function weekWindow(now: Date): WeekWindow {
  const local = new Date(now.getTime() + COLOMBO_MS);
  // getUTCDay on the shifted clock is the Colombo weekday; Monday = 1.
  const sinceMonday = (local.getUTCDay() + 6) % 7;
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - sinceMonday * DAY_MS;
  const cutoff = new Date(localMidnight - COLOMBO_MS);
  const deadline = new Date(cutoff.getTime() + DEADLINE_HOUR * 60 * 60 * 1000);
  return { cutoff, deadline, nextCutoff: new Date(cutoff.getTime() + 7 * DAY_MS), nextDeadline: new Date(deadline.getTime() + 7 * DAY_MS) };
}

export interface WeeklyDue {
  /** Unpaid charges from before this Monday — what the 3:00 PM deadline is about. */
  readonly billMinor: bigint;
  readonly billItems: readonly OpenItem[];
  readonly deadline: Date;
  /** The deadline has gone and the bill is not cleared. */
  readonly late: boolean;
  /** Charges since Monday 00:00 — next Monday's bill, so far. */
  readonly nextMinor: bigint;
  readonly nextItems: readonly OpenItem[];
  readonly nextDeadline: Date;
}

export function weeklyDue(ageing: Pick<Ageing, 'items'>, now: Date): WeeklyDue {
  const w = weekWindow(now);
  const billItems = ageing.items.filter((i) => i.at < w.cutoff);
  const nextItems = ageing.items.filter((i) => i.at >= w.cutoff);
  const sum = (xs: readonly OpenItem[]) => xs.reduce((a, i) => a + i.openMinor, 0n);
  const billMinor = sum(billItems);
  return {
    billMinor, billItems, deadline: w.deadline,
    late: billMinor > 0n && now >= w.deadline,
    nextMinor: sum(nextItems), nextItems, nextDeadline: w.nextDeadline,
  };
}

/** What the nightly job should do with one shop. Pure, so the rule can be read and tested in one place. */
export type Verdict =
  | { readonly action: 'NONE' }
  | { readonly action: 'REMIND' }
  | { readonly action: 'SUSPEND' }
  | { readonly action: 'HOLD'; readonly why: string }
  | { readonly action: 'LIFT' };

/** The reason written on a shop this rule suspended. It is also how the rule recognises its own suspensions. */
export const AUTO_REASON_PREFIX = 'Weekly payment not received';

/**
 * One day's grace. Finance can reopen a shop this rule suspended for 24 hours
 * so it can keep booking while the money is on its way. The reason written on
 * the reopened shop carries the end time, and the rule reads it back: while it
 * runs the shop is left alone, once it ends an unpaid shop is suspended again.
 */
export const GRACE_PREFIX = 'Weekly payment grace until';
export const GRACE_MS = DAY_MS;

export function graceReason(until: Date): string {
  return `${GRACE_PREFIX} ${until.toISOString()} (${deadlineText(until)})`;
}

/** When a grace written by `graceReason` ends, or null when the reason is not one. */
export function graceUntil(statusReason: string | null | undefined): Date | null {
  if (!statusReason?.startsWith(GRACE_PREFIX)) return null;
  const m = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/.exec(statusReason.slice(GRACE_PREFIX.length));
  const d = m ? new Date(m[0]) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export interface ShopFacts {
  readonly status: string;
  readonly statusReason: string | null;
  readonly due: WeeklyDue;
  /** Slips the shop uploaded that finance has not checked yet. */
  readonly pendingSlipsMinor: bigint;
  /** The statement ties to the balance on screen. */
  readonly ties: boolean;
  readonly lastReminderAt: Date | null;
}

export function verdict(shop: ShopFacts, now: Date, enforceFrom: Date | null): Verdict {
  const w = weekWindow(now);
  const ours = shop.status === 'SUSPENDED' && (shop.statusReason ?? '').startsWith(AUTO_REASON_PREFIX);
  // Paid up: a suspension this rule placed is lifted. One a person placed is theirs to lift.
  if (ours && shop.due.billMinor === 0n) return { action: 'LIFT' };
  if (shop.status !== 'APPROVED' || shop.due.billMinor === 0n) return { action: 'NONE' };
  // The rule only bites for deadlines that fall after it was switched on, so
  // turning it on mid-week never suspends anyone for a Monday already gone.
  if (!enforceFrom || w.deadline < enforceFrom) return { action: 'NONE' };

  if (now < w.deadline) {
    const hour = new Date(now.getTime() + COLOMBO_MS).getUTCHours();
    const reminded = shop.lastReminderAt != null && shop.lastReminderAt >= w.cutoff;
    return hour >= REMIND_HOUR && !reminded ? { action: 'REMIND' } : { action: 'NONE' };
  }
  // Never act on figures that do not tie, and never suspend a shop whose
  // slip covering the bill is sitting in our own queue — that delay is ours.
  const grace = graceUntil(shop.statusReason);
  if (grace && now < grace) return { action: 'HOLD', why: `given one day to pay, until ${deadlineText(grace)}` };
  if (!shop.ties) return { action: 'HOLD', why: 'statement does not tie to the balance' };
  if (shop.pendingSlipsMinor >= shop.due.billMinor) return { action: 'HOLD', why: 'a slip covering the bill is waiting to be checked' };
  return { action: 'SUSPEND' };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Mon 5 Oct, 3:00 PM" in Sri Lanka time. */
export function deadlineText(d: Date): string {
  const l = new Date(d.getTime() + COLOMBO_MS);
  const h = l.getUTCHours(); const m = l.getUTCMinutes();
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][l.getUTCDay()];
  return `${day} ${l.getUTCDate()} ${MONTHS[l.getUTCMonth()]}, ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
