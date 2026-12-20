import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { STATUS_META, isShipmentStatus, type ShipmentStatus } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { applyShipmentStatus } from '../tracking/status-apply.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import { isSuperAdmin, type Principal } from '../identity/authorization.js';
import { reinstateChargeLines } from '../../common/charges.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { postCodCollection } from '../ledger/ledger.js';
import { REAL_SELLER, REAL_SHIPMENT, realLedgerEntries } from '../../common/test-sellers.js';
import { colomboBoundaries } from '../../common/dates.js';
import { platformRevenue } from '../settlement/revenue.js';
import { money } from '@avc/money';
import { Prisma } from '@prisma/client';
import { rankSellers } from '../../common/seller-search.js';
import type { UploadLike } from '../../common/file-store.js';
import { addStatusPhoto, moveStatusPhotos, statusPhotosByEvent } from '../tracking/status-photos.js';

/** The statuses an operator sets by hand — and so the only ones that can be entered wrongly and corrected. */
const CORRECTABLE: ReadonlySet<string> = new Set([
  'PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY',
  'DELIVERY_ATTEMPTED', 'DELIVERED', 'FAILED', 'RETURNING', 'RETURNED',
]);

const SELLER_LIST_INCLUDE = {
  _count: { select: { branches: true, orders: true } },
  pricing: { orderBy: { effectiveFrom: 'desc' }, take: 1, include: { plan: true } },
} satisfies Prisma.SellerInclude;

