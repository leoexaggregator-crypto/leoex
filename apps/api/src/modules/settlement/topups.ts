import type { SellerAccount } from '../ledger/seller-account.js';
import type { CollectionMethod } from './collections.js';

/**
 * Seller top-ups — the seller's side of "pay what you owe".
 *
 * A seller uploads a slip; nothing moves until someone checks it. Approval
 * books a SELLER_REMITTANCE adjustment (the same thing "record cash" writes),
 * so these helpers only decide *what the seller is told* and *what may be
 * approved*, never how the money is posted.
 */

/** How a seller can say they paid. Cash and the rider are staff-only: a seller cannot upload a slip for either. */
export const TOPUP_METHODS = ['BANK_TRANSFER', 'BANK_DEPOSIT', 'ONLINE', 'CHEQUE'] as const satisfies readonly CollectionMethod[];
export type TopupMethod = (typeof TOPUP_METHODS)[number];

/** Payment older than this is refused: a slip from last year is a mistake, or a re-used slip. */
export const TOPUP_MAX_AGE_DAYS = 120;

/**
 * What the seller owes right now, and how much of it is already on its way.
 *
 * `due` is the posted account — the statement's closing, the figure the
 * weekly bill and the overdue list age — not the credit-limit outstanding.
 * Parcels still on the road are not posted: a COD parcel's charge is handed to
 * the rider at the door, so billing it here asked COD shops to pay every
 * delivery charge twice (seller 7, Oct 2026). It is shown as `on_the_way`.
 * Slips still waiting for review are subtracted for `left_to_pay` only: until
 * someone has seen the money, the balance does not move, but asking the seller
 * to pay it twice is worse.
 */
export function topupSummary(account: SellerAccount, pendingMinor: bigint) {
  const due = account.dueNow.minor;
  const left = due - pendingMinor;
  return {
    currency: account.balance.currency,
    balance_minor: account.balance.minor.toString(),
    due_minor: due.toString(),
    pending_minor: pendingMinor.toString(),
    left_to_pay_minor: (left > 0n ? left : 0n).toString(),
    /** Charges riding on parcels still on the road (negative: will be owed if they are not paid at the door). */
    on_the_way_minor: account.inFlight.minor.toString(),
    /** Of what is due, cash of ours still in the seller's till — after what they have already handed in. */
    in_your_till_minor: (account.counterCash.stillHeld.minor < due ? account.counterCash.stillHeld.minor : due).toString(),
    credit_limit_minor: account.creditLimit.minor.toString(),
    available_minor: account.available?.minor.toString() ?? null,
    blocked: account.blocked,
  };
}

/**
 * Checks a seller-supplied payment date. Returns the reason it is refused,
 * or null. Tomorrow is allowed by a day for time zones; the far past is not.
 */
export function paidOnProblem(paidOn: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(paidOn.getTime())) return 'Enter the date you paid';
  const day = 86_400_000;
  if (paidOn.getTime() > now.getTime() + day) return 'The payment date is in the future';
  if (paidOn.getTime() < now.getTime() - TOPUP_MAX_AGE_DAYS * day) return `That payment is more than ${TOPUP_MAX_AGE_DAYS} days old — contact LEOEX support instead`;
  return null;
}

/** The amount an approval books: what the reviewer says arrived, else what the seller claimed. */
export function approvedAmount(claimedMinor: bigint, receivedMinor: bigint | null | undefined): bigint {
  return receivedMinor != null ? receivedMinor : claimedMinor;
}

/** The reference written onto the adjustment note, so the duplicate check in "record cash" sees top-ups too. */
export function topupReference(topupId: bigint, reference: string | null | undefined): string {
  const ref = reference?.trim();
  return ref ? `${ref} (top-up #${topupId})` : `top-up #${topupId}`;
}
