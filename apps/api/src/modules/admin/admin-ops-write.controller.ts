import {
  BadRequestException, ConflictException, Body, Controller, Delete, NotFoundException, Param, Patch, Post, UseGuards,
} from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumberString, IsOptional, IsPositive, IsString, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { bigIntId, intId } from '../../common/validators.js';
import { STATUS_META } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { canonicalPhone } from '../../common/phone.js';
import { cancelShipment as performCancellation, chargeOutcome } from '../../common/cancel-shipment.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { normaliseTrackingNumber } from '../tracking/tracking-number.js';
import { checkPolicy, hashPassword } from '../identity/password.js';
import type { Principal } from '../identity/authorization.js';

class ShipmentEditDto {
  @IsOptional() @IsString() @MaxLength(120) recipientName?: string;
  @IsOptional() @IsString() @MaxLength(40) recipientPhone?: string;
  @IsOptional() @IsString() @MaxLength(200) line1?: string;
  @IsOptional() @IsString() @MaxLength(200) line2?: string;
  @IsOptional() @IsInt() cityId?: number;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @IsOptional() @IsInt() @Min(1) weightGrams?: number;
  @IsOptional() @IsString() @MaxLength(500) handlingNotes?: string;
  @IsOptional() @IsBoolean() isFragile?: boolean;
}

class ZoneCitiesDto {
  @IsArray() @ArrayMaxSize(5000) @IsInt({ each: true }) @IsPositive({ each: true }) cityIds!: number[];
}

class ReasonDto {
  @IsString() @MinLength(1) @MaxLength(300) reason!: string;
  /** The desk checked with the delivery company: the parcel was not collected. */
  @IsOptional() @IsBoolean() carrierNotCollected?: boolean;
}

class ServiceabilityDto {
  @IsInt() @IsPositive() serviceId!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @IsInt({ each: true }) @IsPositive({ each: true }) destZoneIds!: number[];
  @IsOptional() @IsBoolean() codAllowed?: boolean;
}

class StaffActiveDto {
  @IsBoolean() isActive!: boolean;
}

