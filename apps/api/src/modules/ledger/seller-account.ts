import { money, zero, type Money } from '@avc/money';

/**
 * A seller's running account with the platform, and the credit it is checked
 * against.
 *
 * Derived, never stored. The number a seller is blocked on has to be
 * explainable line by line six weeks later — "your balance column said so" is
 * not an answer anyone can act on — so this is computed from the same charge
 * lines, COD rows and adjustments the settlement statement is built from. A
 * seller's statement and their credit position can therefore never disagree.
 *
 * Sign convention follows the settlement: **positive means the platform owes
 * the seller**, negative means the seller owes the platform.
 */

export interface SellerAccountInput {
  readonly currency: string;
  /** Zero means no limit. */
  readonly creditLimit: Money;
  /** Delivery charges on every open parcel — freight, platform margin, seller margin and customer fees. */
  readonly deliveryCharges: Money;
  /** The seller's own margin, credited straight back: it was never ours. */
  readonly sellerMargin: Money;
  /** COD and return fees, which the delivery charge does not include. */
  readonly serviceFees: Money;
  /**
   * Cash collected from recipients on open parcels.
   *
   * Counted from the moment the rider collects rather than when the carrier
   * remits to us. The alternative punishes sellers for our carrier's
   * remittance lag: a shop would stop being able to book because a courier
   * had not paid us yet, which is not a fact about that shop's credit. The
   * platform's exposure to a slow carrier is real but it is a different
   * number — that is what the seller's unsettled-COD risk limit is for.
   */
  readonly codCollected: Money;
  /** Approved, not-yet-settled adjustments, netted: credits positive, debits negative. */
  readonly adjustments: Money;
  /**
   * What the last statement could not pay, carried into the next one.
   *
   * Negative: the seller owes it. It belongs in the balance because the
   * parcels that produced it have already left the open set — they are on a
   * settlement — so without this the debt exists on the statement and nowhere
   * else, and the credit limit would not see it. Only the newest live
   * statement's figure is ever passed: the run that consumes it writes a new
   * one, so it can never be counted twice.
   */
  readonly carryForward?: Money;
  /**
   * Statements already run but not yet paid. Their parcels and adjustments
   * have left the open set, while the money is still ours to send — without
   * this a shop owed Rs 10,000 read "all square" between the run and the
   * transfer, and lost that much credit headroom.
   */
  readonly awaitingPayout?: Money;
  /**
   * Of `deliveryCharges`, the slice on parcels the sender paid for where the
   * parcel was handed in — cash the seller physically took across the counter.
   * Informational: it refines what the balance is made of without changing it.
   */
  readonly senderPaidCharges?: Money;
  /** Of `sellerMargin`, the part sitting inside those same parcels. */
  readonly senderPaidMargin?: Money;
  /**
   * Of the balance, the net of parcels still on the road: their delivery
   * charges and fees less the seller's margin, usually negative.
   *
   * Nothing on them is posted yet — the ledger books a parcel on delivery, a
   * return or a failure — so none of it is payable. The credit limit still
   * counts it (a failed delivery leaves it owed), but asking a shop to pay for
   * a COD parcel whose recipient will hand the charge to the rider tomorrow is
   * asking them to pay it twice. Same rule as the statement's "in flight".
   */
  readonly inFlight?: Money;
  /**
   * Cash the seller has handed in (approved slips and "record cash") that no
   * statement has netted off yet. Lets the counter-cash figure say how much of
   * our money is still in the till, not how much ever passed through it.
   */
  readonly paidIn?: Money;
}

export interface SellerAccount {
  /** Positive: the platform owes the seller. Negative: the seller owes the platform. */
  readonly balance: Money;
  /** What the seller owes, parcels on the road included. Zero when the balance is in their favour. What the credit limit reads. */
  readonly outstanding: Money;
  /** Of `balance`, the net on parcels still on the road — not posted, not payable yet. */
  readonly inFlight: Money;
  /** `balance − inFlight`: the posted account, equal to the statement's closing balance. */
  readonly payableNow: Money;
  /** What the seller has to pay today. Zero when `payableNow` is in their favour. */
  readonly dueNow: Money;
  readonly creditLimit: Money;
  /** Headroom left before bookings stop. Null when no limit is set. */
  readonly available: Money | null;
  /** True once the limit is set and already used up. */
  readonly blocked: boolean;
  readonly breakdown: {
    readonly deliveryCharges: Money;
    readonly sellerMargin: Money;
    readonly serviceFees: Money;
    readonly codCollected: Money;
    readonly adjustments: Money;
    readonly carryForward: Money;
    readonly awaitingPayout: Money;
  };
  /**
   * The cash the seller is holding on our behalf.
   *
   * When the sender pays at the counter, the shop takes the whole delivery
   * charge in notes. Part of it is their own margin and part of it is ours,
   * and until the next settlement nets it off, that difference is money in
   * their till that is not theirs. Sellers ask where it went; this is the
   * answer, and it is the number that explains most of an outstanding balance
   * on a shop that has never taken credit.
   */
  readonly counterCash: {
    /** What was taken across the counter, in full. */
    readonly collected: Money;
    /** Their own margin inside it — theirs to keep. */
    readonly yours: Money;
    /** The rest, which the settlement will take back. */
    readonly owed: Money;
    /** Cash already handed in against it. */
    readonly paidIn: Money;
    /** `owed − paidIn`, floored: our money still in the till. */
    readonly stillHeld: Money;
  };
}

