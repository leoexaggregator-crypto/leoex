import { Injectable } from '@nestjs/common';
import { money, type Money } from '@avc/money';
import { customerChargeOf, freightOf, sumTypes } from '../../common/charges.js';
import { outboundOwedBySeller, readOutboundLegBilling } from './return-policy.js';
import { PrismaService } from '../../common/prisma.service.js';
import { buildStatement, type EligibleShipment, type Statement } from './settlement-builder.js';
import { lastDuePayout, nextPayout, type PayoutSchedule, type SettlementCycle } from './cycle.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { payoutDetail, type PayoutDetail } from './payout-detail.js';

/**
 * Building a seller's statement, in one place.
 *
 * This used to live inline in `POST /admin/settlements/run`, which meant the
 * only way to find out what a seller was owed was to *create a draft*. There
 * was no way to look before committing, and no way to ask the question for
 * every seller at once — so the weekly payout was one operator, one form, two
 * hand-typed dates, one shop at a time. Nobody ran it: at the time this was
 * written the platform had processed 0 settlements while holding Rs 13,975 of
 * remitted COD belonging to sellers.
 *
 * A preview and a run are now the same code reading the same rows. What an
 * approver sees is what gets written, because there is only one implementation
 * of it.
 */

export interface SellerStatement {
  readonly seller: {
    readonly id: number;
    readonly businessName: string;
    readonly currency: string;
    readonly cycle: SettlementCycle;
    readonly settlementDay: number | null;
    readonly holdDays: number;
  };
  readonly statement: Statement;
  /** Live statement already covering this period, if a run would be refused. */
  readonly blockedBy: { readonly id: string; readonly status: string; readonly from: Date; readonly to: Date } | null;
  /** Exactly the approved adjustments inside `statement.net` — the ones a run may mark consumed. */
  readonly adjustmentIds: readonly bigint[];
}

