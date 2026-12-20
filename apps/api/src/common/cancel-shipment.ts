import { BadRequestException, ConflictException } from '@nestjs/common';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { money } from '@avc/money';
import { CUSTOMER_FEE_TYPES, FREIGHT_TYPES, reverseChargeLines, sumTypes } from './charges.js';
import type { PrismaService } from './prisma.service.js';
import { postUndeliveredLeg } from '../modules/ledger/ledger.js';
import type { LedgerService } from '../modules/ledger/ledger.service.js';
import { readOutboundLegBilling } from '../modules/settlement/return-policy.js';
import { queueWhatsAppStatus } from '../modules/whatsapp/whatsapp-queue.js';

/** Statuses a parcel can still be stopped from — nothing has left the seller yet. */
export const CANCELLABLE_STATUSES = ['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'] as const;

export function isCancellable(status: string): boolean {
  return (CANCELLABLE_STATUSES as readonly string[]).includes(status);
}

export interface CancelInput {
  readonly shipmentId: bigint;
  readonly reason: string;
  readonly actorUserId: bigint;
  /** Timeline wording — who or what stopped the parcel. */
  readonly description: string;
  /** Audit action slug, e.g. `shipment.cancelled`. */
  readonly auditAction: string;
  /** Extra audit detail merged into `newValue`. */
  readonly auditDetail?: Record<string, unknown>;
  /**
   * Whether a parcel already collected by the carrier may be stopped. Staff may
   * (the charges then stand); a seller may not — they raise a return instead.
   */
  readonly allowAfterPickup: boolean;
  /** When given, a cancellation after pickup posts the outbound leg to the ledger. */
  readonly ledger?: LedgerService;
}

/**
 * Cancels a shipment and everything hanging off it: the order, the manual
 * booking task, the COD expectation, and — when nothing was ever carried — the
 * frozen quote, reversed line by line so every report nets it to zero.
 *
 * The status write is conditional on the status we read, so a pickup scan that
 * lands between the two wins and the cancellation is refused rather than
 * silently overwriting a collected parcel.
 */
export async function cancelShipment(prisma: PrismaService, input: CancelInput): Promise<{ afterPickup: boolean; status: ShipmentStatus }> {
  const shipment = await prisma.shipment.findUniqueOrThrow({
    where: { id: input.shipmentId },
    select: { id: true, orderId: true, status: true },
  });
  const status = shipment.status as ShipmentStatus;
  if (STATUS_META[status].isTerminal) {
    throw new BadRequestException({ code: 'ALREADY_TERMINAL', message: `This parcel is already ${status.toLowerCase()}` });
  }
  const afterPickup = STATUS_META[status].rank >= STATUS_META.PICKED_UP.rank;
  if (afterPickup && !input.allowAfterPickup) {
    throw new BadRequestException({
      code: 'ALREADY_DISPATCHED',
      message: 'The carrier has already collected this parcel — it has to come back as a return, and a return charge applies.',
    });
  }
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const moved = await tx.shipment.updateMany({
      where: { id: shipment.id, status },
      data: { status: 'CANCELLED', statusRank: STATUS_META.CANCELLED.rank, lastEventAt: now },
    });
    if (moved.count === 0) {
      throw new ConflictException({ code: 'STATUS_CHANGED', message: 'The parcel moved while you were cancelling it — reload and try again' });
    }
    await tx.order.update({
      where: { id: shipment.orderId },
      data: { status: 'CANCELLED', cancelledAt: now, cancelReason: input.reason },
    });
    await tx.trackingEvent.create({
      data: {
        companyId: 1, shipmentId: shipment.id, internalStatus: 'CANCELLED', rank: STATUS_META.CANCELLED.rank,
        description: input.description, occurredAt: now, source: 'MANUAL', createdBy: input.actorUserId,
      },
    });
    await queueWhatsAppStatus(tx, { shipmentId: shipment.id, status: 'CANCELLED', occurredAt: now });
    await tx.manualBookingTask.updateMany({
      where: { shipmentId: shipment.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      data: { status: 'CANCELLED', completedAt: now },
    });
    await tx.codTransaction.updateMany({ where: { shipmentId: shipment.id, status: 'PENDING' }, data: { status: 'FAILED' } });
    if (!afterPickup) {
      await reverseChargeLines(tx, shipment.id, 'Cancelled before pickup');
    } else if (input.ledger) {
      // The parcel went out and is coming back: the carrier is owed the
      // outbound freight either way, and the seller is billed per the
      // return policy — the same posting a return gets, so the books, the
      // balance and the statement all say the same thing about it.
      const full = await tx.shipment.findUniqueOrThrow({ where: { id: shipment.id }, include: { chargeLines: true, order: { select: { sellerId: true } } } });
      const freight = sumTypes(full.chargeLines, FREIGHT_TYPES);
      if (full.courierId != null && freight > 0n) {
        await input.ledger.persist(tx, postUndeliveredLeg({
          shipmentId: full.id, sellerId: full.order.sellerId, courierId: full.courierId,
          courierCost: money(freight, full.currency),
          platformMargin: money(sumTypes(full.chargeLines, ['PLATFORM_MARGIN']), full.currency),
          platformFees: money(sumTypes(full.chargeLines, CUSTOMER_FEE_TYPES), full.currency),
          billing: await readOutboundLegBilling(prisma), postedAt: now,
        }), input.actorUserId);
      }
    }
    await tx.auditLog.create({
      data: {
        companyId: 1, actorUserId: input.actorUserId, entityType: 'Shipment', entityId: shipment.id.toString(),
        action: input.auditAction, oldValue: { status },
        newValue: { reason: input.reason, afterPickup, ...input.auditDetail }, isSensitive: afterPickup,
      },
    });
  });

  return { afterPickup, status };
}

/** The sentence a seller reads about what the cancellation cost them. */
export function chargeOutcome(afterPickup: boolean): string {
  return afterPickup
    ? 'The parcel had already been collected — the delivery charge stands and a return may apply.'
    : 'No delivery charge — cancelled before pickup.';
}
