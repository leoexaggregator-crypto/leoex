import type { Prisma, PrismaClient } from '@prisma/client';
import { parcelEarnings } from './order-book.js';
import { readOutboundLegBilling } from './return-policy.js';

/**
 * Platform revenue on the charge lines matching `where`, parcel by parcel
 * through the order book's arithmetic — so a parcel that came back counts
 * what the return policy bills, not the margin and fees frozen at booking.
 * Returned before absorbed carrier charges, like the Revenue page's figure.
 */
export async function platformRevenue(
  prisma: Pick<PrismaClient, 'chargeLine' | 'systemSetting'>, where: Prisma.ChargeLineWhereInput,
): Promise<bigint> {
  const [lines, billing] = await Promise.all([
    prisma.chargeLine.findMany({
      where,
      select: {
        shipmentId: true, type: true, amountMinor: true, payee: true,
        shipment: { select: { status: true, deliveredAt: true, order: { select: { deliveryPayer: true } }, returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 } } },
      },
    }),
    readOutboundLegBilling(prisma),
  ]);
  const byParcel = new Map<string, typeof lines>();
  for (const l of lines) { const k = l.shipmentId.toString(); const g = byParcel.get(k); if (g) g.push(l); else byParcel.set(k, [l]); }
  let total = 0n;
  for (const g of byParcel.values()) {
    const sh = g[0]!.shipment;
    total += parcelEarnings({
      status: sh.status, deliveredAt: sh.deliveredAt, deliveryPayer: sh.order.deliveryPayer, carrierAtFault: sh.returns.length > 0,
      charges: g.map((l) => ({ type: l.type, amountMinor: l.amountMinor, payee: l.payee ?? '' })),
    }, billing).revenue;
  }
  return total;
}
