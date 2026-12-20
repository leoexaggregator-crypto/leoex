import { money, sum, toDecimalString, type Money } from '@avc/money';

/**
 * Settlement statement construction.
 *
 * Pure, so the preview an admin approves is computed by exactly the same code
 * that produces the final statement — there is no second implementation that
 * could drift.
 */

export type SettlementCycle = 'DAILY' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'ON_DEMAND' | 'THRESHOLD';

export interface EligibleShipment {
  readonly shipmentId: bigint | number;
  readonly trackingNumber: string;
  readonly deliveredAt: Date | null;
  /**
   * When this parcel stopped being live — delivered, or given up on.
   *
   * A returned parcel has no `deliveredAt` and used to be excluded from every
   * statement forever. Its return fee was therefore charged on the seller's
   * balance and never actually collected, and because an unsettled parcel
   * stays in the "open" set, the delivery charge went on consuming the shop's
   * credit limit for good. A parcel that is finished has to reach a statement
   * whichever way it finished.
   */
  readonly closedAt?: Date | null;
  readonly codCollected: Money;
  /** True only once the carrier has actually remitted AND it reconciled. */
  readonly codRemitted: boolean;
  readonly codRemittedAt: Date | null;
  readonly sellerMargin: Money;
  readonly deliveryChargeOwedBySeller: Money;
  readonly codFee: Money;
  readonly returnFee: Money;
  readonly isDisputed: boolean;
  /**
   * The live (not failed) settlement that already carries this shipment, if
   * any. A shipment is paid out once; a second run over an overlapping period
   * must skip it rather than pay it again.
   */
  readonly settledInSettlementId?: bigint | number | null;
}

export interface AdjustmentInput {
  readonly id: bigint | number;
  readonly amount: Money;
  readonly direction: 'CREDIT' | 'DEBIT';
  readonly reasonCode: string;
  readonly note?: string | null;
  readonly approvedBy: bigint | number | null;
}

export interface StatementLine {
  readonly shipmentId: bigint | number | null;
  /**
   * The parcel this line belongs to, carried explicitly.
   *
   * It is in the description too, but a detail view that groups lines by
   * parcel should not have to parse a sentence to find out which parcel it is
   * looking at. Null on lines that belong to no parcel — adjustments.
   */
  readonly trackingNumber: string | null;
  readonly type: string;
  readonly amount: Money;
  readonly description: string;
}

export interface Statement {
  readonly sellerId: number;
  readonly cycle: SettlementCycle;
  readonly periodFrom: Date;
  readonly periodTo: Date;
  readonly currency: string;
  readonly lines: readonly StatementLine[];
  readonly gross: Money;
  readonly deductions: Money;
  readonly adjustments: Money;
  readonly carryForwardIn: Money;
  readonly net: Money;
  readonly carryForwardOut: Money;
  readonly shipmentCount: number;
  readonly excluded: readonly { readonly trackingNumber: string; readonly reason: string }[];
}

export interface SettlementConfig {
  readonly sellerId: number;
  readonly cycle: SettlementCycle;
  readonly periodFrom: Date;
  readonly periodTo: Date;
  readonly currency: string;
  /** Days after remittance before a shipment becomes settleable. */
  readonly holdDays: number;
  readonly carryForwardIn: Money;
  /** Statement below this is deferred to the next cycle. */
  readonly minimumPayoutMinor?: bigint;
  readonly now: Date;
}

/**
 * Eligibility.
 *
 * The rule that matters most: a shipment is settleable only when the carrier
 * has *remitted and reconciled*, never merely when it was delivered. Settling
 * on delivery means paying sellers out of the platform's own working capital
 * and absorbing every carrier that pays late or short — the single risk most
 * likely to end the business.
 */