function sellerListRow(s: Prisma.SellerGetPayload<{ include: typeof SELLER_LIST_INCLUDE }>) {
  return {
    id: s.id,
    business_name: s.businessName,
    owner_name: s.ownerName,
    phone: s.phone,
    email: s.email,
    status: s.status,
    is_test: s.isTest,
    plan: s.pricing[0]?.plan.name ?? null,
    branches: s._count.branches,
    orders: s._count.orders,
    created_at: s.createdAt,
  };
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Operations dashboard.
   *
   * Deliberately mixes system health with money exposure: a platform can be
   * entirely healthy technically while carrying more unremitted COD than it can
   * survive losing, and only one of those shows up in a server metric.
   */
  async dashboard(opts: { money: boolean } = { money: true }) {
    // "Today" is the day in Colombo. Midnight UTC is 05:30 in the morning
    // there, so a UTC day kept showing yesterday's count until 05:30 and gave
    // the first bookings of the morning to the day before.
    const { today } = colomboBoundaries();
    const since = new Date(today.getTime() - 29 * 86_400_000);

    const [
      shipmentsToday, shipmentsTotal, byStatus, pendingSellers,
      manualQueue, unmappedEvents, codByCourier, revenue, breakerOpen, cancelRequests,
    ] = await Promise.all([
      // Test shops are left out of every company-wide figure (test-sellers.ts).
      this.prisma.shipment.count({ where: { createdAt: { gte: today }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: REAL_SHIPMENT }),
      this.prisma.shipment.groupBy({ by: ['status'], where: REAL_SHIPMENT, _count: true }),
      this.prisma.seller.count({ where: { status: 'PENDING' } }),
      this.prisma.manualBookingTask.count({ where: { status: 'OPEN' } }),
      this.prisma.rawCarrierEvent.count({ where: { mapResult: 'UNMAPPED' } }),
      // From the ledger, so this card and the Revenue page's "COD outstanding"
      // are the same number: a carrier bill netted off COD moves the ledger
      // without touching a COD row.
      this.codHeldByCarrier(),
      // Whole parcels booked in the window — see the Revenue endpoint.
      platformRevenue(this.prisma, { shipment: { order: { createdAt: { gte: since }, seller: REAL_SELLER } } }),
      this.prisma.courier.count({ where: { breakerState: 'OPEN' } }),
      this.prisma.cancellationRequest.count({ where: { status: 'REQUESTED' } }),
    ]);

    const couriers = await this.prisma.courier.findMany({ select: { id: true, name: true } });
    const courierName = new Map(couriers.map((c) => [c.id, c.name]));

    return {
      shipments: {
        today: shipmentsToday,
        total: shipmentsTotal,
        by_status: byStatus.map((s) => ({
          status: s.status,
          label: STATUS_META[s.status as ShipmentStatus].label,
          count: s._count,
        })),
      },
      attention: {
        sellers_pending_approval: pendingSellers,
        manual_bookings_open: manualQueue,
        cancellation_requests_open: cancelRequests,
        unmapped_carrier_events: unmappedEvents,
        couriers_circuit_open: breakerOpen,
      },
      // Money is for `finance.view` holders only; an ops desk gets the rest.
      money: opts.money ? {
        platform_revenue_30d_minor: revenue.toString(),
        cod_outstanding_by_courier: [...codByCourier.entries()].filter(([, v]) => v !== 0n).map(([courierId, v]) => ({
          courier_id: courierId,
          courier_name: courierName.get(courierId) ?? `#${courierId}`,
          outstanding_minor: v.toString(),
        })),
      } : null,
    };
  }

  /** CARRIER_COD_RECEIVABLE per courier, in the account's natural (debit-positive) sign. */
  private async codHeldByCarrier(): Promise<Map<number, bigint>> {
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { companyId: 1, ownerType: 'COURIER', code: 'CARRIER_COD_RECEIVABLE' },
      select: { id: true, ownerId: true },
    });
    if (accounts.length === 0) return new Map();
    const ids = accounts.map((a) => a.id);
    const real = (await realLedgerEntries(this.prisma)) ?? {};
    const [debits, credits] = await Promise.all([
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: { debitAccountId: { in: ids }, ...real }, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: { creditAccountId: { in: ids }, ...real }, _sum: { amountMinor: true } }),
    ]);
    const dr = new Map(debits.map((d) => [d.debitAccountId.toString(), d._sum.amountMinor ?? 0n]));
    const cr = new Map(credits.map((c) => [c.creditAccountId.toString(), c._sum.amountMinor ?? 0n]));
    const out = new Map<number, bigint>();
    for (const a of accounts) {
      const courierId = Number(a.ownerId ?? 0);
      if (!courierId) continue;
      out.set(courierId, (out.get(courierId) ?? 0n) + (dr.get(a.id.toString()) ?? 0n) - (cr.get(a.id.toString()) ?? 0n));
    }
    return out;
  }

  async listSellers(where: Record<string, unknown>, skip: number, take: number) {
    const [rows, total] = await Promise.all([
      this.prisma.seller.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, include: SELLER_LIST_INCLUDE }),
      this.prisma.seller.count({ where }),
    ]);
    return { rows: rows.map(sellerListRow), total };
  }

  /**
   * The same list, searched. Best match first rather than newest first — see
   * `common/seller-search.ts` for what "best" means and why the database's
   * `contains` was not enough.
   */
  async searchSellers(term: string, where: Record<string, unknown>, skip: number, take: number) {
    const candidates = await this.prisma.seller.findMany({
      where, select: { id: true, businessName: true, ownerName: true, phone: true, email: true },
    });
    const ranked = rankSellers(candidates, term);
    const ids = ranked.slice(skip, skip + take);
    const rows = ids.length
      ? await this.prisma.seller.findMany({ where: { id: { in: ids } }, include: SELLER_LIST_INCLUDE })
      : [];
    const place = new Map(ids.map((id, index) => [id, index]));
    rows.sort((a, b) => place.get(a.id)! - place.get(b.id)!);
    return { rows: rows.map(sellerListRow), total: ranked.length };
  }

  /**
   * Approve, reject or suspend a seller.
   *
   * A reason is mandatory on every negative decision and lands in the audit
   * log — a suspended merchant asking "why" is a question the platform must be
   * able to answer months later.
   */
  /**
   * In-app notice to every login on the seller account. SMS / email delivery
   * is driven by the notification rules matrix; the in-app row is written
   * unconditionally because it is what the portal's bell reads.
   */
  private async notifySellerUsers(
    sellerId: number,
    status: 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED',
    reason: string | null,
    businessName: string,
  ) {
    const roles = await this.prisma.userRole.findMany({
      where: { scopeType: 'SELLER', scopeId: BigInt(sellerId) },
      select: { userId: true },
    });
    const userIds = [...new Set(roles.map((r) => r.userId.toString()))].map((id) => BigInt(id));
    if (userIds.length === 0) return;

    const copy: Record<typeof status, { subject: string; body: string }> = {
      APPROVED: {
        subject: `${businessName} is approved`,
        body: 'Your account has been approved. You can now book deliveries, request pickups and print labels.',
      },
      REJECTED: {
        subject: 'Your application was not approved',
        body: `We could not approve your account${reason ? `: ${reason}` : ''}. Update your details or documents and contact support to have it reviewed again.`,
      },
      SUSPENDED: {
        subject: 'Your account has been suspended',
        body: `Booking is paused${reason ? `: ${reason}` : ''}. Existing shipments continue to be delivered and settled. Contact support to resolve this.`,
      },
      DISABLED: {
        subject: 'Your account has been closed',
        body: `This account has been closed${reason ? `: ${reason}` : ''}.`,
      },
    };
    await this.prisma.notification.createMany({
      data: userIds.map((userId) => ({
        companyId: 1, userId, event: `seller.${status.toLowerCase()}`, channel: 'IN_APP' as const,
        subject: copy[status].subject, body: copy[status].body, status: 'DELIVERED' as const, sentAt: new Date(),
        payload: { sellerId, status, reason },
      })),
    });
  }

  async setSellerStatus(
    sellerId: number,
    status: 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED',
    reason: string | null,
    actor: Principal,
    planId: number | null = null,
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId } });
    if (!seller) throw new NotFoundException({ code: 'SELLER_NOT_FOUND', message: 'Seller not found' });

    // Approving with an explicit plan is the Curfox-style flow: the reviewer
    // picks the rate card the merchant signed up for at the moment they let
    // them in. The assignment is appended, never rewritten, so history stays.
    if (planId != null) {
      const plan = await this.prisma.pricingPlan.findFirst({ where: { id: planId, companyId: 1, isActive: true } });
      if (!plan) throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'That pricing plan does not exist or is inactive' });
      const current = await this.prisma.sellerPricing.findFirst({ where: { sellerId }, orderBy: { effectiveFrom: 'desc' } });
      if (current?.planId !== plan.id) {
        await this.prisma.sellerPricing.create({ data: { sellerId, planId: plan.id, assignedBy: BigInt(actor.userId) } });
      }
    }

    if (status !== 'APPROVED' && !reason?.trim()) {
      throw new BadRequestException({
        code: 'REASON_REQUIRED',
        message: `A reason is required when setting a seller to ${status}`,
      });
    }

    if (status === 'APPROVED') {
      const plan = await this.prisma.sellerPricing.findFirst({ where: { sellerId } });
      if (!plan) {
        // Approving without a plan produces a seller who can log in and then
        // fails at the first quote with an error they cannot act on.
        const fallback = await this.prisma.pricingPlan.findFirst({ where: { companyId: 1, isDefault: true } });
        if (!fallback) {
          throw new BadRequestException({
            code: 'NO_PRICING_PLAN',
            message: 'Assign a pricing plan before approving this seller',
          });
        }
        await this.prisma.sellerPricing.create({
          data: { sellerId, planId: fallback.id, assignedBy: BigInt(actor.userId) },
        });
      }
    }

    const updated = await this.prisma.seller.update({
      where: { id: sellerId },
      data: {
        status,
        statusReason: reason ?? null,
        approvedBy: status === 'APPROVED' ? BigInt(actor.userId) : seller.approvedBy,
        approvedAt: status === 'APPROVED' ? new Date() : seller.approvedAt,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        companyId: 1,
        actorUserId: BigInt(actor.userId),
        actorRole: actor.roleSlugs.join(','),
        entityType: 'Seller',
        entityId: String(sellerId),
        action: `seller.${status.toLowerCase()}`,
        oldValue: { status: seller.status },
        newValue: { status, reason, planId },
        isSensitive: true,
      },
    });

    await this.notifySellerUsers(sellerId, status, reason, seller.businessName);
    this.notifications.sellerStatus(sellerId, status, reason).catch((e) => this.logger.warn(`notify seller ${sellerId}: ${(e as Error).message}`));

    return { id: updated.id, status: updated.status, reason: updated.statusReason };
  }

  async listShipments(where: Record<string, unknown>, skip: number, take: number) {
    const [rows, total] = await Promise.all([
      this.prisma.shipment.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true } },
          // The whole delivery address, not just the town. Parcels for a
          // carrier without an API are typed into that carrier's own portal by
          // hand, and an operator who has to open each parcel to read the
          // street will not get through forty of them.
          destAddress: { select: { line1: true, line2: true, cityName: true, district: true, postalCode: true, contactName: true, contactPhone: true } },
          externalRefs: { where: { type: 'AWB', isActive: true }, select: { awb: true }, take: 1 },
          order: {
            select: {
              notes: true, sellerReference: true,
              seller: { select: { businessName: true } },
              recipient: { select: { name: true, phone: true, email: true } },
            },
          },
        },
      }),
      this.prisma.shipment.count({ where }),
    ]);
    return {
      rows: rows.map((s) => ({
        id: s.id.toString(),
        tracking_number: s.trackingNumber?.number ?? null,
        status: s.status,
        status_label: STATUS_META[s.status as ShipmentStatus].label,
        booking_state: s.bookingState,
        seller: s.order.seller.businessName,
        recipient: s.order.recipient.name,
        recipient_phone: s.order.recipient.phone,
        destination: s.destAddress.cityName,
        courier: s.courier?.name ?? null,
        cod_minor: s.codAmountMinor.toString(),
        weight_grams: s.weightGrams,
        pieces: s.pieces,
        // What the seller measured and declared when the parcel was booked.
        // Carrier booking forms ask for both, so an operator typing a parcel
        // into a portal by hand has to be able to read them off this row.
        // Per side, and null only when nothing at all was measured. A box with
        // two sides recorded is a data problem worth seeing, not one to hide:
        // suppressing it is what kept a whole seller's missing lengths invisible.
        dimensions_cm: s.lengthCm != null || s.widthCm != null || s.heightCm != null
          ? { l: s.lengthCm, w: s.widthCm, h: s.heightCm }
          : null,
        declared_value_minor: s.declaredValueMinor.toString(),
        is_fragile: s.isFragile,
        created_at: s.createdAt,
        awb: s.externalRefs[0]?.awb ?? null,
        // Everything a carrier's booking form asks for, in one block. The
        // address contact overrides the order's recipient when it is set:
        // "deliver to my brother at this address" is a real thing sellers do.
        delivery: {
          name: s.destAddress.contactName ?? s.order.recipient.name,
          phone: s.destAddress.contactPhone ?? s.order.recipient.phone,
          email: s.order.recipient.email,
          line1: s.destAddress.line1,
          line2: s.destAddress.line2,
          city: s.destAddress.cityName,
          district: s.destAddress.district,
          postal_code: s.destAddress.postalCode,
          address_full: [s.destAddress.line1, s.destAddress.line2, s.destAddress.district, s.destAddress.cityName, s.destAddress.postalCode]
            .filter((x) => x && String(x).trim()).join(', '),
          notes: s.order.notes,
          seller_reference: s.order.sellerReference,
        },
      })),
      total,
    };
  }

  async shipmentDetail(trackingNumber: string) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({
      where: { id: resolved.shipmentId },
      include: {
        trackingNumber: true,
        courier: { select: { id: true, name: true, integrationType: true } },
        service: { select: { name: true } },
        destAddress: true,
        externalRefs: true,
        chargeLines: { orderBy: { id: 'asc' } },
        events: { orderBy: { occurredAt: 'desc' } },
        codTransaction: true,
        manualTasks: true,
        cancellations: { orderBy: { requestedAt: 'desc' }, take: 1 },
        order: {
          include: {
            seller: { select: { id: true, businessName: true, phone: true } },
            branch: { select: { name: true } },
            recipient: true,
            customer: { select: { id: true, name: true, phone: true, nic: true, addressLine1: true } },
          },
        },
      },
    });

    const photos = await statusPhotosByEvent(this.prisma, resolved.number, shipment.events.map((e) => e.id));

    return {
      tracking_number: shipment.trackingNumber?.number,
      status: shipment.status,
      status_label: STATUS_META[shipment.status as ShipmentStatus].label,
      booking_state: shipment.bookingState,
      booking_error: shipment.bookingError,
      cancel_request: shipment.cancellations[0]
        ? {
          id: shipment.cancellations[0].id.toString(),
          status: shipment.cancellations[0].status,
          reason: shipment.cancellations[0].reason,
          requested_at: shipment.cancellations[0].requestedAt,
          decision_note: shipment.cancellations[0].decisionNote,
        }
        : null,
      created_at: shipment.createdAt,
      eta_at: shipment.etaAt,
      delivered_at: shipment.deliveredAt,
      attempts: shipment.attempts,
      parcel: {
        weight_grams: shipment.weightGrams,
        pieces: shipment.pieces,
        // Per side, and null only when nothing at all was measured. A box with
        // two sides recorded is a data problem worth seeing, not one to hide:
        // suppressing it is what kept a whole seller's missing lengths invisible.
        dimensions_cm: shipment.lengthCm != null || shipment.widthCm != null || shipment.heightCm != null
          ? { l: shipment.lengthCm, w: shipment.widthCm, h: shipment.heightCm }
          : null,
        declared_value_minor: shipment.declaredValueMinor.toString(),
        cod_minor: shipment.codAmountMinor.toString(),
        is_fragile: shipment.isFragile,
      },
      seller: {
        id: shipment.order.seller.id,
        name: shipment.order.seller.businessName,
        phone: shipment.order.seller.phone,
        branch: shipment.order.branch?.name ?? null,
        reference: shipment.order.sellerReference,
      },
      // Who handed the parcel over. Null on orders booked before customers
      // were recorded.
      customer: shipment.order.customer ? {
        id: shipment.order.customer.id.toString(),
        name: shipment.order.customer.name,
        phone: shipment.order.customer.phone,
        nic: shipment.order.customer.nic,
        address: shipment.order.customer.addressLine1,
      } : null,
      recipient: {
        name: shipment.order.recipient.name,
        // A per-delivery correction overrides the recipient's own number.
        phone: shipment.destAddress.contactPhone ?? shipment.order.recipient.phone,
        address: [
          shipment.destAddress.line1, shipment.destAddress.line2,
          shipment.destAddress.cityName, shipment.destAddress.district,
          shipment.destAddress.postalCode,
        ].filter(Boolean).join(', '),
      },
      courier: shipment.courier
        ? { id: shipment.courier.id, name: shipment.courier.name, integration: shipment.courier.integrationType, service: shipment.service?.name }
        : null,
      external_refs: shipment.externalRefs.map((r) => ({ type: r.type, awb: r.awb, active: r.isActive })),
      charges: shipment.chargeLines.map((c) => ({
        type: c.type, amount_minor: c.amountMinor.toString(), currency: c.currency,
        payer: c.payer, payee: c.payee, description: c.description, rule_id: c.pricingRuleId?.toString() ?? null,
      })),
      cod: shipment.codTransaction
        ? { expected_minor: shipment.codTransaction.expectedMinor.toString(), collected_minor: shipment.codTransaction.collectedMinor.toString(), status: shipment.codTransaction.status }
        : null,
      manual_task: shipment.manualTasks[0]
        ? { status: shipment.manualTasks[0].status, sla_due_at: shipment.manualTasks[0].slaDueAt }
        : null,
      timeline: shipment.events.map((e) => ({
        status: e.internalStatus,
        label: STATUS_META[e.internalStatus as ShipmentStatus].label,
        description: e.description, location: e.locationText,
        at: e.occurredAt, source: e.source,
        id: e.id.toString(), photos: photos.get(e.id.toString()) ?? [],
        // A status that was entered wrongly and corrected since. Kept on the
        // operator's timeline, struck out; nobody else is shown it.
        superseded_at: e.supersededAt,
      })),
    };
  }

  /**
   * Corrects a status that was entered wrongly.
   *
   * Three cases, because "edit" means three different things:
   *  - same status, new note or place: the row's words are fixed in place;
   *  - the row is the parcel's current status: the wrong row is struck out
   *    and the right status is applied through the same path as any forced
   *    update — so a wrong "Delivered" also takes back the COD collection
   *    and the ledger posting, which editing a label never would;
   *  - an older row the parcel has since moved past: only the history was
   *    wrong, so the row is relabelled and the parcel is left where it is.
   * Nothing is deleted, and every case writes the audit log.
   */
  async correctStatus(
    trackingNumber: string, eventId: string, status: string, note: string | null, location: string | null, actor: Principal,
  ) {
    if (!isShipmentStatus(status) || !CORRECTABLE.has(status)) {
      throw new BadRequestException({ code: 'UNKNOWN_STATUS', message: `A status cannot be corrected to "${status}" here` });
    }
    if (!/^\d{1,18}$/.test(String(eventId ?? ''))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That status is not on this parcel' });
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({ where: { id: resolved.shipmentId } });
    const event = await this.prisma.trackingEvent.findFirst({ where: { id: BigInt(eventId), shipmentId: shipment.id } });
    if (!event) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That status is not on this parcel' });
    if (event.supersededAt) throw new BadRequestException({ code: 'ALREADY_CORRECTED', message: 'This status was already corrected' });
    // Booking, cancelling and return requests move money through their own
    // actions; their rows are not labels to be retyped.
    if (!CORRECTABLE.has(event.internalStatus)) {
      throw new BadRequestException({ code: 'NOT_CORRECTABLE', message: `A "${STATUS_META[event.internalStatus as ShipmentStatus].label}" entry cannot be edited here` });
    }
    if (shipment.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'NOT_CORRECTABLE', message: 'This parcel is cancelled — its statuses can no longer be edited' });
    }

    const actorId = BigInt(actor.userId);
    const audit = (tx: Prisma.TransactionClient, mode: string, forced: boolean) => tx.auditLog.create({
      data: {
        companyId: 1, actorUserId: actorId, actorRole: actor.roleSlugs.join(','),
        entityType: 'Shipment', entityId: shipment.id.toString(),
        action: 'shipment.status.corrected',
        oldValue: { event_id: eventId, status: event.internalStatus, note: event.description, location: event.locationText, parcel_status: shipment.status },
        newValue: { status, note, location, mode },
        isSensitive: forced,
      },
    });
    const description = note ?? (status === event.internalStatus ? event.description : null) ?? `Status corrected to ${STATUS_META[status].label} by operator`;

    if (status === event.internalStatus) {
      await this.prisma.$transaction(async (tx) => {
        await tx.trackingEvent.update({ where: { id: event.id }, data: { description, locationText: location } });
        await audit(tx, 'TEXT', false);
      });
      return { tracking_number: resolved.number, status: shipment.status, mode: 'TEXT' as const };
    }

    const newest = await this.prisma.trackingEvent.findFirst({
      where: { shipmentId: shipment.id, supersededAt: null, internalStatus: shipment.status },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { id: true },
    });
    const isCurrent = event.internalStatus === shipment.status && newest?.id === event.id;

    if (!isCurrent) {
      await this.prisma.$transaction(async (tx) => {
        await tx.trackingEvent.update({
          where: { id: event.id },
          data: { internalStatus: status, rank: STATUS_META[status].rank, isCustomerVisible: STATUS_META[status].customerVisible, description, locationText: location },
        });
        await audit(tx, 'HISTORY', false);
      });
      return { tracking_number: resolved.number, status: shipment.status, mode: 'HISTORY' as const };
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Only if nobody corrected it in the meantime — two clicks must not both apply.
      const struck = await tx.trackingEvent.updateMany({ where: { id: event.id, supersededAt: null }, data: { supersededAt: now } });
      if (struck.count === 0) throw new BadRequestException({ code: 'ALREADY_CORRECTED', message: 'This status was already corrected' });
      await applyShipmentStatus(tx, this.ledger, {
        shipment, status, occurredAt: now, description, locationText: location,
        source: 'MANUAL', actorUserId: actorId, force: true,
      });
      // Proof photos were taken of the parcel, not of the label we gave the
      // moment: they follow the correction.
      const fresh = await tx.trackingEvent.findFirst({
        where: { shipmentId: shipment.id, internalStatus: status, source: 'MANUAL', supersededAt: null, createdBy: actorId },
        orderBy: { id: 'desc' }, select: { id: true },
      });
      if (fresh) await moveStatusPhotos(tx, event.id, fresh.id);
      await audit(tx, 'CURRENT', true);
    });
    this.notifications.shipmentStatus(shipment.id, status).catch((e) => this.logger.warn(`notify ${shipment.id}: ${(e as Error).message}`));
    return { tracking_number: resolved.number, status, mode: 'CURRENT' as const };
  }

  /** A photo for one status on the timeline — the rider's picture at the door, a damaged box at the hub. */
  async addStatusPhoto(trackingNumber: string, eventId: string, file: UploadLike | undefined, actor: Principal) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const photo = await addStatusPhoto(this.prisma, resolved.shipmentId, resolved.number, eventId, file, BigInt(actor.userId));
    if (!photo.duplicate) {
      await this.prisma.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(actor.userId), actorRole: actor.roleSlugs.join(','),
          entityType: 'Shipment', entityId: resolved.shipmentId.toString(),
          action: 'shipment.status.photo_added',
          newValue: { event_id: eventId, file_id: photo.id },
        },
      });
    }
    return photo;
  }

  /**
   * Operator status update, used for manual carriers and for corrections.
   *
   * Runs through the same state machine as a carrier webhook, so an operator
   * cannot put a shipment into a state the pipeline does not understand — but
   * `force` is available and always audited, because reality sometimes
   * disagrees with the state machine.
   */
  async updateStatus(
    trackingNumber: string, status: string, note: string | null,
    location: string | null, force: boolean, actor: Principal,
    /** Single-parcel screen only: a bulk run never brings a cancelled parcel back by accident. */
    allowReopen = false,
  ) {
    if (!isShipmentStatus(status)) {
      throw new BadRequestException({ code: 'UNKNOWN_STATUS', message: `"${status}" is not a valid status` });
    }
    // These two are not just a label. Cancelling reverses the charges, closes
    // the order and tells the carrier; a return request bills the return leg.
    // Setting the status alone did none of that — the seller stayed billed for
    // a parcel marked cancelled — so they go through their own actions.
    if (status === 'CANCELLED' || status === 'RETURN_REQUESTED') {
      throw new BadRequestException({
        code: 'USE_DEDICATED_ACTION',
        message: status === 'CANCELLED'
          ? 'Use the Cancel button on the parcel — it also reverses the charges and tells the delivery company.'
          : 'Use Returns → accept the return — it also bills the return leg.',
      });
    }
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({ where: { id: resolved.shipmentId } });
    const now = new Date();

    // A cancelled parcel is closed for everyone but a super admin, who may
    // bring it back (a cancel pressed by mistake, or a parcel the carrier
    // carried anyway). That is more than a label: the order is reopened, the
    // charges the cancel reversed stand again, the outbound leg a late cancel
    // posted is taken back, and the COD expectation is live again.
    const reopening = shipment.status === 'CANCELLED';
    if (reopening && !isSuperAdmin(actor)) {
      throw new BadRequestException({ code: 'SHIPMENT_CANCELLED', message: 'This parcel is cancelled. Only a super admin can reopen it and change its status.' });
    }
    if (reopening && !allowReopen) {
      throw new BadRequestException({ code: 'SHIPMENT_CANCELLED', message: 'This parcel is cancelled — reopen it from its own page, not in bulk.' });
    }
    if (reopening) force = true;

    // Same state machine and same side effects as a carrier event — the only
    // difference is the source and the audit row.
    const decision = await this.prisma.$transaction(async (tx) => {
      if (reopening) {
        // Only if it is still cancelled — two clicks must not reopen twice.
        const still = await tx.shipment.count({ where: { id: shipment.id, status: 'CANCELLED' } });
        if (still === 0) throw new BadRequestException({ code: 'STATUS_CHANGED', message: 'The parcel moved while you were changing it — reload and try again' });
        await tx.order.update({ where: { id: shipment.orderId }, data: { status: 'CONFIRMED', cancelledAt: null } });
        await reinstateChargeLines(tx, shipment.id, 'Reopened by super admin');
        await this.ledger.reverseLatest(tx, `outbound-${shipment.id}`, 'cancelled parcel reopened', BigInt(actor.userId));
        await tx.codTransaction.updateMany({ where: { shipmentId: shipment.id, status: 'FAILED' }, data: { status: 'PENDING' } });
      }
      const d = await applyShipmentStatus(tx, this.ledger, {
        shipment, status, occurredAt: now,
        description: note ?? `Status set to ${STATUS_META[status].label} by operator`,
        locationText: location, source: 'MANUAL', actorUserId: BigInt(actor.userId), force,
      });
      if (d.kind === 'ANOMALY') {
        throw new BadRequestException({
          code: 'ILLEGAL_TRANSITION',
          message: d.reason,
          details: { hint: 'Re-send with force=true to override, which is recorded in the audit log' },
        });
      }

      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(actor.userId),
          actorRole: actor.roleSlugs.join(','),
          entityType: 'Shipment', entityId: shipment.id.toString(),
          action: reopening ? 'shipment.reopened' : force ? 'shipment.status.forced' : 'shipment.status.updated',
          oldValue: { status: shipment.status },
          newValue: { status, note, location, applied: d.kind },
          isSensitive: force,
        },
      });
      return d;
    });

    if (decision.kind === 'APPLY') this.notifications.shipmentStatus(shipment.id, status).catch((e) => this.logger.warn(`notify ${shipment.id}: ${(e as Error).message}`));
    return { tracking_number: resolved.number, status, applied: decision.kind, reason: 'reason' in decision ? decision.reason : null };
  }

  /**
   * Records — or corrects — the carrier's own waybill for a shipment.
   *
   * This is the number the parcel physically travels under at Daraz Express or
   * any other third party. We cannot print their waybill for them: it exists
   * only once their system issues it, and it reaches us by hand. Until it is
   * recorded here the seller's label is not printable for carriers that
   * require it, because a label without the carrier's number cannot be scanned
   * at their hub.
   *
   * Re-recording is allowed and expected: the first number is often a typo, or
   * the carrier reissues one. The previous AWB is deactivated rather than
   * deleted so an old label found on a parcel can still be traced back.
   */
  async assignAwb(trackingNumber: string, awb: string, actor: Principal) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({
      where: { id: resolved.shipmentId },
      include: { externalRefs: { where: { type: 'AWB' } } },
    });
    if (!shipment.courierId) {
      throw new BadRequestException({ code: 'NO_COURIER', message: 'No courier assigned to this shipment' });
    }
    // Recording a waybill marks the parcel BOOKED; on a cancelled parcel that
    // brings a dead parcel back to life at the carrier's end of our books.
    if (shipment.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'SHIPMENT_CANCELLED', message: 'This parcel is cancelled — a waybill cannot be recorded on it. If the carrier still has an order for it, cancel that on their portal.' });
    }
    const next = awb.trim();
    const current = shipment.externalRefs.find((r) => r.isActive) ?? null;
    if (current?.awb === next && current.courierId === shipment.courierId) {
      return { tracking_number: resolved.number, awb: next, booking_state: shipment.bookingState, changed: false };
    }

    // The same waybill cannot sit on two parcels — that is how a delivery gets
    // credited to the wrong seller. Checked here so the seller-facing message
    // is a sentence rather than a unique-constraint error.
    const clash = await this.prisma.externalTrackingNumber.findFirst({
      where: { courierId: shipment.courierId, awb: next, shipmentId: { not: shipment.id } },
      include: { shipment: { select: { trackingNumber: { select: { number: true } } } } },
    });
    if (clash) {
      throw new BadRequestException({
        code: 'AWB_IN_USE',
        message: `That waybill is already recorded against ${clash.shipment.trackingNumber?.number ?? 'another parcel'}`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // One active AWB per carrier per shipment is a unique constraint, so a
      // replacement updates the row in place; a carrier change parks the old
      // one as inactive.
      const sameCourier = shipment.externalRefs.find((r) => r.courierId === shipment.courierId);
      await tx.externalTrackingNumber.updateMany({
        where: { shipmentId: shipment.id, type: 'AWB', isActive: true },
        data: { isActive: false },
      });
      if (sameCourier) {
        await tx.externalTrackingNumber.update({
          where: { id: sameCourier.id },
          data: { awb: next, isActive: true, labelFileId: null },
        });
      } else {
        await tx.externalTrackingNumber.create({
          data: { shipmentId: shipment.id, courierId: shipment.courierId!, awb: next, type: 'AWB', isActive: true },
        });
      }
      await tx.shipment.update({ where: { id: shipment.id }, data: { bookingState: 'BOOKED', bookingError: null } });
      await tx.manualBookingTask.updateMany({
        where: { shipmentId: shipment.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        data: { status: 'DONE', completedAt: new Date(), completedBy: BigInt(actor.userId) },
      });
      // A reprinted label carries a different number, so the old print is
      // superseded rather than silently replaced.
      await tx.shipmentLabel.updateMany({ where: { shipmentId: shipment.id }, data: { version: { increment: 1 } } });
      await tx.trackingEvent.create({
        data: {
          companyId: 1, shipmentId: shipment.id,
          internalStatus: shipment.status, rank: STATUS_META[shipment.status as ShipmentStatus].rank,
          description: current ? `Carrier waybill changed to ${next}` : `Carrier waybill ${next} recorded`,
          occurredAt: new Date(), source: 'MANUAL', isCustomerVisible: false, createdBy: BigInt(actor.userId),
        },
      });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(actor.userId),
          entityType: 'Shipment', entityId: shipment.id.toString(),
          action: current ? 'shipment.awb_changed' : 'shipment.awb_assigned',
          oldValue: current ? { awb: current.awb } : undefined, newValue: { awb: next },
        },
      });
    });

    // The seller has been waiting for this to print their label.
    void this.notifications.sellerNote(
      shipment.id, 'shipment.awb_recorded',
      `Waybill ready — ${resolved.number}`,
      `${resolved.number} now carries carrier waybill ${next}. You can print the label.`,
      { tracking_number: resolved.number, awb: next, link: `/seller/shipments/${resolved.number}` },
    ).catch((e) => this.logger.warn(`awb notify ${shipment.id}: ${(e as Error).message}`));

    // Our tracking number does not change. The AWB is an internal link.
    return { tracking_number: resolved.number, awb: next, booking_state: 'BOOKED', changed: true, previous_awb: current?.awb ?? null };
  }
}
