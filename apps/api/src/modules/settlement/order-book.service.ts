import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { colomboRange } from '../../common/dates.js';
import { readOutboundLegBilling } from './return-policy.js';
import { buildOrderBook, type OrderBook, type OrderBookParcel } from './order-book.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import type { EarningsWindow } from './earnings.service.js';

/** Far above any real month; stops one request from reading the whole table. */
const MAX_PARCELS = 20_000;

export interface OrderBookFilter {
  sellerId?: number;
  courierId?: number;
}

@Injectable()
export class OrderBookService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every parcel booked in the window (Colombo days, inclusive), with its money. */
  async build(w: Pick<EarningsWindow, 'from' | 'to'>, f: OrderBookFilter = {}): Promise<OrderBook & { truncated: boolean }> {
    const [rows, billing] = await Promise.all([
      this.prisma.shipment.findMany({
        where: {
          // One shop asked for by id is shown whatever it is; the company-wide
          // book leaves test shops out.
          order: { createdAt: colomboRange(w.from, w.to), ...(f.sellerId ? { sellerId: f.sellerId } : { seller: REAL_SELLER }) },
          ...(f.courierId ? { courierId: f.courierId } : {}),
        },
        select: {
          id: true, status: true, deliveredAt: true, lastEventAt: true, updatedAt: true, codAmountMinor: true,
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true } },
          destAddress: { select: { cityName: true, contactName: true } },
          order: {
            select: {
              sellerId: true, createdAt: true, deliveryPayer: true, codAmountMinor: true, sellerReference: true, currency: true,
              seller: { select: { businessName: true } },
              recipient: { select: { name: true } },
            },
          },
          chargeLines: { select: { type: true, amountMinor: true, payee: true } },
          codTransaction: { select: { collectedMinor: true, status: true } },
          returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 },
          settlementItems: {
            where: { settlement: { status: { not: 'FAILED' } } },
            select: { settlement: { select: { id: true, status: true, paidAt: true } } },
            take: 1,
          },
        },
        orderBy: { id: 'desc' },
        take: MAX_PARCELS + 1,
      }),
      readOutboundLegBilling(this.prisma),
    ]);
    const truncated = rows.length > MAX_PARCELS;

    const parcels: OrderBookParcel[] = rows.slice(0, MAX_PARCELS).map((r) => ({
      shipmentId: r.id,
      trackingNumber: r.trackingNumber?.number ?? `#${r.id}`,
      status: r.status,
      bookedAt: r.order.createdAt,
      deliveredAt: r.deliveredAt,
      closedAt: r.lastEventAt ?? r.updatedAt,
      sellerId: r.order.sellerId,
      seller: r.order.seller.businessName,
      courier: r.courier?.name ?? null,
      recipient: r.order.recipient.name ?? r.destAddress.contactName ?? null,
      city: r.destAddress.cityName,
      reference: r.order.sellerReference,
      deliveryPayer: r.order.deliveryPayer === 'SENDER' ? 'SENDER' : 'RECIPIENT',
      goodsMinor: r.order.codAmountMinor,
      codCollectedMinor: r.codTransaction?.collectedMinor ?? 0n,
      codExpectedMinor: r.codAmountMinor,
      codStatus: r.codTransaction?.status ?? null,
      charges: r.chargeLines,
      carrierAtFault: r.returns.length > 0,
      settlement: r.settlementItems[0]?.settlement ?? null,
    }));

    const currency = rows[0]?.order.currency ?? 'LKR';
    return { ...buildOrderBook({ parcels, billing, from: w.from, to: w.to, currency }), truncated };
  }
}