export function isEligible(
  shipment: EligibleShipment,
  config: SettlementConfig,
): { eligible: boolean; reason: string } {
  if (shipment.settledInSettlementId != null) {
    return { eligible: false, reason: `Already included in settlement #${shipment.settledInSettlementId}` };
  }
  if (shipment.isDisputed) {
    return { eligible: false, reason: 'COD is under dispute' };
  }
  if (shipment.codCollected.minor > 0n) {
    if (!shipment.codRemitted || !shipment.codRemittedAt) {
      return { eligible: false, reason: 'Carrier has not remitted this COD yet' };
    }
    const releaseAt = new Date(shipment.codRemittedAt.getTime() + config.holdDays * 86_400_000);
    if (releaseAt > config.now) {
      return { eligible: false, reason: `Held until ${releaseAt.toISOString().slice(0, 10)}` };
    }
  }
  const closedAt = shipment.deliveredAt ?? shipment.closedAt ?? null;
  if (!closedAt) {
    return { eligible: false, reason: 'Still in transit' };
  }
  if (closedAt > config.periodTo) {
    return { eligible: false, reason: shipment.deliveredAt ? 'Delivered after the period end' : 'Closed after the period end' };
  }
  return { eligible: true, reason: '' };
}

export function buildStatement(
  shipments: readonly EligibleShipment[],
  adjustments: readonly AdjustmentInput[],
  config: SettlementConfig,
): Statement {
  const currency = config.currency;
  const zero = money(0n, currency);
  const lines: StatementLine[] = [];
  const excluded: { trackingNumber: string; reason: string }[] = [];

  const credits: Money[] = [];
  const debits: Money[] = [];
  let shipmentCount = 0;

  for (const shipment of shipments) {
    const check = isEligible(shipment, config);
    if (!check.eligible) {
      excluded.push({ trackingNumber: shipment.trackingNumber, reason: check.reason });
      continue;
    }
    shipmentCount += 1;

    if (shipment.codCollected.minor > 0n) {
      credits.push(shipment.codCollected);
      lines.push({
        shipmentId: shipment.shipmentId, trackingNumber: shipment.trackingNumber, type: 'COD_COLLECTED',
        amount: shipment.codCollected,
        description: `COD collected — ${shipment.trackingNumber}`,
      });
    }
    if (shipment.sellerMargin.minor > 0n) {
      credits.push(shipment.sellerMargin);
      lines.push({
        shipmentId: shipment.shipmentId, trackingNumber: shipment.trackingNumber, type: 'SELLER_MARGIN',
        amount: shipment.sellerMargin,
        description: `Seller margin — ${shipment.trackingNumber}`,
      });
    }
    // The parcel that never arrived is deducted under the same type, so every
    // downstream reader keeps working — only the wording tells the seller
    // which kind of charge they are looking at.
    const undelivered = shipment.deliveredAt == null;
    for (const [amount, type, label] of [
      [shipment.deliveryChargeOwedBySeller, 'DELIVERY_CHARGE', undelivered ? 'Outbound freight (not delivered)' : 'Delivery charge'],
      [shipment.codFee, 'COD_FEE', 'COD handling fee'],
      [shipment.returnFee, 'RETURN_FEE', 'Return fee'],
    ] as const) {
      if (amount.minor > 0n) {
        debits.push(amount);
        lines.push({
          shipmentId: shipment.shipmentId, trackingNumber: shipment.trackingNumber, type,
          amount, description: `${label} — ${shipment.trackingNumber}`,
        });
      }
    }
  }

  let adjustmentTotal = 0n;
  for (const adjustment of adjustments) {
    // An unapproved adjustment must never move money. Two-person control is
    // the point of the approval field.
    if (adjustment.approvedBy == null) continue;
    const signed = adjustment.direction === 'CREDIT' ? adjustment.amount.minor : -adjustment.amount.minor;
    adjustmentTotal += signed;
    lines.push({
      shipmentId: null,
      trackingNumber: null,
      type: `ADJUSTMENT_${adjustment.direction}`,
      amount: adjustment.amount,
      description: adjustment.note ?? adjustment.reasonCode,
    });
  }

  const gross = sum(credits, currency);
  const deductions = sum(debits, currency);
  const adjustmentsMoney = money(adjustmentTotal, currency);
  const rawNet = money(
    gross.minor - deductions.minor + adjustmentTotal + config.carryForwardIn.minor,
    currency,
  );

  // A negative statement is never paid as a negative transfer — the shortfall
  // carries into the next cycle, which is how a seller with more returns than
  // deliveries in a week is handled without clawing money back.
  const belowMinimum =
    config.minimumPayoutMinor != null &&
    rawNet.minor > 0n &&
    rawNet.minor < config.minimumPayoutMinor;

  const net = rawNet.minor <= 0n || belowMinimum ? zero : rawNet;
  const carryForwardOut = rawNet.minor <= 0n || belowMinimum ? rawNet : zero;

  return {
    sellerId: config.sellerId,
    cycle: config.cycle,
    periodFrom: config.periodFrom,
    periodTo: config.periodTo,
    currency,
    lines,
    gross,
    deductions,
    adjustments: adjustmentsMoney,
    carryForwardIn: config.carryForwardIn,
    net,
    carryForwardOut,
    shipmentCount,
    excluded,
  };
}

