/**
 * Enqueueing a status change for WhatsApp.
 *
 * Called from inside the transaction that changes the status — every one of
 * them — so the queue row and the parcel move together or not at all. It
 * deliberately takes a `Prisma.TransactionClient` and nothing else: no
 * injected service, no HTTP, no promise left running after the commit, which
 * is what makes it safe to call from a pure helper like `applyShipmentStatus`
 * or from a controller's own `$transaction`.
 *
 * A status with no counterpart in the service's twelve values is still
 * recorded, as SKIPPED. See the migration for why a complete log matters.
 */
import type { Prisma } from '@prisma/client';
import type { ShipmentStatus } from '@avc/shared-types';
import { notifiableServiceStatus } from './whatsapp-status.js';

export type QueueResult = 'QUEUED' | 'SKIPPED' | 'NO_TRACKING_NUMBER';

export interface QueueInput {
  readonly shipmentId: bigint;
  readonly status: ShipmentStatus;
  /** When the change happened. Defaults to now. */
  readonly occurredAt?: Date;
  /** Pass it when the caller already has it and save a query. */
  readonly trackingNumber?: string | null;
}

export async function queueWhatsAppStatus(
  tx: Prisma.TransactionClient,
  input: QueueInput,
): Promise<QueueResult> {
  const number = input.trackingNumber
    ?? (await tx.trackingNumber.findFirst({ where: { shipmentId: input.shipmentId }, select: { number: true } }))?.number
    ?? null;
  // The service keys every delivery on the tracking number, so a parcel
  // without one cannot be spoken about at all. Nothing is written: a row that
  // could never be sent would sit in the queue for ever.
  if (!number) return 'NO_TRACKING_NUMBER';

  const serviceStatus = notifiableServiceStatus(input.status);
  await tx.whatsAppDispatch.create({
    data: {
      companyId: 1,
      shipmentId: input.shipmentId,
      internalStatus: input.status,
      serviceStatus,
      trackingNumber: number,
      occurredAt: input.occurredAt ?? new Date(),
      ...(serviceStatus
        ? { status: 'QUEUED' as const }
        : {
            status: 'SKIPPED' as const,
            skipReason: `${input.status} has no counterpart among the service's twelve statuses — deliberately not announced`,
          }),
    },
  });
  return serviceStatus ? 'QUEUED' : 'SKIPPED';
}
