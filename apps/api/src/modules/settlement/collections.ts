import { money } from '@avc/money';
import { postSellerAdjustment, type LedgerTransaction } from '../ledger/ledger.js';

/**
 * Cash coming back *from* a seller.
 *
 * The platform's account with a shop runs both ways. When a sender pays the
 * delivery charge across the counter, the shop takes the whole charge in
 * notes: their own margin is theirs, and the rest is the platform's, sitting
 * in their till. Until it comes back, that is the platform's working capital
 * parked in someone else's drawer.
 *
 * Until now the only thing that could reclaim it was a settlement *deduction*
 * — which works for a shop with enough COD coming the other way, and does
 * nothing at all for a shop whose parcels are all sender-paid. Their statement
 * simply nets negative every cycle and carries forward for ever. There was no
 * way to record "the shop handed the money in", so nobody did.
 *
 * A collection is recorded as an approved **CREDIT adjustment** under this
 * reason code rather than as a new table. That is not a shortcut: adjustments
 * already flow into the derived account balance *and* into the next
 * statement, already carry a two-person approval, and are already audited. A
 * parallel table would have to be taught all three, and the day the two
 * disagreed the seller's balance would stop being explainable.
 */

/** Reason code that marks an adjustment as cash handed back by the seller. */
export const SELLER_REMITTANCE = 'SELLER_REMITTANCE';

/** How the money arrived. Recorded on the note so a payment can be traced. */
export const COLLECTION_METHODS = ['CASH', 'BANK_TRANSFER', 'BANK_DEPOSIT', 'ONLINE', 'CHEQUE', 'RIDER'] as const;
export type CollectionMethod = (typeof COLLECTION_METHODS)[number];

const LABEL: Readonly<Record<CollectionMethod, string>> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  BANK_DEPOSIT: 'Bank deposit',
  ONLINE: 'Online payment',
  CHEQUE: 'Cheque',
  RIDER: 'Handed to rider',
};

/**
 * The note stored on the adjustment.
 *
 * It ends up on the seller's statement line, so it has to read as an
 * explanation to the shop — not as an internal code.
 */
export function collectionNote(method: CollectionMethod, reference?: string | null): string {
  const ref = reference?.trim();
  return `Cash received from you — ${LABEL[method]}${ref ? ` · ${ref}` : ''}`;
}

/**
 * The ledger posting for an approved adjustment. One place decides what a
 * row means to the books, so approval, "record cash" and the balance check's
 * repair can never post the same adjustment two different ways.
 */
export function adjustmentPosting(a: {
  id: bigint; sellerId: number; amountMinor: bigint; currency: string;
  direction: 'CREDIT' | 'DEBIT'; reasonCode: string; note: string | null;
  approvedAt: Date | null; createdAt: Date;
}): LedgerTransaction {
  return postSellerAdjustment({
    adjustmentId: a.id, sellerId: a.sellerId, amount: money(a.amountMinor, a.currency),
    direction: a.direction, cashReceived: a.reasonCode === SELLER_REMITTANCE,
    memo: a.reasonCode === SELLER_REMITTANCE ? null : a.note ?? a.reasonCode,
    postedAt: a.approvedAt ?? a.createdAt,
  });
}