@Injectable()
export class StatementService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * What the seller's statement for this window would say, without writing
   * anything.
   */
  async preview(sellerId: number, from: Date, to: Date, now = new Date()): Promise<SellerStatement> {
    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId } });

    const billing = await readOutboundLegBilling(this.prisma);
    const [shipments, adjustments, previous, blocking] = await Promise.all([
      this.prisma.shipment.findMany({
        // Everything *finished* up to the period end that no live settlement
        // carries: a COD remitted late is picked up by the next run rather
        // than lost between locked periods.
        //
        // Finished is not the same as delivered. A returned or failed parcel
        // used to match nothing here, so its return fee was charged on the
        // seller's balance and then never collected on any statement, and the
        // parcel stayed in the shop's "open" set eating their credit limit
        // forever. Parcels cancelled before pickup stay out — their charge
        // lines are reversed, so there is nothing to settle.
        where: {
          order: { sellerId },
          settlementItems: { none: { settlement: { status: { not: 'FAILED' } } } },
          OR: [
            { deliveredAt: { lte: to } },
            { status: { in: ['RETURNED', 'FAILED'] }, lastEventAt: { lte: to } },
            { status: { in: ['RETURNED', 'FAILED'] }, lastEventAt: null, updatedAt: { lte: to } },
            // Cancelled after the carrier had it: the outbound leg was flown
            // and is billed under the same policy as a return.
            // `pickedUpAt` is not a reliable witness — most parcels reach the
            // hub with it unset — so "after pickup" is read the way the cancel
            // itself decides it: the freight was never reversed.
            { status: 'CANCELLED', chargeLines: { some: { type: 'COURIER_COST' }, none: { type: 'COURIER_COST', isReversal: true } }, OR: [{ lastEventAt: { lte: to } }, { lastEventAt: null, updatedAt: { lte: to } }] },
          ],
        },
        include: {
          trackingNumber: { select: { number: true } },
          codTransaction: true,
          chargeLines: true,
          returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 },
          settlementItems: {
            where: { settlement: { status: { not: 'FAILED' } } },
            select: { settlementId: true }, take: 1,
          },
        },
      }),
      this.prisma.adjustment.findMany({
        where: { sellerId, settlementId: null, approvedBy: { not: null } },
      }),
      // What the last statement could not pay. FAILED is excluded: its period
      // is released for a re-run, so counting its carry-forward would charge
      // the seller for the same shortfall twice.
      this.prisma.settlement.findFirst({
        where: { sellerId, status: { not: 'FAILED' } },
        orderBy: [{ periodTo: 'desc' }, { id: 'desc' }],
        select: { carryForwardMinor: true },
      }),
      this.prisma.settlement.findFirst({
        where: { sellerId, status: { not: 'FAILED' }, periodFrom: { lt: to }, periodTo: { gt: from } },
        orderBy: { periodFrom: 'asc' },
        select: { id: true, status: true, periodFrom: true, periodTo: true },
      }),
    ]);

    const eligible: EligibleShipment[] = shipments.map((s) => {
      const line = (t: string) => s.chargeLines.filter((c) => c.type === t)
        .reduce((acc, c) => acc + c.amountMinor, 0n);
      // A parcel that came back was never delivered: the shop earned no margin
      // on it, and what they owe follows the outbound-leg policy rather than
      // the full delivery charge. The same policy drives the ledger posting on
      // the return, which is what keeps the statement and the books equal.
      const delivered = s.deliveredAt != null;
      // A carrier-at-fault return is posted as NONE in the ledger; the
      // statement must not bill what the books absorbed.
      const charge = delivered
        ? customerChargeOf(s.chargeLines)
        : outboundOwedBySeller(s.returns.length ? 'NONE' : billing, freightOf(s.chargeLines), customerChargeOf(s.chargeLines), sumTypes(s.chargeLines, ['SELLER_MARGIN']));
      return {
        shipmentId: s.id,
        trackingNumber: s.trackingNumber?.number ?? String(s.id),
        deliveredAt: s.deliveredAt,
        closedAt: s.lastEventAt ?? s.updatedAt,
        codCollected: money(s.codTransaction?.collectedMinor ?? 0n, s.currency),
        // A written-off COD is a loss the platform absorbed (the ledger debits
        // COD variance, never the seller), so the seller is paid as if it had
        // been remitted — from the day it was written off.
        codRemitted: ['REMITTED', 'SETTLED', 'WRITTEN_OFF'].includes(s.codTransaction?.status ?? ''),
        codRemittedAt: s.codTransaction?.status === 'WRITTEN_OFF'
          ? (s.codTransaction.remittedAt ?? s.codTransaction.updatedAt)
          : s.codTransaction?.remittedAt ?? null,
        sellerMargin: money(delivered ? line('SELLER_MARGIN') : 0n, s.currency),
        // The whole delivery charge is deducted and the seller margin credited
        // back, so a COD-inclusive parcel nets to goods + margin and a
        // sender-paid one nets to goods − (freight + platform share). Same
        // arithmetic as the ledger posting on delivery.
        deliveryChargeOwedBySeller: money(charge, s.currency),
        codFee: money(delivered ? line('COD_FEE') : 0n, s.currency),
        returnFee: money(line('RETURN_FEE'), s.currency),
        isDisputed: s.codTransaction?.status === 'DISPUTED',
        settledInSettlementId: s.settlementItems[0]?.settlementId ?? null,
      };
    });

    const statement = buildStatement(
      eligible,
      adjustments.map((a) => ({
        id: a.id, amount: money(a.amountMinor, a.currency), direction: a.direction,
        reasonCode: a.reasonCode, note: a.note, approvedBy: a.approvedBy,
      })),
      {
        sellerId, cycle: seller.settlementCycle as SettlementCycle,
        periodFrom: from, periodTo: to, currency: seller.currency,
        holdDays: seller.settlementHoldDays,
        carryForwardIn: money(previous?.carryForwardMinor ?? 0n, seller.currency),
        now,
      },
    );

    return {
      seller: {
        id: seller.id, businessName: seller.businessName, currency: seller.currency,
        cycle: seller.settlementCycle as SettlementCycle,
        settlementDay: seller.settlementDay, holdDays: seller.settlementHoldDays,
      },
      statement,
      blockedBy: blocking
        ? { id: blocking.id.toString(), status: blocking.status, from: blocking.periodFrom, to: blocking.periodTo }
        : null,
      adjustmentIds: adjustments.filter((a) => a.approvedBy != null).map((a) => a.id),
    };
  }

  /**
   * The next payout for one seller, itemised.
   *
   * The same preview the run uses, regrouped per parcel. Both surfaces read
   * this: an operator asking "why does this shop get Rs 8,425" and the shop
   * asking the same question get the same answer, because it is the same
   * call.
   *
   * With no window given it uses the seller's own due period, so neither
   * caller has to know how the cycle works.
   */
  async detail(
    sellerId: number,
    window?: { from: Date; to: Date },
    asOf = new Date(),
  ): Promise<{ seller: SellerStatement['seller']; schedule: PayoutSchedule | null; detail: PayoutDetail }> {
    const seller = await this.prisma.seller.findUniqueOrThrow({
      where: { id: sellerId },
      select: { settlementCycle: true, settlementDay: true },
    });
    const schedule = lastDuePayout(seller.settlementCycle as SettlementCycle, seller.settlementDay, asOf)
      ?? nextPayout(seller.settlementCycle as SettlementCycle, seller.settlementDay, asOf);

    // An on-request seller has no window of their own; everything up to now is
    // the only sensible default.
    const from = window?.from ?? schedule?.window.gte ?? new Date(0);
    const to = window?.to ?? schedule?.window.lt ?? asOf;

    const preview = await this.preview(sellerId, from, to, asOf);

    // Delivery dates are not on the statement lines — they are a fact about
    // the parcel, fetched once for the rows the detail will show.
    const delivered = await this.prisma.shipment.findMany({
      where: { order: { sellerId }, deliveredAt: { not: null, lte: to } },
      select: {
        deliveredAt: true,
        trackingNumber: { select: { number: true } },
        // The shop's own sale, so the detail can keep it apart from the
        // delivery charge the rider collected alongside it.
        order: { select: { codAmountMinor: true } },
      },
    });
    const named = delivered.filter((d) => d.trackingNumber);
    const deliveredAt = new Map(named.map((d) => [d.trackingNumber!.number, d.deliveredAt]));
    const goods = new Map(named.map((d) => [d.trackingNumber!.number, d.order.codAmountMinor]));

    return { seller: preview.seller, schedule, detail: payoutDetail(preview.statement, deliveredAt, goods) };
  }

  /** The seller's payout calendar. Null for the cycles that have no calendar. */
  scheduleFor(cycle: SettlementCycle, settlementDay: number | null, asOf = new Date()): {
    next: PayoutSchedule | null; due: PayoutSchedule | null;
  } {
    return { next: nextPayout(cycle, settlementDay, asOf), due: lastDuePayout(cycle, settlementDay, asOf) };
  }

  /**
   * Every seller whose scheduled payout has come round and has not been run,
   * with a real preview of what it would pay.
   *
   * This is the weekly payout list: one screen, every shop, the same
   * calculation the statement will use.
   */
  async due(asOf = new Date()): Promise<{
    payoutOn: string | null;
    rows: {
      seller: SellerStatement['seller'];
      schedule: PayoutSchedule;
      net: Money;
      gross: Money;
      deductions: Money;
      carryForwardIn: Money;
      parcels: number;
      held: number;
      alreadyRun: { id: string; status: string } | null;
      bankOnFile: boolean;
    }[];
  }> {
    const sellers = await this.prisma.seller.findMany({
      // A test shop is never in a payout run: its money is not real.
      where: { status: 'APPROVED', ...REAL_SELLER },
      select: { id: true, settlementCycle: true, settlementDay: true },
      orderBy: { businessName: 'asc' },
    });

    const rows = [];
    let payoutOn: string | null = null;

    for (const s of sellers) {
      const schedule = lastDuePayout(s.settlementCycle as SettlementCycle, s.settlementDay, asOf);
      // ON_DEMAND and THRESHOLD have no calendar; they are run by hand.
      if (!schedule) continue;
      payoutOn ??= schedule.payoutOn;

      const { seller, statement, blockedBy } = await this.preview(
        s.id, schedule.window.gte, schedule.window.lt, asOf,
      );
      const bank = await this.prisma.sellerBankAccount.count({ where: { sellerId: s.id } });

      rows.push({
        seller, schedule,
        net: statement.net,
        gross: statement.gross,
        deductions: statement.deductions,
        carryForwardIn: statement.carryForwardIn,
        parcels: statement.shipmentCount,
        // Parcels that were left out — money the seller is waiting on, and the
        // first thing they ask about when a payout looks small.
        held: statement.excluded.length,
        alreadyRun: blockedBy ? { id: blockedBy.id, status: blockedBy.status } : null,
        bankOnFile: bank > 0,
      });
    }

    return { payoutOn, rows };
  }
}
