import type { Prisma } from '@prisma/client';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { money } from '@avc/money';
import { decideTransition, type TransitionDecision } from './status-mapper.js';
import { LedgerError, postCodCollection, postPrepaidDelivery, postUndeliveredLeg } from '../ledger/ledger.js';
import { readOutboundLegBilling } from '../settlement/return-policy.js';
import { CUSTOMER_FEE_TYPES, FREIGHT_TYPES, sumTypes } from '../../common/charges.js';
import { queueWhatsAppStatus } from '../whatsapp/whatsapp-queue.js';
import type { LedgerService } from '../ledger/ledger.service.js';

/**
 * The one place a shipment's status actually changes.
 *
 * Operator updates, carrier webhooks and tracking polls all end here, so the
 * side effects of a status — the timeline row, the COD collection, the ledger
 * posting on delivery, closing the manual task — happen identically no matter
 * who reported it. The caller has already decided the transition; this only
 * executes it inside the caller's transaction.
 */
export interface ApplyStatusInput {
  readonly shipment: {
    readonly id: bigint; readonly status: string; readonly statusRank: number; readonly lastEventAt: Date | null;
    readonly deliveredAt: Date | null; readonly pickedUpAt: Date | null; readonly attempts: number;
    readonly codAmountMinor: bigint; readonly currency: string; readonly courierId: number | null;
  };
  readonly status: ShipmentStatus;
  readonly occurredAt: Date;
  readonly description: string;
  readonly locationText?: string | null;
  readonly source: 'WEBHOOK' | 'POLL' | 'MANUAL' | 'SYSTEM';
  readonly rawEventId?: bigint | null;
  readonly actorUserId?: bigint | null;
  readonly force?: boolean;
}

