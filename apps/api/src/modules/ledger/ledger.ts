import { money, sum, toDecimalString, type Money } from '@avc/money';

/**
 * The double-entry ledger.
 *
 * Every financial fact is an immutable pair of legs. Balances are derived by
 * query, never stored as a mutable column — which is what makes COD
 * reconciliation, settlement disputes and after-the-fact corrections survivable.
 * A platform that increments a `balance` column cannot answer "why is this
 * number what it is" six weeks later; this one can.
 */

export type AccountCode =
  | 'CARRIER_COD_RECEIVABLE'
  | 'PLATFORM_CASH'
  | 'SELLER_PAYABLE'
  | 'CARRIER_PAYABLE'
  | 'PLATFORM_REVENUE'
  | 'SELLER_WALLET'
  | 'COD_VARIANCE'
  /** Carrier charges the platform absorbs (return legs) — an expense, not pass-through freight. */
  | 'CARRIER_EXPENSE';

export type AccountType = 'ASSET' | 'LIABILITY' | 'INCOME' | 'EXPENSE';

export const ACCOUNT_TYPES: Readonly<Record<AccountCode, AccountType>> = {
  CARRIER_COD_RECEIVABLE: 'ASSET',
  PLATFORM_CASH: 'ASSET',
  SELLER_PAYABLE: 'LIABILITY',
  CARRIER_PAYABLE: 'LIABILITY',
  PLATFORM_REVENUE: 'INCOME',
  SELLER_WALLET: 'LIABILITY',
  COD_VARIANCE: 'EXPENSE',
  CARRIER_EXPENSE: 'EXPENSE',
};

export interface AccountRef {
  readonly code: AccountCode;
  /** Sub-account owner, e.g. seller 14 or courier 7. Null for platform-wide. */
  readonly ownerType?: 'SELLER' | 'COURIER' | null;
  readonly ownerId?: number | null;
}

export interface LedgerLeg {
  readonly debit: AccountRef;
  readonly credit: AccountRef;
  readonly amount: Money;
  readonly memo: string;
}

export interface LedgerTransaction {
  readonly transactionId: string;
  readonly sourceType: string;
  readonly sourceId: bigint | number;
  readonly legs: readonly LedgerLeg[];
  readonly postedAt: Date;
}

export class LedgerError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'LedgerError';
  }
}

export const accountKey = (ref: AccountRef): string =>
  `${ref.code}:${ref.ownerType ?? 'PLATFORM'}:${ref.ownerId ?? 0}`;

/**
 * Rejects a transaction that is not internally consistent.
 *
 * Every leg must be non-zero, single-currency, and must not debit and credit
 * the same account (a no-op that hides a bug). Called before any write, so a
 * malformed posting never reaches the database.
 */
export function assertBalanced(txn: LedgerTransaction): void {
  if (txn.legs.length === 0) {
    throw new LedgerError('Transaction has no legs', 'EMPTY_TRANSACTION');
  }
  const currencies = new Set(txn.legs.map((l) => l.amount.currency));
  if (currencies.size > 1) {
    throw new LedgerError(
      `Transaction mixes currencies: ${[...currencies].join(', ')}`,
      'MIXED_CURRENCY',
    );
  }
  for (const leg of txn.legs) {
    if (leg.amount.minor === 0n) {
      throw new LedgerError(`Zero-amount leg: "${leg.memo}"`, 'ZERO_LEG');
    }
    if (leg.amount.minor < 0n) {
      throw new LedgerError(
        `Negative leg "${leg.memo}" — reverse the debit and credit instead of negating`,
        'NEGATIVE_LEG',
      );
    }
    if (accountKey(leg.debit) === accountKey(leg.credit)) {
      throw new LedgerError(`Leg "${leg.memo}" debits and credits the same account`, 'SELF_TRANSFER');
    }
  }
}

/** Net movement per account across a set of transactions. Debit positive. */
export function accountBalances(
  transactions: readonly LedgerTransaction[],
  currency: string,
): Map<string, Money> {
  const balances = new Map<string, Money>();
  const bump = (key: string, delta: bigint) => {
    const current = balances.get(key) ?? money(0n, currency);
    balances.set(key, money(current.minor + delta, currency));
  };
  for (const txn of transactions) {
    for (const leg of txn.legs) {
      bump(accountKey(leg.debit), leg.amount.minor);
      bump(accountKey(leg.credit), -leg.amount.minor);
    }
  }
  return balances;
}