/** Human-readable summary for the statement PDF and the seller app. */
export function summarise(statement: Statement, symbol = 'Rs.'): string[] {
  const line = (label: string, value: Money, sign = '') =>
    `${label.padEnd(28)}${sign}${symbol} ${toDecimalString(value)}`;
  return [
    line('COD collected + margin', statement.gross, '+'),
    line('Charges and fees', statement.deductions, '-'),
    line('Adjustments', statement.adjustments, statement.adjustments.minor < 0n ? '' : '+'),
    line('Brought forward', statement.carryForwardIn, statement.carryForwardIn.minor < 0n ? '' : '+'),
    line('Net payable', statement.net, '='),
    ...(statement.carryForwardOut.minor !== 0n
      ? [line('Carried to next cycle', statement.carryForwardOut)]
      : []),
  ];
}

// ─── COD remittance reconciliation ─────────────────────────────────────────

export interface RemittanceLine {
  readonly reference: string;
  readonly amount: Money;
  readonly rawRow: number;
}

export interface OpenCodTransaction {
  readonly id: bigint | number;
  readonly trackingNumber: string;
  readonly awb: string | null;
  readonly expected: Money;
}

export interface MatchResult {
  readonly matched: readonly {
    readonly line: RemittanceLine;
    readonly transaction: OpenCodTransaction;
    readonly varianceMinor: bigint;
    readonly matchedBy: 'TRACKING' | 'AWB';
  }[];
  readonly unmatchedLines: readonly RemittanceLine[];
  readonly unmatchedTransactions: readonly OpenCodTransaction[];
  readonly totalReceived: Money;
  readonly totalExpected: Money;
  readonly totalVarianceMinor: bigint;
}

const normalise = (value: string): string => value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Matches a carrier's remittance file to open COD transactions.
 *
 * Carriers reference parcels by their own AWB, by our tracking number, or
 * inconsistently by both across rows of the same file — so both are indexed and
 * our tracking number is preferred where a row could match either.
 *
 * Unmatched rows in both directions are surfaced rather than discarded: an
 * unmatched *line* means the carrier paid for something we do not recognise, and
 * an unmatched *transaction* means they collected and did not pay. Both are
 * money, and both need a human.
 */
export function reconcile(
  lines: readonly RemittanceLine[],
  open: readonly OpenCodTransaction[],
  currency: string,
): MatchResult {
  const byTracking = new Map(open.map((t) => [normalise(t.trackingNumber), t]));
  const byAwb = new Map(open.filter((t) => t.awb).map((t) => [normalise(t.awb!), t]));

  const matched: MatchResult['matched'][number][] = [];
  const unmatchedLines: RemittanceLine[] = [];
  const consumed = new Set<string>();

  for (const line of lines) {
    const key = normalise(line.reference);
    const viaTracking = byTracking.get(key);
    const viaAwb = byAwb.get(key);
    const transaction = viaTracking ?? viaAwb;

    if (!transaction || consumed.has(String(transaction.id))) {
      unmatchedLines.push(line);
      continue;
    }
    consumed.add(String(transaction.id));
    matched.push({
      line,
      transaction,
      varianceMinor: transaction.expected.minor - line.amount.minor,
      matchedBy: viaTracking ? 'TRACKING' : 'AWB',
    });
  }

  const unmatchedTransactions = open.filter((t) => !consumed.has(String(t.id)));
  const totalReceived = sum(lines.map((l) => l.amount), currency);
  const totalExpected = sum(matched.map((m) => m.transaction.expected), currency);

  return {
    matched,
    unmatchedLines,
    unmatchedTransactions,
    totalReceived,
    totalExpected,
    totalVarianceMinor: matched.reduce((acc, m) => acc + m.varianceMinor, 0n),
  };
}