export async function applyShipmentStatus(
  tx: Prisma.TransactionClient,
  ledger: LedgerService,
  input: ApplyStatusInput,
): Promise<TransitionDecision> {
  const { shipment, status, occurredAt } = input;
  const decision = decideTransition(
    { status: shipment.status as ShipmentStatus, statusRank: shipment.statusRank, lastEventAt: shipment.lastEventAt },
    { status, occurredAt },
    { force: input.force },
  );
  if (decision.kind === 'ANOMALY') return decision;

  await tx.trackingEvent.create({
    data: {
      companyId: 1, shipmentId: shipment.id,
      internalStatus: status, rank: STATUS_META[status].rank,
      description: input.description, locationText: input.locationText ?? null,
      occurredAt, source: input.source, rawEventId: input.rawEventId ?? null,
      isCustomerVisible: STATUS_META[status].customerVisible,
      createdBy: input.actorUserId ?? null,
    },
  });

  if (decision.kind !== 'APPLY') return decision;

  const leavingDelivered = shipment.status === 'DELIVERED' && status !== 'DELIVERED';

  await tx.shipment.update({
    where: { id: shipment.id },
    data: {
      status, statusRank: decision.rank, lastEventAt: occurredAt,
      // Leaving DELIVERED by force clears the timestamp: every money
      // formula treats `deliveredAt` as the fact of delivery, so a parcel
      // walked back to "out for delivery" must stop looking delivered.
      deliveredAt: status === 'DELIVERED' ? occurredAt : (leavingDelivered ? null : shipment.deliveredAt),
      pickedUpAt: status === 'PICKED_UP' ? occurredAt : shipment.pickedUpAt,
      attempts: status === 'DELIVERY_ATTEMPTED' ? shipment.attempts + 1 : shipment.attempts,
    },
  });

  // The WhatsApp message is queued inside this transaction, so it is queued if
  // and only if the status change itself commits. The call to the notification
  // service happens later, in the dispatcher — nothing here waits on a network.
  await queueWhatsAppStatus(tx, { shipmentId: shipment.id, status, occurredAt });

  // Delivery makes COD receivable from the carrier — but not payable to the
  // seller, which waits on remittance and reconciliation.
  if (status === 'DELIVERED') {
    await tx.codTransaction.updateMany({
      where: { shipmentId: shipment.id, status: 'PENDING' },
      data: { status: 'COLLECTED', collectedAt: occurredAt, collectedMinor: shipment.codAmountMinor },
    });
    // Money is a ledger, not a column: the collection is posted here so seller
    // payable, carrier receivable and platform revenue all derive from one
    // immutable record of this delivery.
    // A forced return to DELIVERED (operator correction) must re-open the COD
    // row whatever state it was left in; a normal delivery only closes PENDING.
    if (input.force) {
      await tx.codTransaction.updateMany({
        where: { shipmentId: shipment.id, status: { in: ['FAILED', 'RETURNED'] } },
        data: { status: 'COLLECTED', collectedAt: occurredAt, collectedMinor: shipment.codAmountMinor },
      });
    }
    if (shipment.courierId) {
      const full = await tx.shipment.findUniqueOrThrow({
        where: { id: shipment.id }, include: { chargeLines: true, order: { select: { sellerId: true } } },
      });
      // Reversal rows are negative, so a plain sum is the net of what stands.
      const sum = (types: readonly string[]) => sumTypes(full.chargeLines, types);
      const base = {
        shipmentId: full.id, sellerId: full.order.sellerId, courierId: shipment.courierId,
        courierCost: money(sum(FREIGHT_TYPES), full.currency),
        platformMargin: money(sum(['PLATFORM_MARGIN']), full.currency),
        platformFees: money(sum(CUSTOMER_FEE_TYPES), full.currency),
        postedAt: occurredAt,
      };
      // The posting must never stop the delivery from applying: a ledger
      // problem is logged and surfaces on the Balance check page (which can
      // repair it), while the parcel, timeline and notifications go ahead.
      try {
        if (full.codAmountMinor > 0n) {
          await ledger.persistFresh(tx, postCodCollection({
            ...base,
            codCollected: money(full.codAmountMinor, full.currency),
            sellerMargin: money(sum(['SELLER_MARGIN']), full.currency),
            codFee: money(sum(['COD_FEE']), full.currency),
          }), input.actorUserId ?? undefined);
        } else if (base.courierCost.minor + base.platformMargin.minor + base.platformFees.minor > 0n) {
          // Prepaid: the seller owes the delivery charge instead of us owing them COD.
          await ledger.persistFresh(tx, postPrepaidDelivery(base), input.actorUserId ?? undefined);
        }
      } catch (err) {
        if (!(err instanceof LedgerError)) throw err;
        console.error(`[ledger] delivery of shipment ${full.id} not posted: ${err.message}`);
      }
    }
    await tx.manualBookingTask.updateMany({
      where: { shipmentId: shipment.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      data: { status: 'DONE', completedAt: occurredAt },
    });
  }

  // A parcel that will never be delivered can never have its cash collected:
  // close the COD expectation so it stops counting as money in the pipeline.
  if (status === 'RETURNED' || status === 'FAILED' || status === 'CANCELLED') {
    await tx.codTransaction.updateMany({
      where: { shipmentId: shipment.id, status: 'PENDING' },
      data: { status: status === 'RETURNED' ? 'RETURNED' : 'FAILED' },
    });
  }

  // The outbound leg of a parcel that came back or failed. The balance and the
  // statement bill it the moment the parcel closes, so the ledger has to post
  // it then too — waiting for the returns desk (or a Repair) left a window in
  // which a payout used a seller payable that was short by the freight. Same
  // posting the returns desk makes; persistFresh makes the later one a no-op,
  // and a redelivery reverses it (reopenForRedelivery).
  if ((status === 'RETURNED' || status === 'FAILED') && shipment.courierId && !shipment.deliveredAt) {
    const full = await tx.shipment.findUniqueOrThrow({
      where: { id: shipment.id },
      include: { chargeLines: true, order: { select: { sellerId: true } }, returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 } },
    });
    const freight = sumTypes(full.chargeLines, FREIGHT_TYPES);
    if (freight > 0n) {
      try {
        const billing = full.returns.length ? 'NONE' : await readOutboundLegBilling(tx);
        await ledger.persistFresh(tx, postUndeliveredLeg({
          shipmentId: full.id, sellerId: full.order.sellerId, courierId: shipment.courierId,
          courierCost: money(freight, full.currency),
          platformMargin: money(sumTypes(full.chargeLines, ['PLATFORM_MARGIN']), full.currency),
          platformFees: money(sumTypes(full.chargeLines, CUSTOMER_FEE_TYPES), full.currency),
          billing, postedAt: occurredAt,
        }), input.actorUserId ?? undefined);
      } catch (err) {
        if (!(err instanceof LedgerError)) throw err;
        console.error(`[ledger] outbound leg of shipment ${full.id} not posted: ${err.message}`);
      }
    }
  }

  // Forced out of DELIVERED (an operator correcting a wrong scan) — to any
  // status, not only a terminal one: the cash was never really collected, so
  // the collection posting is reversed and the COD row re-opened. If the
  // carrier has already remitted it, it stays a real collection to be
  // resolved by hand and the balance check points at it.
  if (leavingDelivered) {
    const reopened: 'PENDING' | 'RETURNED' | 'FAILED' = status === 'RETURNED' ? 'RETURNED' : (status === 'FAILED' || status === 'CANCELLED') ? 'FAILED' : 'PENDING';
    await tx.codTransaction.updateMany({
      where: { shipmentId: shipment.id, status: 'COLLECTED' },
      data: { status: reopened, collectedMinor: 0n, collectedAt: null },
    });
    await ledger.reverseLatest(tx, `cod-collect-${shipment.id}`, `status forced to ${status}`, input.actorUserId ?? undefined);
    await ledger.reverseLatest(tx, `delivery-${shipment.id}`, `status forced to ${status}`, input.actorUserId ?? undefined);
  }

  return decision;
}