/** Whole-ledger invariant: debits equal credits, so the sum is always zero. */
export function ledgerSumsToZero(transactions: readonly LedgerTransaction[], currency: string): boolean {
  const total = [...accountBalances(transactions, currency).values()]
    .reduce((acc, m) => acc + m.minor, 0n);
  return total === 0n;
}

// ─── Posting recipes ───────────────────────────────────────────────────────

export interface CodCollectionInput {
  readonly shipmentId: bigint | number;
  readonly sellerId: number;
  readonly courierId: number;
  /** Total cash the rider takes from the customer. */
  readonly codCollected: Money;
  /** Freight owed to the carrier. */
  readonly courierCost: Money;
  readonly platformMargin: Money;
  readonly sellerMargin: Money;
  readonly codFee: Money;
  /** Fees the customer paid the platform inside the delivery charge (pickup, insurance, packaging…). */
  readonly platformFees?: Money;
  readonly postedAt: Date;
}

/**
 * Posts a COD delivery.
 *
 * The money the carrier holds is ours to distribute: the seller is owed the
 * goods value plus their margin less our fees, the carrier is owed freight, and
 * the platform keeps its margin and the COD handling fee. Note what is *not*
 * here — nothing marks the seller as payable-in-cash. That happens only once
 * the carrier actually remits, which is the control that stops the platform
 * paying out money it has not received.
 */
