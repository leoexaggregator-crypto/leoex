import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { REAL_SELLER, REAL_SHIPMENT } from '../../common/test-sellers.js';
import { searchTerm } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { looksLikeTrackingNumber, normaliseTrackingNumber } from '../tracking/tracking-number.js';
import { queueWhatsAppStatus } from '../whatsapp/whatsapp-queue.js';
import type { Principal } from '../identity/authorization.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { postReturnFee } from '../ledger/ledger.js';
import { applyRateMode } from '../pricing/pricing-engine.js';
import { money } from '@avc/money';
import { sumTypes } from '../../common/charges.js';
import { pickReturnRule } from '../settlement/return-policy.js';
import { reopenForRedelivery } from '../tracking/status-apply.js';
import { cancelShipment as performCancellation } from '../../common/cancel-shipment.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';
import { missingGeoReason, resolveBranchPoint } from './branch-geo.js';

class ResolveDto {
  @IsIn(['REATTEMPT', 'RETURN', 'CANCEL']) action!: 'REATTEMPT' | 'RETURN' | 'CANCEL';
  @IsOptional() @IsString() @MaxLength(400) note?: string;
}

class AssignDto {
  @IsOptional() @IsString() userId?: string;
}

const SELLER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DISABLED'];

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminOpsController {
  constructor(private readonly prisma: PrismaService, private readonly ledger: LedgerService, private readonly gateway: CarrierGatewayService) {}

  // ── Order alerts ────────────────────────────────────────────────────────

  /**
   * Everything a merchant has handed us that nobody has moved yet: parcels
   * booked and still waiting to be collected, plus counter bookings that
   * could not be priced. This feeds the "Order alerts" screen, which polls
   * it every few seconds and rings when a row appears that it has not seen.
   *
   * Kept deliberately small (a few fields, a capped list) because it is
   * fetched all day from every open ops tab.
   */
  @Get('order-alerts')
  @RequirePermission('shipment.read')
  async orderAlerts() {
    const waitingWhere = { status: { in: ['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'] as ShipmentStatus[] } };
    const [rows, waitingTotal, drafts, draftTotal] = await Promise.all([
      this.prisma.shipment.findMany({
        where: waitingWhere, orderBy: { createdAt: 'desc' }, take: 60,
        select: {
          id: true, status: true, createdAt: true, codAmountMinor: true, weightGrams: true, pieces: true,
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true } },
          destAddress: { select: { cityName: true } },
          order: { select: { seller: { select: { businessName: true } }, recipient: { select: { name: true, phone: true } } } },
        },
      }),
      this.prisma.shipment.count({ where: waitingWhere }),
      this.prisma.orderDraft.findMany({
        where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 20,
        select: { id: true, createdAt: true, reason: true, seller: { select: { businessName: true } } },
      }),
      this.prisma.orderDraft.count({ where: { status: 'OPEN' } }),
    ]);
    return {
      now: new Date().toISOString(),
      waiting_total: waitingTotal,
      drafts_total: draftTotal,
      waiting: rows.map((s) => ({
        key: `S${s.id}`,
        tracking_number: s.trackingNumber?.number ?? null,
        status: s.status,
        status_label: STATUS_META[s.status as ShipmentStatus].label,
        seller: s.order.seller.businessName,
        recipient: s.order.recipient.name,
        recipient_phone: s.order.recipient.phone,
        destination: s.destAddress.cityName,
        courier: s.courier?.name ?? null,
        cod_minor: s.codAmountMinor.toString(),
        weight_grams: s.weightGrams,
        pieces: s.pieces,
        created_at: s.createdAt.toISOString(),
      })),
      drafts: drafts.map((d) => ({
        key: `D${d.id}`, reference: `PND-${d.id}`, seller: d.seller.businessName, reason: d.reason,
        created_at: d.createdAt.toISOString(),
      })),
    };
  }

  // ── Live operations ─────────────────────────────────────────────────────

  /**
   * Everything currently in motion.
   *
   * Coordinates are returned only where a carrier actually supplied them. The
   * map renders what exists and says so when it does not — inventing plausible
   * pins would make the screen useless for the one job it has.
   */
  @Get('live')
  @RequirePermission('shipment.read')
  async live(@Query() query: { scope?: string; courier_id?: string; seller_id?: string }) {
    const where: Record<string, unknown> = {
      status: { in: ['CONFIRMED', 'PICKUP_REQUESTED', 'PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED'] },
    };
    if (query.courier_id) where.courierId = Number(query.courier_id);
    if (query.seller_id) where.order = { sellerId: Number(query.seller_id) };
    if (query.scope === 'LOCAL') where.service = { scope: 'DOMESTIC' };
    if (query.scope === 'INTERNATIONAL') where.service = { scope: 'INTERNATIONAL' };

    const [shipments, branches, lastEvents] = await Promise.all([
      this.prisma.shipment.findMany({
        where, take: 500, orderBy: { lastEventAt: 'desc' },
        include: {
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true } },
          destAddress: { select: { cityName: true, latitude: true, longitude: true } },
          pickupLocation: { include: { address: { select: { cityName: true, latitude: true, longitude: true } } } },
          order: { select: { seller: { select: { businessName: true } } } },
        },
      }),
      this.prisma.branch.findMany({
        where: { isActive: true, deletedAt: null },
        select: {
          id: true, name: true, latitude: true, longitude: true,
          seller: { select: { businessName: true } },
          address: { select: { cityName: true, latitude: true, longitude: true } },
        },
      }),
      this.prisma.trackingEvent.findMany({
        where: { latitude: { not: null } },
        orderBy: { occurredAt: 'desc' }, take: 300,
        select: { shipmentId: true, latitude: true, longitude: true, occurredAt: true, locationText: true },
      }),
    ]);

    const latest = new Map<string, { lat: number; lng: number; at: Date; text: string | null }>();
    for (const e of lastEvents) {
      const key = e.shipmentId.toString();
      if (!latest.has(key) && e.latitude != null && e.longitude != null) {
        latest.set(key, { lat: e.latitude, lng: e.longitude, at: e.occurredAt, text: e.locationText });
      }
    }

    const rows = shipments.map((s) => {
      const pos = latest.get(s.id.toString());
      return {
        tracking_number: s.trackingNumber?.number,
        status: s.status,
        status_label: STATUS_META[s.status as ShipmentStatus].label,
        seller: s.order.seller.businessName,
        courier: s.courier?.name ?? null,
        destination: s.destAddress.cityName,
        dest_lat: s.destAddress.latitude, dest_lng: s.destAddress.longitude,
        origin: s.pickupLocation?.address?.cityName ?? null,
        origin_lat: s.pickupLocation?.address?.latitude ?? null,
        origin_lng: s.pickupLocation?.address?.longitude ?? null,
        current_lat: pos?.lat ?? null, current_lng: pos?.lng ?? null,
        current_location: pos?.text ?? null,
        last_event_at: s.lastEventAt,
      };
    });

    const withCoords = rows.filter((r) => r.current_lat != null).length;
    return {
      shipments: rows,
      branches: branches
        .map((b) => ({
          id: b.id, name: b.name, seller: b.seller.businessName,
          city: b.address?.cityName ?? null,
          lat: b.latitude ?? b.address?.latitude ?? null,
          lng: b.longitude ?? b.address?.longitude ?? null,
        }))
        .filter((b) => b.lat != null),
      coverage: {
        total: rows.length,
        with_live_position: withCoords,
        // Stated explicitly so the screen can be honest about what it cannot show.
        note: withCoords === 0
          ? 'No carrier is currently supplying GPS coordinates. Positions are shown at city level only.'
          : null,
      },
    };
  }

  // ── Pickups ─────────────────────────────────────────────────────────────

  @Get('pickups')
  @RequirePermission('pickup.manage')
  async pickups(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (realOnly(query)) where.branch = { seller: REAL_SELLER };
    const days = dayRange(query); // pickup date
    if (days) where.windowFrom = days;

    const [rows, total] = await Promise.all([
      this.prisma.pickupRequest.findMany({
        where, skip, take, orderBy: { windowFrom: 'desc' },
        include: {
          courier: { select: { name: true } },
          branch: { select: { name: true, seller: { select: { businessName: true } } } },
          _count: { select: { items: true } },
        },
      }),
      this.prisma.pickupRequest.count({ where }),
    ]);
    return paged(rows.map((p) => ({
      id: p.id.toString(), status: p.status,
      seller: p.branch.seller.businessName, branch: p.branch.name,
      courier: p.courier.name, parcels: p._count.items,
      window_from: p.windowFrom, window_to: p.windowTo,
      courier_ref: p.courierRef, rider: p.riderName,
    })), total, page, perPage);
  }

  // ── Tracking events ─────────────────────────────────────────────────────

  @Get('tracking-events')
  @RequirePermission('shipment.read')
  async trackingEvents(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.internalStatus = query.status;
    if (query.source) where.source = query.source;
    const term = searchTerm(query.q);
    if (term) {
      where.shipment = {
        trackingNumber: { normalised: { contains: normaliseTrackingNumber(term) } },
      };
    }
    const [rows, total] = await Promise.all([
      this.prisma.trackingEvent.findMany({
        where, skip, take, orderBy: { occurredAt: 'desc' },
        include: {
          shipment: { select: { trackingNumber: { select: { number: true } }, courier: { select: { name: true } } } },
          city: { select: { name: true } },
        },
      }),
      this.prisma.trackingEvent.count({ where }),
    ]);
    return paged(rows.map((e) => ({
      id: e.id.toString(),
      tracking_number: e.shipment.trackingNumber?.number,
      status: e.internalStatus,
      status_label: STATUS_META[e.internalStatus as ShipmentStatus].label,
      description: e.description,
      location: e.city?.name ?? e.locationText,
      courier: e.shipment.courier?.name ?? null,
      source: e.source,
      occurred_at: e.occurredAt, received_at: e.receivedAt,
    })), total, page, perPage);
  }

  // ── Failed deliveries ───────────────────────────────────────────────────

  /**
   * Parcels that are stuck or have failed.
   *
   * Deliberately includes DELIVERY_ATTEMPTED alongside FAILED: an attempted
   * delivery is still recoverable and is where intervention is cheapest. Once
   * it is FAILED the return cost is already committed.
   */
  @Get('failed-deliveries')
  @RequirePermission('shipment.read')
  async failedDeliveries(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {
      status: query.status
        ? query.status
        : { in: ['DELIVERY_ATTEMPTED', 'FAILED'] },
    };
    if (realOnly(query)) Object.assign(where, REAL_SHIPMENT);
    const days = dayRange(query); // when it last went wrong
    if (days) where.lastEventAt = days;
    const [rows, total] = await Promise.all([
      this.prisma.shipment.findMany({
        where, skip, take, orderBy: { lastEventAt: 'desc' },
        include: {
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true } },
          destAddress: { select: { cityName: true } },
          order: { select: { seller: { select: { id: true, businessName: true } }, recipient: { select: { name: true, phone: true } }, customer: { select: { name: true, phone: true } } } },
          events: { where: { internalStatus: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } }, orderBy: { occurredAt: 'desc' }, take: 1 },
          returns: { select: { status: true }, take: 1 },
        },
      }),
      this.prisma.shipment.count({ where }),
    ]);
    return paged(rows.map((s) => ({
      tracking_number: s.trackingNumber?.number,
      status: s.status,
      status_label: STATUS_META[s.status as ShipmentStatus].label,
      seller: s.order.seller.businessName, seller_id: s.order.seller.id,
      recipient: s.order.recipient.name, recipient_phone: s.order.recipient.phone,
      customer: s.order.customer?.name ?? null, customer_phone: s.order.customer?.phone ?? null,
      destination: s.destAddress.cityName,
      courier: s.courier?.name ?? null,
      attempts: s.attempts,
      cod_minor: s.codAmountMinor.toString(),
      reason: s.events[0]?.description ?? null,
      last_event_at: s.lastEventAt,
      return_status: s.returns[0]?.status ?? null,
    })), total, page, perPage);
  }

  // ── Cancellation requests ───────────────────────────────────────────────

  /**
   * Sellers asking us to stop a parcel. Open ones first: each is a parcel the
   * seller believes is dead, and until someone answers it we are still booking
   * a pickup for it.
   */
  @Get('cancellation-requests')
  @RequirePermission('order.read')
  async cancellationRequests(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = query.status ? { status: query.status } : { status: 'REQUESTED' };
    const [rows, total] = await Promise.all([
      this.prisma.cancellationRequest.findMany({
        where, skip, take, orderBy: { requestedAt: 'asc' },
        include: {
          shipment: {
            select: {
              status: true, codAmountMinor: true, bookingState: true,
              trackingNumber: { select: { number: true } },
              courier: { select: { name: true } },
              destAddress: { select: { cityName: true } },
              externalRefs: { where: { isActive: true, type: 'AWB' }, select: { awb: true } },
              order: { select: { seller: { select: { id: true, businessName: true, phone: true } }, recipient: { select: { name: true, phone: true } } } },
            },
          },
        },
      }),
      this.prisma.cancellationRequest.count({ where }),
    ]);
    return paged(rows.map((r) => ({
      id: r.id.toString(),
      status: r.status,
      reason: r.reason,
      requested_at: r.requestedAt,
      decided_at: r.decidedAt,
      decision_note: r.decisionNote,
      tracking_number: r.shipment.trackingNumber?.number ?? null,
      shipment_status: r.shipment.status,
      shipment_status_label: STATUS_META[r.shipment.status as ShipmentStatus].label,
      booking_state: r.shipment.bookingState,
      // The waybill is the whole reason a person has to decide this: with one,
      // the carrier has to be told before we can call the parcel dead.
      external_awb: r.shipment.externalRefs[0]?.awb ?? null,
      seller: r.shipment.order.seller.businessName,
      seller_id: r.shipment.order.seller.id,
      seller_phone: r.shipment.order.seller.phone,
      recipient: r.shipment.order.recipient.name,
      destination: r.shipment.destAddress.cityName,
      courier: r.shipment.courier?.name ?? null,
      cod_minor: r.shipment.codAmountMinor.toString(),
    })), total, page, perPage);
  }

  // ── Returns ─────────────────────────────────────────────────────────────

  @Get('returns')
  @RequirePermission('return.read')
  async returns(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    const [rows, total, summary] = await Promise.all([
      this.prisma.returnRequest.findMany({
        where, skip, take, orderBy: { requestedAt: 'desc' },
        include: {
          shipment: {
            select: {
              trackingNumber: { select: { number: true } },
              courier: { select: { name: true } },
              order: { select: { seller: { select: { businessName: true } }, recipient: { select: { name: true } } } },
            },
          },
        },
      }),
      this.prisma.returnRequest.count({ where }),
      this.prisma.returnRequest.groupBy({ by: ['status'], _count: true }),
    ]);
    return {
      ...paged(rows.map((r) => ({
        id: r.id.toString(),
        tracking_number: r.shipment.trackingNumber?.number,
        seller: r.shipment.order.seller.businessName,
        recipient: r.shipment.order.recipient.name,
        courier: r.shipment.courier?.name ?? null,
        origin: r.origin, status: r.status,
        reason: r.reasonText ?? r.reasonCode,
        fee_minor: r.feeChargedMinor.toString(),
        fee_waived: r.feeWaived,
        carrier_at_fault: r.carrierAtFault,
        requested_at: r.requestedAt, received_at: r.receivedAt,
      })), total, page, perPage),
      summary: summary.map((s) => ({ status: s.status, count: s._count })),
    };
  }

  @Post('failed-deliveries/:trackingNumber/resolve')
  @RequirePermission('return.manage')
  async resolveFailed(
    @Param('trackingNumber') trackingNumber: string,
    @Body() dto: ResolveDto,
    @CurrentUser() principal: Principal,
  ) {
    const tn = await this.prisma.trackingNumber.findUnique({
      where: { normalised: normaliseTrackingNumber(trackingNumber) },
    });
    if (!tn?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({
      where: { id: tn.shipmentId }, include: { order: true, chargeLines: true },
    });
    // Only a parcel actually waiting on a decision can be resolved — this
    // endpoint must not flip a delivered or cancelled parcel.
    if (!['DELIVERY_ATTEMPTED', 'FAILED'].includes(shipment.status)) {
      throw new BadRequestException({ code: 'NOT_FAILED', message: `This parcel is ${shipment.status.toLowerCase()}, not awaiting a decision` });
    }
    if (dto.action === 'RETURN') {
      const open = await this.prisma.returnRequest.findFirst({ where: { shipmentId: shipment.id, status: { in: ['REQUESTED', 'ACCEPTED', 'RETURNING' as never] } } });
      if (open) throw new ConflictException({ code: 'RETURN_OPEN', message: `A return (#${open.id}) is already open for this parcel` });
    }

    // Cancelling is the one real cancellation, not a status flip: it closes
    // the order and the COD row, posts the outbound leg the parcel already
    // flew, and tells the carrier — the same as the Cancel button.
    if (dto.action === 'CANCEL') {
      const reason = dto.note?.trim() || 'Cancelled after a failed delivery';
      await performCancellation(this.prisma, {
        shipmentId: shipment.id, reason, actorUserId: BigInt(principal.userId),
        description: `Cancelled: ${reason}`, auditAction: 'failed_delivery.cancel', allowAfterPickup: true, ledger: this.ledger,
      });
      await this.prisma.cancellationRequest.updateMany({
        where: { shipmentId: shipment.id, status: 'REQUESTED' },
        data: { status: 'APPROVED', decidedBy: BigInt(principal.userId), decidedAt: new Date(), decisionNote: reason },
      });
      this.gateway.cancelWithCarrier(shipment.id).catch(() => undefined);
      return { tracking_number: tn.number, action: dto.action };
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.action === 'REATTEMPT') {
        const ok = await reopenForRedelivery(tx, this.ledger, {
          shipmentId: shipment.id, actorUserId: BigInt(principal.userId), trackingNumber: tn.number,
          description: dto.note ?? 'Redelivery arranged by operations',
        });
        if (!ok) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This parcel has already been dealt with — refresh the page' });
      } else if (dto.action === 'RETURN') {
        // Accepting here must charge exactly what the returns desk would:
        // the seller's RETURN fee rule and the carrier's return cost, both as
        // charge lines and as ledger postings.
        const plan = await tx.sellerPricing.findFirst({ where: { sellerId: shipment.order.sellerId }, orderBy: { effectiveFrom: 'desc' }, select: { planId: true } });
        const rules = await tx.feeRule.findMany({ where: { isActive: true, feeType: 'RETURN' } });
        const rule = pickReturnRule(rules, { sellerId: shipment.order.sellerId, planId: plan?.planId ?? null, courierId: shipment.courierId });
        const freight = sumTypes(shipment.chargeLines, ['COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE']);
        const fee = rule ? applyRateMode(money(freight < 0n ? 0n : freight, shipment.currency), rule, shipment.currency).minor : 0n;
        const carrierCost = rule?.courierCostMinor ?? 0n;
        const request = await tx.returnRequest.create({
          data: {
            companyId: 1, shipmentId: shipment.id, origin: 'FAILED_DELIVERY',
            status: 'ACCEPTED', reasonCode: 'DELIVERY_FAILED', reasonText: dto.note ?? null,
            requestedBy: BigInt(principal.userId), acceptedAt: new Date(),
            feeChargedMinor: fee,
          },
        });
        void request;
        if (fee > 0n) {
          await tx.chargeLine.create({ data: { shipmentId: shipment.id, type: 'RETURN_FEE', amountMinor: fee, currency: shipment.currency, payer: 'SELLER', payee: 'PLATFORM', description: 'Return fee' } });
        }
        if (carrierCost > 0n && !shipment.chargeLines.some((c) => c.type === 'COURIER_RETURN_COST')) {
          await tx.chargeLine.create({ data: { shipmentId: shipment.id, type: 'COURIER_RETURN_COST', amountMinor: carrierCost, currency: shipment.currency, payer: 'PLATFORM', payee: 'COURIER', description: 'Courier return charge' } });
        }
        if (fee > 0n || carrierCost > 0n) {
          await this.ledger.persist(tx, postReturnFee({ shipmentId: shipment.id, sellerId: shipment.order.sellerId, courierId: shipment.courierId, fee: money(fee, shipment.currency), courierCost: money(carrierCost, shipment.currency), postedAt: new Date() }), BigInt(principal.userId));
        }
        await tx.shipment.update({
          where: { id: shipment.id },
          data: { status: 'RETURN_REQUESTED', statusRank: STATUS_META.RETURN_REQUESTED.rank },
        });
        await queueWhatsAppStatus(tx, { shipmentId: shipment.id, status: 'RETURN_REQUESTED', trackingNumber: tn.number });
        await tx.trackingEvent.create({
          data: {
            companyId: 1, shipmentId: shipment.id, internalStatus: 'RETURN_REQUESTED',
            rank: STATUS_META.RETURN_REQUESTED.rank,
            description: dto.note ?? 'Return to sender arranged',
            occurredAt: new Date(), source: 'MANUAL', createdBy: BigInt(principal.userId),
          },
        });
      }

      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(principal.userId),
          entityType: 'Shipment', entityId: shipment.id.toString(),
          action: `failed_delivery.${dto.action.toLowerCase()}`,
          newValue: { note: dto.note ?? null }, isSensitive: false,
        },
      });
      return { tracking_number: tn.number, action: dto.action };
    });
  }

  // ── Seller applications, branches, staff ────────────────────────────────

  @Get('seller-applications')
  @RequirePermission('seller.read')
  async applications(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {
      status: query.status ? query.status : { in: ['PENDING', 'REJECTED'] },
    };
    const [rows, total] = await Promise.all([
      this.prisma.seller.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          documents: true, bankAccounts: true,
          branches: { include: { address: true } },
          pricing: { include: { plan: true }, take: 1, orderBy: { effectiveFrom: 'desc' } },
        },
      }),
      this.prisma.seller.count({ where }),
    ]);
    return paged(rows.map((s) => ({
      id: s.id, business_name: s.businessName, owner_name: s.ownerName,
      phone: s.phone, email: s.email,
      registration_no: s.registrationNo, nic: s.nic,
      status: s.status, status_reason: s.statusReason,
      address: s.branches[0]?.address
        ? `${s.branches[0].address.line1}, ${s.branches[0].address.cityName}`
        : null,
      bank: s.bankAccounts[0]
        ? `${s.bankAccounts[0].bankName} ••••${s.bankAccounts[0].accountNoLast4}`
        : null,
      documents: s.documents.length,
      requested_plan: s.pricing[0]?.plan.name ?? null,
      created_at: s.createdAt,
    })), total, page, perPage);
  }

  /**
   * The partner network as geography: every seller branch as a pin, plus the
   * district rollup the pins add up to.
   *
   * Declared before `branches/:id`-shaped routes so "map" is never read as an
   * id. Unplaced branches are returned rather than dropped — a screen that
   * quietly plots 18 of 21 branches is worse than one that names the three.
   */
  @Get('branches/map')
  // shipment.read, not seller.read: the live desk (pickup planning) reads this
  // map too, and it shows nothing a parcel list does not already name.
  @RequirePermission('shipment.read')
  async branchMap(@Query() query: { seller_id?: string; status?: string }) {
    const where: Record<string, unknown> = { deletedAt: null };
    if (query.seller_id) where.sellerId = Number(query.seller_id);
    // Whitelisted: an unknown value would reach Prisma as an enum and 500.
    if (query.status && SELLER_STATUSES.includes(query.status)) where.seller = { status: query.status };

    const branches = await this.prisma.branch.findMany({
      where,
      orderBy: [{ seller: { businessName: 'asc' } }, { name: 'asc' }],
      select: {
        id: true, name: true, code: true, phone: true, isActive: true,
        latitude: true, longitude: true,
        seller: { select: { id: true, businessName: true, status: true } },
        address: {
          select: {
            line1: true, line2: true, cityName: true, district: true, postalCode: true,
            latitude: true, longitude: true,
            city: { select: { name: true, district: true, latitude: true, longitude: true } },
          },
        },
        _count: { select: { orders: true, staff: true, pickupRequests: true } },
      },
    });

    // Parcels waiting at the door: booked but not yet collected. Counted per
    // branch so the pin can carry the number a pickup desk actually plans by.
    // CREATED is left out — an unconfirmed shipment is not yet a pickup.
    const waiting = await this.prisma.shipment.findMany({
      where: {
        status: { in: ['CONFIRMED', 'PICKUP_REQUESTED'] },
        order: { branchId: { in: branches.map((b) => b.id) } },
      },
      select: { order: { select: { branchId: true } } },
    });
    const pendingByBranch = new Map<number, number>();
    for (const s of waiting) {
      const id = s.order.branchId;
      if (id != null) pendingByBranch.set(id, (pendingByBranch.get(id) ?? 0) + 1);
    }

    const pins: Record<string, unknown>[] = [];
    const unplaced: Record<string, unknown>[] = [];
    const byDistrict = new Map<string, { branches: number; sellers: Set<number>; orders: number; pending: number }>();

    for (const b of branches) {
      const district = b.address?.district ?? b.address?.city?.district ?? null;
      const city = b.address?.cityName ?? b.address?.city?.name ?? null;
      const common = {
        id: b.id, name: b.name, code: b.code, phone: b.phone, is_active: b.isActive,
        seller_id: b.seller.id, seller: b.seller.businessName, seller_status: b.seller.status,
        city, district,
        address: b.address
          ? [b.address.line1, b.address.line2, b.address.cityName, b.address.postalCode]
            .filter(Boolean).join(', ')
          : null,
        orders: b._count.orders, staff: b._count.staff, pickups: b._count.pickupRequests,
        pending_pickup: pendingByBranch.get(b.id) ?? 0,
      };

      const point = resolveBranchPoint(b);
      if (point) {
        pins.push({ ...common, lat: point.lat, lng: point.lng, precision: point.precision });
      } else {
        unplaced.push({ ...common, reason: missingGeoReason(b) });
      }

      const key = district ?? 'Unknown district';
      const bucket = byDistrict.get(key) ?? { branches: 0, sellers: new Set<number>(), orders: 0, pending: 0 };
      bucket.branches += 1;
      bucket.sellers.add(b.seller.id);
      bucket.orders += b._count.orders;
      bucket.pending += common.pending_pickup;
      byDistrict.set(key, bucket);
    }

    const districts = [...byDistrict.entries()]
      .map(([district, d]) => ({ district, branches: d.branches, sellers: d.sellers.size, orders: d.orders, pending_pickup: d.pending }))
      .sort((a, b) => b.branches - a.branches || a.district.localeCompare(b.district));

    return {
      pins, unplaced, districts,
      summary: {
        branches: branches.length,
        placed: pins.length,
        sellers: new Set(branches.map((b) => b.seller.id)).size,
        cities: new Set(pins.map((p) => p.city).filter(Boolean)).size,
        districts: districts.filter((d) => d.district !== 'Unknown district').length,
        exact: pins.filter((p) => p.precision !== 'city').length,
        pending_pickup: waiting.length,
        pending_unplaced: unplaced.reduce((n, u) => n + (u.pending_pickup as number), 0),
      },
    };
  }

  @Get('branches')
  @RequirePermission('branch.manage')
  async branches(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = { deletedAt: null };
    if (query.seller_id) where.sellerId = Number(query.seller_id);
    const term = searchTerm(query.q);
    if (term) where.name = { contains: term, mode: 'insensitive' };

    const [rows, total] = await Promise.all([
      this.prisma.branch.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          seller: { select: { id: true, businessName: true } },
          address: { select: { line1: true, cityId: true, cityName: true, postalCode: true } },
          _count: { select: { orders: true, staff: true, pickupRequests: true } },
        },
      }),
      this.prisma.branch.count({ where }),
    ]);
    return paged(rows.map((b) => ({
      id: b.id, name: b.name, code: b.code,
      seller: b.seller.businessName, seller_id: b.seller.id,
      location: b.address ? `${b.address.line1}, ${b.address.cityName}` : null,
      line1: b.address?.line1 ?? null, city_id: b.address?.cityId ?? null, postal_code: b.address?.postalCode ?? null,
      phone: b.phone, is_active: b.isActive,
      orders: b._count.orders, staff: b._count.staff, pickups: b._count.pickupRequests,
    })), total, page, perPage);
  }

  @Get('seller-staff')
  @RequirePermission('staff.manage')
  async staff(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.seller_id) where.branch = { sellerId: Number(query.seller_id) };
    const term = searchTerm(query.q);
    if (term) where.user = { name: { contains: term, mode: 'insensitive' } };

    const [rows, total] = await Promise.all([
      this.prisma.branchStaff.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { id: true, name: true, email: true, phone: true, status: true, lastLoginAt: true } },
          branch: { select: { name: true, seller: { select: { businessName: true } } } },
        },
      }),
      this.prisma.branchStaff.count({ where }),
    ]);
    return paged(rows.map((s) => ({
      id: s.id.toString(), name: s.user.name, email: s.user.email, phone: s.user.phone,
      seller: s.branch.seller.businessName, branch: s.branch.name,
      status: s.user.status, is_active: s.isActive, last_login_at: s.user.lastLoginAt,
    })), total, page, perPage);
  }

  // ── Global search ───────────────────────────────────────────────────────

  /**
   * One box across every identifier an operator might be handed.
   *
   * Results are grouped by type rather than ranked into one list: someone who
   * pasted a phone number wants the customer, and someone who pasted a waybill
   * wants the parcel — flattening both into a relevance-ordered list makes each
   * of them scan past the other.
   */
  @Get('search')
  @RequirePermission('shipment.read')
  async search(@Query('q') q: string) {
    // A `String` metatype is also skipped by ValidationPipe, so the cap and the
    // LIKE-wildcard strip have to happen here: a bare `%` would otherwise match
    // every row of six tables at once.
    const term = searchTerm(q, 60) ?? '';
    if (term.length < 2) return { query: term, groups: [] };

    const normalised = normaliseTrackingNumber(term);
    const [shipments, sellers, recipients, customers, branches, couriers, settlements] = await Promise.all([
      this.prisma.shipment.findMany({
        where: {
          OR: [
            { trackingNumber: { normalised: { contains: normalised } } },
            { externalRefs: { some: { awb: { contains: term, mode: 'insensitive' } } } },
            { order: { sellerReference: { contains: term, mode: 'insensitive' } } },
          ],
        },
        take: 8,
        include: {
          trackingNumber: { select: { number: true } },
          order: { select: { recipient: { select: { name: true } } } },
        },
      }),
      this.prisma.seller.findMany({
        where: { deletedAt: null, OR: [
          { businessName: { contains: term, mode: 'insensitive' } },
          { ownerName: { contains: term, mode: 'insensitive' } },
          { phone: { contains: term } }, { email: { contains: term, mode: 'insensitive' } },
        ] },
        take: 6, select: { id: true, businessName: true, ownerName: true, status: true },
      }),
      this.prisma.recipient.findMany({
        where: { OR: [
          { phone: { contains: term } },
          { name: { contains: term, mode: 'insensitive' } },
          { email: { contains: term, mode: 'insensitive' } },
        ] },
        take: 6, select: { id: true, name: true, phone: true },
      }),
      this.prisma.customer.findMany({
        where: { OR: [
          { phone: { contains: term } },
          { name: { contains: term, mode: 'insensitive' } },
          { nic: { contains: term, mode: 'insensitive' } },
        ] },
        take: 6, select: { id: true, name: true, phone: true, seller: { select: { businessName: true } } },
      }),
      this.prisma.branch.findMany({
        where: { name: { contains: term, mode: 'insensitive' }, deletedAt: null },
        take: 5, select: { id: true, name: true, seller: { select: { businessName: true } } },
      }),
      this.prisma.courier.findMany({
        where: { name: { contains: term, mode: 'insensitive' }, archivedAt: null },
        take: 5, select: { id: true, name: true, integrationType: true },
      }),
      this.prisma.settlement.findMany({
        where: { paymentReference: { contains: term, mode: 'insensitive' } },
        take: 5, include: { seller: { select: { businessName: true } } },
      }),
    ]);

    const groups = [
      { type: 'Shipments', items: shipments.map((s) => ({
        label: s.trackingNumber?.number ?? '', sub: `${s.order.recipient.name ?? ''} · ${s.status}`,
        href: `/admin/shipments/${s.trackingNumber?.number}`,
      })) },
      { type: 'Sellers', items: sellers.map((s) => ({
        label: s.businessName, sub: `${s.ownerName} · ${s.status}`, href: `/admin/sellers/${s.id}`,
      })) },
      { type: 'Recipients', items: recipients.map((r) => ({
        label: r.name ?? r.phone, sub: r.phone, href: `/admin/recipients?q=${encodeURIComponent(r.phone)}`,
      })) },
      { type: 'Customers', items: customers.map((c) => ({
        label: c.name, sub: `${c.phone} · ${c.seller.businessName}`, href: `/admin/customers/${c.id}`,
      })) },
      { type: 'Branches', items: branches.map((b) => ({
        label: b.name, sub: b.seller.businessName, href: `/admin/branches?q=${encodeURIComponent(b.name)}`,
      })) },
      { type: 'Carriers', items: couriers.map((c) => ({
        label: c.name, sub: c.integrationType, href: `/admin/carriers/${c.id}`,
      })) },
      { type: 'Settlements', items: settlements.map((s) => ({
        label: s.paymentReference ?? `Settlement #${s.id}`, sub: s.seller.businessName,
        href: `/admin/settlements`,
      })) },
    ].filter((g) => g.items.length > 0);

    return {
      query: term,
      is_tracking_number: looksLikeTrackingNumber(term),
      groups,
    };
  }
}