/**
 * Sends a parcel that failed or was attempted out for delivery again — the
 * seller's "try again" / "fix the address" or operations' re-attempt.
 *
 * Not just a status change. A FAILED parcel had its COD expectation closed,
 * and without re-opening it a later delivery posted the cash to the ledger
 * while the COD row stayed FAILED: the seller's balance, statement and payout
 * never saw the money. Any outbound leg billed for the failure is reversed too,
 * or the delivery would bill the freight twice. The status only moves if the
 * parcel is still where the caller saw it (false otherwise), so two clicks
 * cannot both apply.
 */
export async function reopenForRedelivery(
  tx: Prisma.TransactionClient,
  ledger: LedgerService,
  input: { shipmentId: bigint; description: string; actorUserId: bigint; trackingNumber?: string },
): Promise<boolean> {
  const now = new Date();
  const moved = await tx.shipment.updateMany({
    where: { id: input.shipmentId, status: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } },
    data: { status: 'OUT_FOR_DELIVERY', statusRank: STATUS_META.OUT_FOR_DELIVERY.rank, lastEventAt: now },
  });
  if (moved.count === 0) return false;
  await tx.codTransaction.updateMany({
    where: { shipmentId: input.shipmentId, status: 'FAILED' },
    data: { status: 'PENDING' },
  });
  await ledger.reverseLatest(tx, `outbound-${input.shipmentId}`, 'sent out for delivery again', input.actorUserId);
  await tx.trackingEvent.create({
    data: {
      companyId: 1, shipmentId: input.shipmentId, internalStatus: 'OUT_FOR_DELIVERY', rank: STATUS_META.OUT_FOR_DELIVERY.rank,
      description: input.description, occurredAt: now, source: 'MANUAL', createdBy: input.actorUserId,
    },
  });
  await queueWhatsAppStatus(tx, { shipmentId: input.shipmentId, status: 'OUT_FOR_DELIVERY', occurredAt: now, ...(input.trackingNumber ? { trackingNumber: input.trackingNumber } : {}) });
  return true;
}