export function postCodCollection(input: CodCollectionInput): LedgerTransaction {
  const currency = input.codCollected.currency;
  const seller: AccountRef = { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId };
  const carrierReceivable: AccountRef = { code: 'CARRIER_COD_RECEIVABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const carrierPayable: AccountRef = { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const revenue: AccountRef = { code: 'PLATFORM_REVENUE' };

  const fees = input.platformFees?.minor ?? 0n;
  const charges = input.courierCost.minor + input.platformMargin.minor + input.codFee.minor + fees;
  const sellerShare = money(input.codCollected.minor - charges, currency);

  // A zero leg is a bug in the ledger's eyes, so each is added only when it carries money.
  const legs: LedgerLeg[] = [];
  if (sellerShare.minor > 0n) legs.push({ debit: carrierReceivable, credit: seller, amount: sellerShare, memo: 'Seller share of COD' });
  // Underwater COD (a seller-paid parcel whose goods value is below the
  // delivery charge): the cash does not cover freight and margin, so the
  // seller owes the difference. It is booked as a debit on their payable and
  // netted at settlement — refusing to post would stall the delivery itself.
  if (sellerShare.minor < 0n) legs.push({ debit: seller, credit: carrierReceivable, amount: money(-sellerShare.minor, currency), memo: 'Seller owes delivery charge shortfall' });
  if (input.courierCost.minor > 0n) legs.push({ debit: carrierReceivable, credit: carrierPayable, amount: input.courierCost, memo: 'Freight owed to carrier' });
  if (input.platformMargin.minor > 0n) legs.push({ debit: carrierReceivable, credit: revenue, amount: input.platformMargin, memo: 'Platform margin' });
  if (input.codFee.minor > 0n) legs.push({ debit: carrierReceivable, credit: revenue, amount: input.codFee, memo: 'COD handling fee' });
  if (fees > 0n) legs.push({ debit: carrierReceivable, credit: revenue, amount: money(fees, currency), memo: 'Customer fees (pickup, insurance, packaging)' });

  const txn: LedgerTransaction = {
    transactionId: `cod-collect-${input.shipmentId}`,
    sourceType: 'SHIPMENT',
    sourceId: input.shipmentId,
    legs,
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

export interface RemittanceInput {
  readonly remittanceId: bigint | number;
  readonly courierId: number;
  readonly expected: Money;
  readonly received: Money;
  readonly postedAt: Date;
  /** Variance within this is absorbed silently; beyond it, a dispute is raised. */
  readonly toleranceMinor?: bigint;
  /**
   * Freight the carrier kept out of this remittance instead of invoicing for
   * it — the normal arrangement in Sri Lanka.
   *
   * Without this the cash is short by exactly the freight and the shortfall
   * lands in COD_VARIANCE, so every honest remittance from such a carrier
   * imports as a dispute while their payable never closes. Booked here as what
   * it is: a payment of their freight bill out of our money they were holding.
   */
  readonly freightNettedMinor?: bigint;
}

export interface RemittanceResult {
  readonly transaction: LedgerTransaction;
  readonly varianceMinor: bigint;
  readonly requiresDispute: boolean;
}

/**
 * Posts a carrier remittance and classifies any shortfall.
 *
 * A short payment is never quietly absorbed into seller payouts. It lands in
 * COD_VARIANCE, where it stays visible until someone resolves it — which is the
 * difference between discovering a carrier is short-paying in week two and
 * discovering it in month six.
 */
export function postRemittance(input: RemittanceInput): RemittanceResult {
  const currency = input.received.currency;
  const tolerance = input.toleranceMinor ?? 0n;
  const netted = input.freightNettedMinor ?? 0n;
  // The carrier owed us `expected` and settled it two ways: cash in, and their
  // own freight bill kept back. Only what neither covers is a variance.
  const variance = input.expected.minor - input.received.minor - netted;

  const carrierReceivable: AccountRef = { code: 'CARRIER_COD_RECEIVABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const legs: LedgerLeg[] = [];
  if (input.received.minor > 0n) {
    legs.push({ debit: { code: 'PLATFORM_CASH' }, credit: carrierReceivable, amount: input.received, memo: 'Carrier remittance received' });
  }
  if (netted > 0n) {
    legs.push({
      debit: { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId },
      credit: carrierReceivable,
      amount: money(netted, currency),
      memo: 'Freight the carrier kept out of this remittance',
    });
  }

  if (variance > 0n) {
    legs.push({
      debit: { code: 'COD_VARIANCE' },
      credit: carrierReceivable,
      amount: money(variance, currency),
      memo: 'Remittance shortfall pending resolution',
    });
  } else if (variance < 0n) {
    legs.push({
      debit: carrierReceivable,
      credit: { code: 'COD_VARIANCE' },
      amount: money(-variance, currency),
      memo: 'Remittance overpayment pending resolution',
    });
  }

  const transaction: LedgerTransaction = {
    transactionId: `remittance-${input.remittanceId}`,
    sourceType: 'COD_REMITTANCE',
    sourceId: input.remittanceId,
    legs,
    postedAt: input.postedAt,
  };
  assertBalanced(transaction);

  const absVariance = variance < 0n ? -variance : variance;
  return { transaction, varianceMinor: variance, requiresDispute: absVariance > tolerance };
}

export interface SettlementPayoutInput {
  readonly settlementId: bigint | number;
  readonly sellerId: number;
  readonly net: Money;
  readonly postedAt: Date;
}

export function postSettlementPayout(input: SettlementPayoutInput): LedgerTransaction {
  const txn: LedgerTransaction = {
    transactionId: `settlement-${input.settlementId}`,
    sourceType: 'SETTLEMENT',
    sourceId: input.settlementId,
    legs: [{
      debit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId },
      credit: { code: 'PLATFORM_CASH' },
      amount: input.net,
      memo: 'Settlement paid to seller',
    }],
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

export interface PrepaidDeliveryInput {
  readonly shipmentId: bigint | number;
  readonly sellerId: number;
  readonly courierId: number;
  /** Freight owed to the carrier. */
  readonly courierCost: Money;
  readonly platformMargin: Money;
  readonly platformFees?: Money;
  readonly postedAt: Date;
}

/**
 * Posts a delivered parcel the customer paid for in advance (no COD).
 *
 * Nothing was collected on our behalf, so the seller now owes the delivery
 * charge — freight to the carrier and margin plus fees to the platform. The
 * seller's own margin, if any, was theirs the moment the customer paid them
 * and never touches the ledger. Recorded as a debit on the seller's payable,
 * which the next settlement nets against their COD credits.
 */
export function postPrepaidDelivery(input: PrepaidDeliveryInput): LedgerTransaction {
  const currency = input.courierCost.currency;
  const seller: AccountRef = { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId };
  const carrierPayable: AccountRef = { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const revenue: AccountRef = { code: 'PLATFORM_REVENUE' };
  const platform = input.platformMargin.minor + (input.platformFees?.minor ?? 0n);
  const legs: LedgerLeg[] = [];
  if (input.courierCost.minor > 0n) legs.push({ debit: seller, credit: carrierPayable, amount: input.courierCost, memo: 'Freight owed to carrier (prepaid parcel)' });
  if (platform > 0n) legs.push({ debit: seller, credit: revenue, amount: money(platform, currency), memo: 'Platform margin and fees (prepaid parcel)' });
  const txn: LedgerTransaction = {
    transactionId: `delivery-${input.shipmentId}`,
    sourceType: 'SHIPMENT',
    sourceId: input.shipmentId,
    legs,
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

export interface ReturnFeeInput {
  readonly shipmentId: bigint | number;
  readonly sellerId: number;
  readonly courierId?: number | null;
  /** What the seller is charged for the return (zero when waived or carrier at fault). */
  readonly fee: Money;
  /** What the carrier bills us for the return leg — an expense the platform absorbs. */
  readonly courierCost?: Money;
  readonly postedAt: Date;
}

/**
 * Posts an accepted return: the seller owes the return fee (platform income)
 * and the carrier is owed its return charge (platform expense). Both legs are
 * optional because either side can be zero — a waived fee still has a
 * carrier cost, and a manual carrier may charge nothing.
 */
export function postReturnFee(input: ReturnFeeInput): LedgerTransaction {
  const legs: LedgerLeg[] = [];
  if (input.fee.minor > 0n) {
    legs.push({
      debit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId },
      credit: { code: 'PLATFORM_REVENUE' },
      amount: input.fee,
      memo: 'Return handling fee',
    });
  }
  if (input.courierCost && input.courierCost.minor > 0n && input.courierId != null) {
    legs.push({
      debit: { code: 'CARRIER_EXPENSE' },
      credit: { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId },
      amount: input.courierCost,
      memo: 'Carrier return charge',
    });
  }
  const txn: LedgerTransaction = {
    transactionId: `return-fee-${input.shipmentId}`,
    sourceType: 'RETURN',
    sourceId: input.shipmentId,
    legs,
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

export interface SellerAdjustmentInput {
  readonly adjustmentId: bigint | number;
  readonly sellerId: number;
  readonly amount: Money;
  readonly direction: 'CREDIT' | 'DEBIT';
  /** Cash the seller handed back (reason SELLER_REMITTANCE) — money that actually arrived. */
  readonly cashReceived: boolean;
  readonly memo?: string | null;
  readonly postedAt: Date;
}

/**
 * An approved adjustment on a seller's account.
 *
 * Adjustments reached the derived balance and the statement but never the
 * ledger, so recorded cash left PLATFORM_CASH short by every rupee a shop
 * handed in, and SELLER_PAYABLE disagreed with the balance by the same amount.
 *
 *   cash received — Dr PLATFORM_CASH,    Cr SELLER_PAYABLE (their debt goes down)
 *   other credit  — Dr PLATFORM_REVENUE, Cr SELLER_PAYABLE (we give up income)
 *   debit         — Dr SELLER_PAYABLE,   Cr PLATFORM_REVENUE
 */
export function postSellerAdjustment(input: SellerAdjustmentInput): LedgerTransaction {
  const seller: AccountRef = { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId };
  const other: AccountRef = input.cashReceived ? { code: 'PLATFORM_CASH' } : { code: 'PLATFORM_REVENUE' };
  if (input.cashReceived && input.direction !== 'CREDIT') {
    throw new LedgerError('Cash received from a seller can only be a credit', 'INVALID_ADJUSTMENT');
  }
  const memo = input.cashReceived ? 'Cash received from seller'
    : input.direction === 'CREDIT' ? 'Adjustment credited to seller' : 'Adjustment charged to seller';
  const txn: LedgerTransaction = {
    transactionId: `adjustment-${input.adjustmentId}`,
    sourceType: 'ADJUSTMENT',
    sourceId: input.adjustmentId,
    legs: [input.direction === 'CREDIT'
      ? { debit: other, credit: seller, amount: input.amount, memo: input.memo ? `${memo} — ${input.memo}` : memo }
      : { debit: seller, credit: other, amount: input.amount, memo: input.memo ? `${memo} — ${input.memo}` : memo }],
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

/** Reverses a return fee the seller was charged (waived after the fact). The carrier's charge stands. */
export function postReturnFeeWaiver(input: { shipmentId: bigint | number; sellerId: number; fee: Money; postedAt: Date }): LedgerTransaction {
  const txn: LedgerTransaction = {
    transactionId: `return-fee-waive-${input.shipmentId}`,
    sourceType: 'RETURN',
    sourceId: input.shipmentId,
    legs: [{
      debit: { code: 'PLATFORM_REVENUE' },
      credit: { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId },
      amount: input.fee,
      memo: 'Return fee waived',
    }],
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

// ─── The carrier side of the book ──────────────────────────────────────────

/** How a delivery company's freight bill was discharged. Mirrors the Prisma enum. */
export type CarrierPaymentMethod = 'BANK_TRANSFER' | 'CASH' | 'CHEQUE' | 'NETTED_OFF_COD' | 'WRITE_OFF';

export interface CarrierPaymentInput {
  readonly paymentId: bigint | number;
  readonly courierId: number;
  readonly amount: Money;
  readonly method: CarrierPaymentMethod;
  readonly postedAt: Date;
  readonly reference?: string;
}

/**
 * Posts a payment to a delivery company.
 *
 * This is the leg that was missing. Every delivered parcel credits
 * CARRIER_PAYABLE with the freight, and until this recipe existed nothing ever
 * debited it — so "what do we owe DEX" grew monotonically and could not be
 * answered from the books. Three ways the bill is actually discharged, and
 * each moves a different second account:
 *
 *   cash out       — we transfer, PLATFORM_CASH falls.
 *   netted off COD — they keep it from money of ours they were holding, so the
 *                    receivable clears instead. No cash moves at all, which is
 *                    why booking it as a cash payment would overstate both
 *                    sides.
 *   written off    — a bill we are not going to pay (a credit note, a carrier
 *                    that folded). A liability that disappears is income.
 */
export function postCarrierPayment(input: CarrierPaymentInput): LedgerTransaction {
  const payable: AccountRef = { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const credit: AccountRef =
    input.method === 'NETTED_OFF_COD' ? { code: 'CARRIER_COD_RECEIVABLE', ownerType: 'COURIER', ownerId: input.courierId }
    : input.method === 'WRITE_OFF' ? { code: 'PLATFORM_REVENUE' }
    : { code: 'PLATFORM_CASH' };
  const memo =
    input.method === 'NETTED_OFF_COD' ? 'Carrier kept its freight out of COD it held'
    : input.method === 'WRITE_OFF' ? 'Carrier bill written off'
    : 'Paid to carrier';

  const txn: LedgerTransaction = {
    transactionId: `carrier-payment-${input.paymentId}`,
    sourceType: 'CARRIER_PAYMENT',
    sourceId: input.paymentId,
    legs: [{ debit: payable, credit, amount: input.amount, memo: input.reference ? `${memo} (${input.reference})` : memo }],
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

/** Who carries the cost of a parcel the carrier moved but never delivered. */
export type OutboundLegBilling = 'FULL' | 'FREIGHT_ONLY' | 'NONE';

export interface UndeliveredLegInput {
  readonly shipmentId: bigint | number;
  readonly sellerId: number;
  readonly courierId: number;
  /** Freight for the outbound leg — owed to the carrier whatever we decide to bill. */
  readonly courierCost: Money;
  readonly platformMargin: Money;
  readonly platformFees?: Money;
  readonly billing: OutboundLegBilling;
  readonly postedAt: Date;
}

/**
 * Posts the outbound leg of a parcel that went out and came back.
 *
 * A returned parcel was never delivered, so neither delivery recipe ever ran
 * for it — and the freight the carrier flew it on went nowhere in the books
 * even though the carrier will bill us for it regardless. That is the whole
 * point of this recipe: the carrier is owed either way, and only *who absorbs
 * it* is a policy choice.
 *
 *   FULL         — the seller owes the whole delivery charge. Their parcel,
 *                  their recipient who would not take it.
 *   FREIGHT_ONLY — the seller covers what the carrier charged; the platform
 *                  takes no margin on a delivery that did not happen.
 *   NONE         — the platform absorbs it as an expense. Used when the
 *                  failure was ours or the carrier's.
 */
export function postUndeliveredLeg(input: UndeliveredLegInput): LedgerTransaction {
  const currency = input.courierCost.currency;
  const seller: AccountRef = { code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: input.sellerId };
  const carrierPayable: AccountRef = { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: input.courierId };
  const legs: LedgerLeg[] = [];

  if (input.courierCost.minor > 0n) {
    legs.push(input.billing === 'NONE'
      ? { debit: { code: 'CARRIER_EXPENSE' }, credit: carrierPayable, amount: input.courierCost, memo: 'Outbound freight on an undelivered parcel (absorbed)' }
      : { debit: seller, credit: carrierPayable, amount: input.courierCost, memo: 'Outbound freight on an undelivered parcel' });
  }
  if (input.billing === 'FULL') {
    const platform = input.platformMargin.minor + (input.platformFees?.minor ?? 0n);
    if (platform > 0n) {
      legs.push({ debit: seller, credit: { code: 'PLATFORM_REVENUE' }, amount: money(platform, currency), memo: 'Platform margin and fees on an undelivered parcel' });
    }
  }

  const txn: LedgerTransaction = {
    transactionId: `outbound-${input.shipmentId}`,
    sourceType: 'SHIPMENT',
    sourceId: input.shipmentId,
    legs,
    postedAt: input.postedAt,
  };
  assertBalanced(txn);
  return txn;
}

/** What we still owe a delivery company across a set of transactions. */
export function carrierPayable(
  transactions: readonly LedgerTransaction[],
  courierId: number,
  currency: string,
): Money {
  const key = accountKey({ code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: courierId });
  const balance = accountBalances(transactions, currency).get(key);
  // A liability: credits raise it, so the debit-positive balance is negative.
  return money(balance ? -balance.minor : 0n, currency);
}

/**
 * Reverses a transaction by posting its mirror image.
 *
 * A settlement or a COD posting is never edited or deleted. Correcting it means
 * adding a compensating entry, so the original remains visible in the audit
 * trail and the reason for the correction is recorded alongside it.
 */
export function reverse(txn: LedgerTransaction, at: Date, reason: string): LedgerTransaction {
  const reversed: LedgerTransaction = {
    transactionId: `reverse-${txn.transactionId}`,
    sourceType: txn.sourceType,
    sourceId: txn.sourceId,
    legs: txn.legs.map((leg) => ({
      debit: leg.credit,
      credit: leg.debit,
      amount: leg.amount,
      memo: `Reversal: ${leg.memo} (${reason})`,
    })),
    postedAt: at,
  };
  assertBalanced(reversed);
  return reversed;
}

/** Seller payable across a set of transactions — the settlement input. */
export function sellerPayable(
  transactions: readonly LedgerTransaction[],
  sellerId: number,
  currency: string,
): Money {
  const key = accountKey({ code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: sellerId });
  const balance = accountBalances(transactions, currency).get(key);
  // SELLER_PAYABLE is a liability: credits increase it, so the balance is
  // negative in debit-positive terms. Flip the sign for the caller.
  return money(balance ? -balance.minor : 0n, currency);
}

export function outstandingCod(
  transactions: readonly LedgerTransaction[],
  courierId: number,
  currency: string,
): Money {
  const key = accountKey({ code: 'CARRIER_COD_RECEIVABLE', ownerType: 'COURIER', ownerId: courierId });
  return accountBalances(transactions, currency).get(key) ?? money(0n, currency);
}

export function platformRevenue(transactions: readonly LedgerTransaction[], currency: string): Money {
  const balance = accountBalances(transactions, currency).get(accountKey({ code: 'PLATFORM_REVENUE' }));
  return money(balance ? -balance.minor : 0n, currency);
}

export { sum as sumMoney };