class CancelDecisionDto {
  @IsIn(['APPROVE', 'REJECT']) action!: 'APPROVE' | 'REJECT';
  /** The desk checked with the delivery company: the parcel was not collected. */
  @IsOptional() @IsBoolean() carrierNotCollected?: boolean;
  /** Required on a refusal — the seller is told why in their own portal. */
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class TicketAssignDto {
  /** A user id, or null to unassign. */
  @ValidateIf((o: TicketAssignDto) => o.userId !== null) @IsNumberString({ no_symbols: true }) @MaxLength(18) userId!: string | null;
}

class CarrierZoneDto {
  @IsString() @MinLength(1) @MaxLength(20) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsInt() countryId?: number;
}

class StaffInviteDto {
  @IsInt() branchId!: number;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MaxLength(160) email!: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
  @IsIn(['branch_manager', 'seller_staff']) roleSlug!: string;
}

class TemplateCreateDto {
  @IsString() @MinLength(3) @MaxLength(80) event!: string;
  @IsIn(['PUSH', 'SMS', 'EMAIL', 'IN_APP', 'WHATSAPP']) channel!: string;
  @IsOptional() @IsString() @MaxLength(10) locale?: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(60, { each: true }) variables!: string[];
}

class TicketReplyDto {
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
  @IsOptional() @IsBoolean() isInternal?: boolean;
}

@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminOpsWriteController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: CarrierGatewayService,
    private readonly notifications: NotificationsService,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * A parcel the delivery company already holds a waybill for may be on a van
   * while our own status still says "confirmed" — the carrier's scans do not
   * always reach us. Cancelling it as "never collected" reverses every charge,
   * and if it is then delivered anyway nobody is billed for it. So the desk is
   * asked to say it checked, once, before such a cancel goes through.
   */
  private async assertNotWithCarrier(shipmentId: bigint, confirmed: boolean | undefined): Promise<void> {
    if (confirmed) return;
    const s = await this.prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId },
      select: { status: true, externalRefs: { where: { isActive: true, type: 'AWB' }, select: { awb: true }, take: 1 } },
    });
    if (STATUS_META[s.status].rank >= STATUS_META.PICKED_UP.rank) return;
    const awb = s.externalRefs[0]?.awb;
    if (!awb) return;
    throw new ConflictException({
      code: 'CARRIER_HAS_WAYBILL',
      message: `The delivery company already has waybill ${awb} for this parcel. If they collected it, set its real status first — then the cancel keeps the charges. If you checked and it was never collected, confirm to cancel it with no charge.`,
    });
  }

  private async shipmentOf(trackingNumber: string) {
    const tn = await this.prisma.trackingNumber.findUnique({
      where: { normalised: normaliseTrackingNumber(trackingNumber) },
    });
    if (!tn?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    return this.prisma.shipment.findUniqueOrThrow({
      where: { id: tn.shipmentId }, include: { order: { include: { recipient: true } }, destAddress: true },
    });
  }

  /**
   * Edits a shipment before it leaves the seller.
   *
   * Refused once picked up: the carrier is already carrying the parcel to the
   * address on the label, and changing our record would make the two disagree.
   * After pickup an address problem is handled as a failed-delivery decision.
   */
  @Patch('shipments/:trackingNumber')
  @RequirePermission('order.update')
  async editShipment(@Param('trackingNumber') tn: string, @Body() dto: ShipmentEditDto, @CurrentUser() p: Principal) {
    const s = await this.shipmentOf(tn);
    if (STATUS_META[s.status].rank >= STATUS_META.PICKED_UP.rank) {
      throw new BadRequestException({
        code: 'ALREADY_DISPATCHED',
        message: `This parcel is ${STATUS_META[s.status].label.toLowerCase()} and the label is already with the carrier. Use the failed-delivery flow to correct an address.`,
      });
    }

    const city = dto.cityId ? await this.prisma.city.findUnique({ where: { id: dto.cityId } }) : null;
    if (dto.cityId && !city) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'City not found' });

    const recipientPhone = dto.recipientPhone ? canonicalPhone(dto.recipientPhone) ?? dto.recipientPhone.trim() : undefined;
    await this.prisma.$transaction(async (tx) => {
      // The name and phone go on this delivery's address only. The recipient
      // row is shared by every seller who ever shipped to that number: editing
      // it renamed the person on other shops' orders, and a phone already in
      // use failed on the unique key. Same rule as the seller's own edit.
      await tx.address.update({
        where: { id: s.destAddressId },
        data: {
          line1: dto.line1?.trim(), line2: dto.line2?.trim(),
          cityId: city?.id, cityName: city?.name, district: city?.district,
          postalCode: dto.postalCode?.trim(),
          contactName: dto.recipientName?.trim(), contactPhone: recipientPhone,
        },
      });
      await tx.shipment.update({
        where: { id: s.id },
        data: { weightGrams: dto.weightGrams, handlingNotes: dto.handlingNotes, isFragile: dto.isFragile },
      });
      // A changed label needs reprinting. Bumping the version keeps the old one
      // on record so a dispute about "which label was on the parcel" is answerable.
      await tx.shipmentLabel.updateMany({ where: { shipmentId: s.id }, data: { version: { increment: 1 } } });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Shipment', entityId: s.id.toString(),
          action: 'shipment.edited',
          oldValue: { line1: s.destAddress.line1, weight: s.weightGrams },
          newValue: { line1: dto.line1, weight: dto.weightGrams, city: city?.name },
        },
      });
    });
    return { tracking_number: tn, edited: true, note: 'Reprint the label — the previous version is retained.' };
  }

  @Post('shipments/:trackingNumber/cancel')
  @RequirePermission('order.cancel')
  async cancelShipment(@Param('trackingNumber') tn: string, @Body() body: ReasonDto, @CurrentUser() p: Principal) {
    const s = await this.shipmentOf(tn);
    const reason = body.reason.trim();
    if (!reason) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A cancellation reason is required' });
    await this.assertNotWithCarrier(s.id, body.carrierNotCollected);
    const { afterPickup } = await performCancellation(this.prisma, {
      shipmentId: s.id, reason, actorUserId: BigInt(p.userId),
      description: `Cancelled: ${reason}`,
      auditAction: 'shipment.cancelled', allowAfterPickup: true,
      // After pickup the outbound leg is posted, so the seller's balance,
      // statement and the carrier's bill all see the parcel that went out.
      ledger: this.ledger,
    });
    // Any request the seller had open is answered by the act of cancelling.
    await this.prisma.cancellationRequest.updateMany({
      where: { shipmentId: s.id, status: 'REQUESTED' },
      data: { status: 'APPROVED', decidedBy: BigInt(p.userId), decidedAt: new Date(), decisionNote: reason },
    });
    this.gateway.cancelWithCarrier(s.id).catch(() => undefined);
    return {
      tracking_number: tn, status: 'CANCELLED',
      // The charge outcome is stated rather than implied, because it differs.
      charges: chargeOutcome(afterPickup),
    };
  }

  /**
   * Answers a seller's cancellation request.
   *
   * Approving runs exactly the same cancellation an operator would run by
   * hand — same charge reversal, same carrier call — so there is one way a
   * parcel dies, not two. Refusing leaves the parcel alone and hands the
   * seller the reason.
   */
  @Post('cancellation-requests/:id/decision')
  @RequirePermission('order.cancel')
  async decideCancellation(@Param('id') id: string, @Body() dto: CancelDecisionDto, @CurrentUser() p: Principal) {
    const request = await this.prisma.cancellationRequest.findUnique({
      where: { id: bigIntId(id, 'id') },
      include: { shipment: { select: { id: true, orderId: true, trackingNumber: { select: { number: true } } } } },
    });
    if (!request) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Cancellation request not found' });
    if (request.status !== 'REQUESTED') {
      throw new BadRequestException({ code: 'ALREADY_DECIDED', message: `This request was already ${request.status.toLowerCase()}` });
    }
    const note = dto.note?.trim() ?? '';
    if (dto.action === 'REJECT' && !note) {
      throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Tell the seller why the parcel cannot be cancelled' });
    }
    const trackingNumber = request.shipment.trackingNumber?.number ?? '';

    if (dto.action === 'REJECT') {
      await this.prisma.$transaction(async (tx) => {
        await tx.cancellationRequest.update({
          where: { id: request.id },
          data: { status: 'REJECTED', decidedBy: BigInt(p.userId), decidedAt: new Date(), decisionNote: note },
        });
        await tx.auditLog.create({
          data: {
            companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Shipment', entityId: request.shipmentId.toString(),
            action: 'shipment.cancel_request_rejected', newValue: { note, requestId: request.id.toString() },
          },
        });
      });
      this.notifySeller(request.shipmentId, 'shipment.cancel_request_rejected', `Cancellation refused — ${trackingNumber}`,
        `We could not cancel ${trackingNumber}: ${note}`, trackingNumber);
      return { id: request.id.toString(), tracking_number: trackingNumber, status: 'REJECTED', note };
    }

    const reason = note || request.reason;
    await this.assertNotWithCarrier(request.shipmentId, dto.carrierNotCollected);
    const { afterPickup } = await performCancellation(this.prisma, {
      shipmentId: request.shipmentId, reason, actorUserId: BigInt(p.userId),
      description: `Cancelled at the seller's request: ${reason}`,
      auditAction: 'shipment.cancel_request_approved',
      auditDetail: { requestId: request.id.toString() },
      allowAfterPickup: false,
    });
    await this.prisma.cancellationRequest.update({
      where: { id: request.id },
      data: { status: 'APPROVED', decidedBy: BigInt(p.userId), decidedAt: new Date(), decisionNote: note || null },
    });
    this.gateway.cancelWithCarrier(request.shipmentId).catch(() => undefined);
    this.notifySeller(request.shipmentId, 'shipment.cancel_request_approved', `Cancelled — ${trackingNumber}`,
      `${trackingNumber} has been cancelled as you asked. ${chargeOutcome(afterPickup)}`, trackingNumber);
    return { id: request.id.toString(), tracking_number: trackingNumber, status: 'APPROVED', charges: chargeOutcome(afterPickup) };
  }

  /** In-app note to everyone who can see this seller's parcels. Never blocks the decision. */
  private notifySeller(shipmentId: bigint, event: string, subject: string, body: string, trackingNumber: string): void {
    void this.notifications.sellerNote(shipmentId, event, subject, body, { tracking_number: trackingNumber, link: `/seller/shipments/${trackingNumber}` })
      .catch(() => undefined);
  }

  // ── Carrier zones ───────────────────────────────────────────────────────

  @Post('carriers/:id/zones')
  @RequirePermission('courier.manage')
  async createCarrierZone(@Param('id') id: string, @Body() dto: CarrierZoneDto, @CurrentUser() p: Principal) {
    const z = await this.prisma.courierZone.create({
      data: { courierId: intId(id), code: dto.code.trim().toUpperCase(), name: dto.name.trim(), countryId: dto.countryId ?? null },
    });
    await this.audit(p, 'CourierZone', z.id, 'courier_zone.created', null, { code: z.code });
    return { id: z.id, code: z.code };
  }

  /**
   * Replaces the city membership of a carrier zone.
   *
   * Whole-set replacement rather than add/remove endpoints: the UI shows a
   * checklist, and "what is in this zone" should be exactly what was saved,
   * never the sum of a sequence of partial edits someone lost track of.
   */
  @Patch('carrier-zones/:id/cities')
  @RequirePermission('courier.manage')
  async setZoneCities(@Param('id') id: string, @Body() dto: ZoneCitiesDto, @CurrentUser() p: Principal) {
    const zone = await this.prisma.courierZone.findUnique({ where: { id: intId(id) } });
    if (!zone) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Zone not found' });

    // A city belongs to at most one zone per carrier, or serviceability becomes
    // a contradiction. Moving it here removes it from the other zone.
    await this.prisma.$transaction(async (tx) => {
      await tx.courierZoneCity.deleteMany({
        where: { zone: { courierId: zone.courierId }, cityId: { in: dto.cityIds } },
      });
      await tx.courierZoneCity.deleteMany({ where: { courierZoneId: zone.id } });
      await tx.courierZoneCity.createMany({
        data: dto.cityIds.map((cityId) => ({ courierZoneId: zone.id, cityId })),
      });
    });
    await this.audit(p, 'CourierZone', zone.id, 'courier_zone.cities_set', null, { count: dto.cityIds.length });
    return { id: zone.id, cities: dto.cityIds.length };
  }

  @Post('carrier-zones/:id/serviceability')
  @RequirePermission('courier.manage')
  async setServiceability(@Param('id') id: string, @Body() body: ServiceabilityDto, @CurrentUser() p: Principal) {
    const originZoneId = intId(id);
    for (const destZoneId of body.destZoneIds) {
      await this.prisma.courierServiceability.upsert({
        where: { courierServiceId_originZoneId_destZoneId: { courierServiceId: body.serviceId, originZoneId, destZoneId } },
        update: { isServiceable: true, codAllowed: body.codAllowed ?? true },
        create: { courierServiceId: body.serviceId, originZoneId, destZoneId, isServiceable: true, codAllowed: body.codAllowed ?? true },
      });
    }
    await this.audit(p, 'CourierServiceability', originZoneId, 'serviceability.set', null, { routes: body.destZoneIds.length });
    return { origin_zone: originZoneId, routes: body.destZoneIds.length };
  }

  @Delete('carrier-services/:id')
  @RequirePermission('courier.manage')
  async disableService(@Param('id') id: string, @CurrentUser() p: Principal) {
    const s = await this.prisma.courierService.update({ where: { id: intId(id) }, data: { isActive: false } });
    await this.audit(p, 'CourierService', s.id, 'service.disabled', null, null);
    return { id: s.id, is_active: false };
  }

  // ── Seller staff ────────────────────────────────────────────────────────

  // A new login with a password the creator chose is a way in to that shop —
  // the same power as resetting the merchant's password, so the same gate.
  @Post('seller-staff')
  @RequirePermission('seller.impersonate')
  async inviteStaff(@Body() dto: StaffInviteDto, @CurrentUser() p: Principal) {
    const policy = checkPolicy(dto.password);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });

    const branch = await this.prisma.branch.findUnique({ where: { id: dto.branchId } });
    if (!branch) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found' });

    const email = dto.email.trim().toLowerCase();
    const taken = await this.prisma.user.findFirst({ where: { companyId: 1, email } });
    if (taken) throw new BadRequestException({ code: 'EMAIL_TAKEN', message: 'An account with this email already exists' });

    const role = await this.prisma.role.findUniqueOrThrow({ where: { companyId_slug: { companyId: 1, slug: dto.roleSlug } } });

    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          companyId: 1, type: 'SELLER_USER', status: 'ACTIVE', name: dto.name.trim(),
          email, phone: dto.phone?.trim() ?? null, passwordHash: await hashPassword(dto.password),
        },
      });
      await tx.userRole.create({
        data: { userId: u.id, roleId: role.id, scopeType: 'BRANCH', scopeId: BigInt(branch.id), createdBy: BigInt(p.userId) },
      });
      await tx.branchStaff.create({ data: { branchId: branch.id, userId: u.id, roleId: role.id, isActive: true } });
      return u;
    });
    await this.audit(p, 'User', Number(user.id), 'seller_staff.created', null, { email, branch: branch.name, role: role.slug });
    return { id: user.id.toString(), email, role: role.name, branch: branch.name };
  }

  @Patch('seller-staff/:id')
  @RequirePermission('staff.manage')
  async updateStaff(@Param('id') id: string, @Body() body: StaffActiveDto, @CurrentUser() p: Principal) {
    const row = await this.prisma.branchStaff.update({
      where: { id: bigIntId(id) }, data: { isActive: body.isActive }, include: { user: true },
    });
    if (!body.isActive) {
      await this.prisma.session.updateMany({
        where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'STAFF_DISABLED' },
      });
    }
    await this.audit(p, 'BranchStaff', Number(row.id), body.isActive ? 'seller_staff.enabled' : 'seller_staff.disabled', null, { email: row.user.email });
    return { id: row.id.toString(), is_active: row.isActive };
  }

  // ── Notification templates ──────────────────────────────────────────────

  @Post('notifications/templates')
  @RequirePermission('notification_template.manage')
  async createTemplate(@Body() dto: TemplateCreateDto, @CurrentUser() p: Principal) {
    const used = [...dto.body.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]!);
    const unknown = used.filter((v) => !dto.variables.includes(v));
    if (unknown.length) {
      throw new BadRequestException({
        code: 'UNKNOWN_VARIABLE',
        message: `Body uses ${unknown.map((u) => `{{${u}}}`).join(', ')} which is not in the declared variables`,
      });
    }
    if (dto.channel === 'EMAIL' && !dto.subject) {
      throw new BadRequestException({ code: 'SUBJECT_REQUIRED', message: 'Email templates need a subject' });
    }
    const t = await this.prisma.notificationTemplate.create({
      data: {
        companyId: 1, event: dto.event.trim(), channel: dto.channel as never, locale: dto.locale ?? 'en',
        subject: dto.subject ?? null, body: dto.body, variables: dto.variables, updatedBy: BigInt(p.userId),
      },
    });
    await this.audit(p, 'NotificationTemplate', Number(t.id), 'template.created', null, { event: t.event, channel: t.channel }, true);
    return { id: t.id.toString(), event: t.event };
  }

  @Delete('notifications/templates/:id')
  @RequirePermission('notification_template.manage')
  async disableTemplate(@Param('id') id: string, @CurrentUser() p: Principal) {
    const t = await this.prisma.notificationTemplate.update({ where: { id: bigIntId(id) }, data: { isActive: false } });
    await this.audit(p, 'NotificationTemplate', Number(t.id), 'template.disabled', null, null, true);
    return { id: t.id.toString(), is_active: false };
  }

  // ── Tickets ─────────────────────────────────────────────────────────────

  @Post('tickets/:id/reply')
  @RequirePermission('ticket.manage')
  async reply(@Param('id') id: string, @Body() dto: TicketReplyDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id: bigIntId(id) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ticket not found' });
    const author = await this.prisma.user.findUnique({ where: { id: BigInt(p.userId) }, select: { name: true } });

    const msg = await this.prisma.$transaction(async (tx) => {
      const m = await tx.ticketMessage.create({
        data: { ticketId: t.id, authorUserId: BigInt(p.userId), authorName: author?.name ?? 'Staff', isInternal: dto.isInternal ?? false, body: dto.body.trim() },
      });
      await tx.supportTicket.update({
        where: { id: t.id },
        data: {
          firstResponseAt: t.firstResponseAt ?? (dto.isInternal ? undefined : new Date()),
          // An external reply moves the ball to the customer; an internal note does not.
          status: !dto.isInternal && t.status === 'OPEN' ? 'WAITING_ON_USER' : undefined,
          assignedToUserId: t.assignedToUserId ?? BigInt(p.userId),
        },
      });
      return m;
    });
    return { id: msg.id.toString(), is_internal: msg.isInternal };
  }

  @Post('tickets/:id/assign')
  @RequirePermission('ticket.manage')
  async assign(@Param('id') id: string, @Body() body: TicketAssignDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.supportTicket.update({
      where: { id: bigIntId(id) },
      data: { assignedToUserId: body.userId ? bigIntId(body.userId, 'userId') : null, status: body.userId ? 'IN_PROGRESS' : undefined },
    });
    await this.audit(p, 'SupportTicket', Number(t.id), 'ticket.assigned', null, { to: body.userId });
    return { id: t.id.toString(), assigned_to: body.userId };
  }

  private async audit(p: Principal, entityType: string, entityId: number | bigint, action: string, oldValue: unknown, newValue: unknown, sensitive = false) {
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
        entityType, entityId: String(entityId), action,
        oldValue: (oldValue ?? undefined) as never, newValue: (newValue ?? undefined) as never, isSensitive: sensitive,
      },
    });
  }
}