export function sellerAccount(input: SellerAccountInput): SellerAccount {
  const c = input.currency;
  const balanceMinor = input.codCollected.minor
    + input.sellerMargin.minor
    + input.adjustments.minor
    + (input.carryForward?.minor ?? 0n)
    + (input.awaitingPayout?.minor ?? 0n)
    - input.deliveryCharges.minor
    - input.serviceFees.minor;

  const collectedMinor = input.senderPaidCharges?.minor ?? 0n;
  const yoursMinor = input.senderPaidMargin?.minor ?? 0n;

  const outstandingMinor = balanceMinor < 0n ? -balanceMinor : 0n;
  const inFlightMinor = input.inFlight?.minor ?? 0n;
  const payableMinor = balanceMinor - inFlightMinor;
  const owedMinor = collectedMinor - yoursMinor > 0n ? collectedMinor - yoursMinor : 0n;
  const paidInMinor = input.paidIn?.minor ?? 0n;
  const limited = input.creditLimit.minor > 0n;
  const availableMinor = input.creditLimit.minor - outstandingMinor;

  return {
    balance: money(balanceMinor, c),
    outstanding: money(outstandingMinor, c),
    inFlight: money(inFlightMinor, c),
    payableNow: money(payableMinor, c),
    dueNow: money(payableMinor < 0n ? -payableMinor : 0n, c),
    creditLimit: input.creditLimit,
    available: limited ? money(availableMinor > 0n ? availableMinor : 0n, c) : null,
    blocked: limited && availableMinor <= 0n,
    breakdown: {
      deliveryCharges: input.deliveryCharges,
      sellerMargin: input.sellerMargin,
      serviceFees: input.serviceFees,
      codCollected: input.codCollected,
      adjustments: input.adjustments,
      carryForward: input.carryForward ?? money(0n, c),
      awaitingPayout: input.awaitingPayout ?? money(0n, c),
    },
    counterCash: {
      collected: money(collectedMinor, c),
      yours: money(yoursMinor, c),
      // A reversal on a cancelled parcel can leave the margin larger than the
      // charge for a moment; a negative "owed" would read as us owing them
      // counter cash, which is not a thing. Floor it.
      owed: money(owedMinor, c),
      paidIn: money(paidInMinor, c),
      stillHeld: money(owedMinor - paidInMinor > 0n ? owedMinor - paidInMinor : 0n, c),
    },
  };
}

export interface CreditVerdict {
  readonly ok: boolean;
  readonly outstanding: Money;
  readonly creditLimit: Money;
  readonly wouldBe: Money;
  readonly reason: string | null;
}

/**
 * Whether one more parcel fits inside the seller's credit.
 *
 * The whole delivery charge counts against the limit even when the recipient
 * is the one who will hand it over: until that parcel is delivered and the
 * cash is collected, it is money the seller owes us and a failed delivery
 * leaves it owed. Checking only the seller-paid ones would let a merchant
 * accumulate unlimited exposure by marking every parcel COD.
 */
export function checkCredit(account: SellerAccount, charge: Money): CreditVerdict {
  const wouldBeMinor = account.outstanding.minor + charge.minor;
  const currency = account.outstanding.currency;
  if (account.creditLimit.minor <= 0n) {
    return { ok: true, outstanding: account.outstanding, creditLimit: account.creditLimit, wouldBe: money(wouldBeMinor, currency), reason: null };
  }
  const ok = wouldBeMinor <= account.creditLimit.minor;
  return {
    ok,
    outstanding: account.outstanding,
    creditLimit: account.creditLimit,
    wouldBe: money(wouldBeMinor, currency),
    reason: ok ? null : 'This booking would take the account past its credit limit',
  };
}

/** An account with nothing on it — a seller who has never shipped. */
export function emptyAccount(currency: string, creditLimit: Money): SellerAccount {
  const z = zero(currency);
  return sellerAccount({
    currency, creditLimit,
    deliveryCharges: z, sellerMargin: z, serviceFees: z, codCollected: z, adjustments: z,
  });
}
