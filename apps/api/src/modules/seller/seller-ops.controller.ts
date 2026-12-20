import {
  Logger, BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, UseGuards,
  Header,
} from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { PartialType } from '@nestjs/swagger';
import { bigIntId, intId } from '../../common/validators.js';
import { encryptSecret } from '../../common/vault.js';
import { STATUS_META, SYSTEM_ROLES } from '@avc/shared-types';
import { AuthGuard, PermissionGuard, SellerSurfaceGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PageQuery, paged, pageParams } from '../../common/pagination.js';
import { PrismaService } from '../../common/prisma.service.js';
import { cancelShipment, chargeOutcome, isCancellable } from '../../common/cancel-shipment.js';
import { assertBranchAllowed, branchScopeOf, branchWhere } from '../../common/branch-scope.js';
import { queueWhatsAppStatus } from '../whatsapp/whatsapp-queue.js';
import { canonicalPhone } from '../../common/phone.js';
import { colomboDate, colomboDays, colomboRange } from '../../common/dates.js';
import { buildDayBook } from './day-book.js';
import { describeCycle, nextPayout, type SettlementCycle } from '../settlement/cycle.js';
import { SELLER_REMITTANCE } from '../settlement/collections.js';
import { AccountStatementService, statementHtml, statementView } from '../settlement/account-statement.js';
import { StatementService } from '../settlement/statement.service.js';
import { EarningsService, earningsWindow } from '../settlement/earnings.service.js';
import { earningsHtml } from '../settlement/earnings.js';
import { OrderBookService } from '../settlement/order-book.service.js';
import { sellerOrdersCsv, sellerOrdersHtml, sellerOrdersView } from '../settlement/order-book.js';
import { OrdersService } from '../orders/orders.service.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';
import { checkPolicy, hashPassword, verifyPassword } from '../identity/password.js';
import { normaliseTrackingNumber } from '../tracking/tracking-number.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { reopenForRedelivery } from '../tracking/status-apply.js';
import type { Principal } from '../identity/authorization.js';

/** Seller roles by authority; a login may only add or switch off logins below its own. */
const STAFF_RANK: Record<string, number> = { seller_staff: 1, branch_manager: 2, seller_owner: 3 };
const staffRank = (slug: string): number => STAFF_RANK[slug] ?? 3;
const callerRank = (p: Principal): number => Math.max(0, ...p.roleSlugs.map((r) => STAFF_RANK[r] ?? 0));

class BranchDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(20) code?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsString() @MinLength(3) @MaxLength(200) line1!: string;
  @IsInt() cityId!: number;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
}
class BranchUpdateDto extends PartialType(BranchDto) {
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class StaffActiveDto {
  @IsBoolean() isActive!: boolean;
}
class ReasonDto {
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
class CancelRequestDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}
class ReplyDto {
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
}
class StaffDto {
  @IsInt() branchId!: number;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MaxLength(160) email!: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
  @IsIn(['branch_manager', 'seller_staff']) roleSlug!: string;
}
class ReturnDecisionDto {
  @IsIn(['REATTEMPT', 'CORRECT_ADDRESS', 'RETURN']) action!: string;
  @IsOptional() @IsString() @MaxLength(200) line1?: string;
  @IsOptional() @IsInt() cityId?: number;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(400) note?: string;
}
class PickupDto {
  @IsInt() branchId!: number;
  @IsInt() courierId!: number;
  @IsDateString() windowFrom!: string;
  @IsDateString() windowTo!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(40, { each: true }) trackingNumbers!: string[];
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
class ProfileDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsIn(['MANUAL', 'CHEAPEST', 'FASTEST', 'RECOMMENDED', 'PRIORITY']) selectionStrategy?: string;
  @IsOptional() @IsIn(['en', 'si', 'ta']) locale?: string;
}
class PasswordDto { @IsString() current!: string; @IsString() @MinLength(10) @MaxLength(200) next!: string }
class BankDto {
  @IsString() @MinLength(2) @MaxLength(120) bankName!: string;
  @IsOptional() @IsString() @MaxLength(120) branchName?: string;
  @IsString() @MinLength(6) @MaxLength(40) accountNumber!: string;
  @IsString() @MinLength(2) @MaxLength(120) holderName!: string;
}
/**
 * A day-book window. Both ends are Colombo calendar days, inclusive, and both
 * are optional: no dates at all means today.
 */
class DayBookQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @IsOptional() @Type(() => Number) @IsInt() branch_id?: number;
}

export class EarningsQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @IsOptional() @IsIn(['day', 'month']) group?: string;
}

class TicketDto {
  @IsIn(['DELIVERY_ISSUE', 'COURIER_ISSUE', 'PAYMENT_ISSUE', 'COD_ISSUE', 'TECHNICAL_ISSUE', 'OTHER']) category!: string;
  @IsString() @MinLength(3) @MaxLength(200) subject!: string;
  @IsString() @MinLength(3) @MaxLength(4000) body!: string;
  @IsOptional() @IsString() @MaxLength(40) trackingNumber?: string;
}

/** ISO dates only; anything else is ignored rather than guessed at. */
export function parseRange(from?: string, to?: string): { from: Date | null; to: Date | null } {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const d = (v?: string) => { const t = v ? new Date(v) : null; return t && !Number.isNaN(t.getTime()) ? t : null; };
  // A bare date is a Colombo calendar day, like every other report here —
  // read as UTC it put 00:00–05:30 local on the wrong side of the line.
  const start = from && day.test(from) ? colomboRange(from, from).gte : d(from);
  const end = to && day.test(to) ? new Date(colomboRange(to, to).lt.getTime() - 1) : d(to);
  return { from: start, to: end };
}

@Controller('v1/seller')
@UseGuards(AuthGuard, SellerSurfaceGuard, PermissionGuard)
export class SellerOpsController {
  private readonly logger = new Logger(SellerOpsController.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: CarrierGatewayService,
    private readonly orders: OrdersService,
    private readonly statements: StatementService,
    private readonly accountStatements: AccountStatementService,
    private readonly earnings: EarningsService,
    private readonly orderBook: OrderBookService,
    private readonly ledger: LedgerService,
  ) {}

  private sid(p: Principal): number {
    if (p.sellerId == null) throw new ForbiddenException({ code: 'NOT_A_SELLER_USER', message: 'This endpoint requires a seller account' });
    return p.sellerId;
  }

  /** Every seller-owned object is fetched through an ownership predicate, never by id alone. */
  private async ownedShipment(p: Principal, tn: string) {
    const t = await this.prisma.trackingNumber.findUnique({ where: { normalised: normaliseTrackingNumber(tn) } });
    if (!t?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findFirst({ where: { id: t.shipmentId, order: { sellerId: this.sid(p), ...branchWhere(p) } }, include: { order: true, destAddress: true, events: { where: { internalStatus: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } }, orderBy: { occurredAt: 'desc' }, take: 1 } } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    return { s, number: t.number };
  }

  // ═══ Branches ═══════════════════════════════════════════════════════════

  @Post('branches')
  @RequirePermission('branch.manage')
  async createBranch(@Body() dto: BranchDto, @CurrentUser() p: Principal) {
    const city = await this.prisma.city.findUnique({ where: { id: dto.cityId } });
    if (!city) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'City not found' });
    const b = await this.prisma.$transaction(async (tx) => {
      const address = await tx.address.create({ data: { companyId: 1, line1: dto.line1.trim(), cityId: city.id, cityName: city.name, district: city.district, postalCode: dto.postalCode ?? null, countryId: city.countryId, contactPhone: dto.phone ?? null } });
      const branch = await tx.branch.create({ data: { companyId: 1, sellerId: this.sid(p), name: dto.name.trim(), code: dto.code?.trim().toUpperCase() ?? null, phone: dto.phone ?? null, addressId: address.id, isActive: true } });
      await tx.pickupLocation.create({ data: { branchId: branch.id, label: 'Main pickup', addressId: address.id, contactPhone: dto.phone ?? null, isActive: true } });
      return branch;
    });
    return { id: b.id, name: b.name };
  }

  @Patch('branches/:id')
  @RequirePermission('branch.manage')
  async updateBranch(@Param('id') id: string, @Body() dto: BranchUpdateDto, @CurrentUser() p: Principal) {
    const existing = await this.prisma.branch.findFirst({ where: { id: intId(id), sellerId: this.sid(p) } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Branch not found' });
    assertBranchAllowed(p, existing.id);
    const b = await this.prisma.branch.update({ where: { id: existing.id }, data: { name: dto.name?.trim(), code: dto.code?.trim().toUpperCase(), phone: dto.phone, isActive: dto.isActive } });
    if ((dto.line1 || dto.cityId) && existing.addressId) {
      const city = dto.cityId ? await this.prisma.city.findUnique({ where: { id: dto.cityId } }) : null;
      await this.prisma.address.update({ where: { id: existing.addressId }, data: { line1: dto.line1?.trim(), cityId: city?.id, cityName: city?.name, district: city?.district, postalCode: dto.postalCode } });
    }
    return { id: b.id, name: b.name, is_active: b.isActive };
  }

  // ═══ Staff ══════════════════════════════════════════════════════════════

  @Get('staff')
  @RequirePermission('staff.manage')
  async staff(@CurrentUser() p: Principal) {
    const scope = branchScopeOf(p);
    const rows = await this.prisma.branchStaff.findMany({ where: { branch: { sellerId: this.sid(p) }, ...(scope ? { branchId: { in: scope } } : {}) }, include: { user: true, branch: { select: { name: true } }, }, orderBy: { createdAt: 'desc' } });
    const roles = await this.prisma.role.findMany({ select: { id: true, name: true } });
    const roleName = new Map(roles.map((r) => [r.id, r.name]));
    return rows.map((s) => ({ id: s.id.toString(), name: s.user.name, email: s.user.email, phone: s.user.phone, branch: s.branch.name, role: roleName.get(s.roleId) ?? '', is_active: s.isActive, last_login_at: s.user.lastLoginAt, is_me: s.userId.toString() === String(p.userId) }));
  }

  @Post('staff')
  @RequirePermission('staff.manage')
  async invite(@Body() dto: StaffDto, @CurrentUser() p: Principal) {
    const policy = checkPolicy(dto.password);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    const branch = await this.prisma.branch.findFirst({ where: { id: dto.branchId, sellerId: this.sid(p) } });
    if (!branch) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found' });
    assertBranchAllowed(p, branch.id);
    if (staffRank(dto.roleSlug) >= callerRank(p)) throw new ForbiddenException({ code: 'ROLE_TOO_HIGH', message: 'Only the shop owner can add a branch manager' });
    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findFirst({ where: { companyId: 1, email } })) throw new BadRequestException({ code: 'EMAIL_TAKEN', message: 'An account with this email already exists' });
    const role = await this.prisma.role.findUniqueOrThrow({ where: { companyId_slug: { companyId: 1, slug: dto.roleSlug } } });
    const u = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { companyId: 1, type: 'SELLER_USER', status: 'ACTIVE', name: dto.name.trim(), email, phone: dto.phone?.trim() ?? null, passwordHash: await hashPassword(dto.password) } });
      await tx.userRole.create({ data: { userId: user.id, roleId: role.id, scopeType: 'BRANCH', scopeId: BigInt(branch.id), createdBy: BigInt(p.userId) } });
      await tx.branchStaff.create({ data: { branchId: branch.id, userId: user.id, roleId: role.id, isActive: true } });
      return user;
    });
    return { id: u.id.toString(), email, role: role.name, branch: branch.name };
  }

  @Patch('staff/:id')
  @RequirePermission('staff.manage')
  async toggleStaff(@Param('id') id: string, @Body() body: StaffActiveDto, @CurrentUser() p: Principal) {
    const row = await this.prisma.branchStaff.findFirst({ where: { id: bigIntId(id), branch: { sellerId: this.sid(p) } } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Staff member not found' });
    assertBranchAllowed(p, row.branchId);
    if (row.userId.toString() === String(p.userId)) throw new BadRequestException({ code: 'CANNOT_DISABLE_SELF', message: 'You cannot disable your own account' });
    // A manager may switch counter staff on and off, never the owner or
    // another manager — otherwise one manager can lock the owner out of the
    // business they own.
    const target = await this.prisma.role.findUnique({ where: { id: row.roleId }, select: { slug: true } });
    if (staffRank(target?.slug ?? SYSTEM_ROLES.SELLER_OWNER) >= callerRank(p)) {
      throw new ForbiddenException({ code: 'ROLE_TOO_HIGH', message: 'Only the shop owner can change this login' });
    }
    const u = await this.prisma.branchStaff.update({ where: { id: row.id }, data: { isActive: body.isActive } });
    if (!body.isActive) await this.prisma.session.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'STAFF_DISABLED' } });
    return { id: u.id.toString(), is_active: u.isActive };
  }

  // ═══ Returns / failed deliveries ════════════════════════════════════════

  @Get('returns')
  @RequirePermission('return.read')
  async returns(@CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const [failing, returns] = await Promise.all([
      this.prisma.shipment.findMany({
        // Branch-limited logins see their own branches only — these rows carry recipient phones and addresses.
        where: { order: { sellerId, ...branchWhere(p) }, status: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } }, orderBy: { lastEventAt: 'desc' },
        include: { trackingNumber: true, destAddress: true, order: { include: { recipient: true } }, events: { where: { internalStatus: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } }, orderBy: { occurredAt: 'desc' }, take: 1 } },
      }),
      this.prisma.returnRequest.findMany({ where: { shipment: { order: { sellerId, ...branchWhere(p) } } }, orderBy: { requestedAt: 'desc' }, include: { shipment: { include: { trackingNumber: true } } } }),
    ]);
    return {
      needs_decision: failing.map((s) => ({ tracking_number: s.trackingNumber?.number, status: s.status, status_label: STATUS_META[s.status].label, recipient: s.order.recipient.name, phone: s.order.recipient.phone, address: `${s.destAddress.line1}, ${s.destAddress.cityName}`, attempts: s.attempts, reason: s.events[0]?.description ?? null, cod_minor: s.codAmountMinor.toString(), last_event_at: s.lastEventAt })),
      returns: returns.map((r) => ({ id: r.id.toString(), tracking_number: r.shipment.trackingNumber?.number, origin: r.origin, status: r.status, reason: r.reasonText ?? r.reasonCode, fee_minor: r.feeChargedMinor.toString(), fee_waived: r.feeWaived, requested_at: r.requestedAt, received_at: r.receivedAt })),
    };
  }

  /**
   * The seller's decision on a failed delivery: try again, fix the address
   * and try again, or take it back. The return charge is shown before they
   * choose, never after.
   */
  @Post('returns/:trackingNumber/decision')
  @RequirePermission('return.manage')
  async decide(@Param('trackingNumber') tn: string, @Body() dto: ReturnDecisionDto, @CurrentUser() p: Principal) {
    const { s, number } = await this.ownedShipment(p, tn);
    if (!['DELIVERY_ATTEMPTED', 'FAILED'].includes(s.status)) throw new BadRequestException({ code: 'NOT_FAILED', message: 'This parcel is not awaiting a decision' });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (dto.action === 'CORRECT_ADDRESS') {
        const city = dto.cityId ? await tx.city.findUnique({ where: { id: dto.cityId } }) : null;
        // The phone number is the recipient's identity across every seller, so a
        // correction goes on this delivery's address — not on the recipient row.
        await tx.address.update({ where: { id: s.destAddressId }, data: { line1: dto.line1?.trim(), cityId: city?.id, cityName: city?.name, district: city?.district, contactPhone: (dto.phone ? canonicalPhone(dto.phone) ?? dto.phone.trim() : '') || undefined } });
      }
      if (dto.action === 'RETURN') {
        // Conditional on the status read above: a delivery landing in between
        // must not be overwritten, and a double-click must not open two returns.
        const moved = await tx.shipment.updateMany({
          where: { id: s.id, status: { in: ['DELIVERY_ATTEMPTED', 'FAILED'] } },
          data: { status: 'RETURN_REQUESTED', statusRank: STATUS_META.RETURN_REQUESTED.rank, lastEventAt: now },
        });
        if (moved.count !== 1) throw new ConflictException({ code: 'STATUS_CHANGED', message: 'This parcel changed status a moment ago — refresh and check it again' });
        await tx.returnRequest.create({ data: { companyId: 1, shipmentId: s.id, origin: 'FAILED_DELIVERY', status: 'REQUESTED', reasonCode: 'SELLER_ACCEPTED', reasonText: dto.note ?? null, requestedBy: BigInt(p.userId) } });
        await tx.trackingEvent.create({ data: { companyId: 1, shipmentId: s.id, internalStatus: 'RETURN_REQUESTED', rank: STATUS_META.RETURN_REQUESTED.rank, description: 'Seller accepted the return', occurredAt: now, source: 'MANUAL', createdBy: BigInt(p.userId) } });
        await queueWhatsAppStatus(tx, { shipmentId: s.id, status: 'RETURN_REQUESTED', occurredAt: now, trackingNumber: number });
      } else {
        const ok = await reopenForRedelivery(tx, this.ledger, {
          shipmentId: s.id, actorUserId: BigInt(p.userId), trackingNumber: number,
          description: dto.action === 'CORRECT_ADDRESS' ? 'Address corrected by seller — redelivery arranged' : (dto.note ?? 'Redelivery requested by seller'),
        });
        if (!ok) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This parcel has already been dealt with — refresh the page' });
      }
      await tx.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Shipment', entityId: s.id.toString(), action: `seller.return.${dto.action.toLowerCase()}`, newValue: { note: dto.note } } });
    });
    return { tracking_number: number, action: dto.action };
  }

  @Post('shipments/:trackingNumber/cancel')
  @RequirePermission('order.cancel')
  async cancel(@Param('trackingNumber') tn: string, @Body() body: ReasonDto, @CurrentUser() p: Principal) {
    const { s, number } = await this.ownedShipment(p, tn);
    const reason = body.reason?.trim() || 'Cancelled by seller';
    const { afterPickup } = await cancelShipment(this.prisma, {
      shipmentId: s.id, reason, actorUserId: BigInt(p.userId),
      description: 'Cancelled by seller before pickup',
      auditAction: 'seller.shipment.cancelled', allowAfterPickup: false,
    });
    // The carrier is told after our state is final; a failure there becomes an ops task, never a live booking.
    this.gateway.cancelWithCarrier(s.id).catch((e) => this.logger.warn(`cancel with carrier ${s.id}: ${(e as Error).message}`));
    return { tracking_number: number, status: 'CANCELLED', charges: chargeOutcome(afterPickup) };
  }

  // ═══ Cancellation requests ══════════════════════════════════════════════

  /**
   * "Please stop this one." A parcel we have already handed to the carrier
   * carries their waybill, so pulling it back is a phone call to their desk,
   * not a database write — the seller asks, and platform staff decide.
   *
   * Open only while the parcel is still with the seller. Once it has been
   * collected the answer is a return, which is a different flow with a
   * different charge.
   */
  @Post('shipments/:trackingNumber/cancel-request')
  @RequirePermission('order.cancel_request')
  async requestCancel(@Param('trackingNumber') tn: string, @Body() dto: CancelRequestDto, @CurrentUser() p: Principal) {
    const { s, number } = await this.ownedShipment(p, tn);
    if (STATUS_META[s.status].isTerminal) {
      throw new BadRequestException({ code: 'ALREADY_TERMINAL', message: `This parcel is already ${s.status.toLowerCase()}` });
    }
    if (!isCancellable(s.status)) {
      throw new BadRequestException({
        code: 'ALREADY_DISPATCHED',
        message: 'The carrier has already collected this parcel. Ask for it to be sent back from the Returns screen instead.',
      });
    }
    const open = await this.prisma.cancellationRequest.findFirst({ where: { shipmentId: s.id, status: 'REQUESTED' } });
    if (open) {
      throw new BadRequestException({ code: 'ALREADY_REQUESTED', message: 'A cancellation request for this parcel is already with our team' });
    }

    const row = await this.prisma.cancellationRequest.create({
      data: { companyId: 1, shipmentId: s.id, status: 'REQUESTED', reason: dto.reason.trim(), requestedBy: BigInt(p.userId) },
    });
    await this.prisma.trackingEvent.create({
      data: {
        companyId: 1, shipmentId: s.id, internalStatus: s.status, rank: STATUS_META[s.status].rank,
        description: `Seller asked us to cancel: ${dto.reason.trim()}`, occurredAt: new Date(),
        source: 'MANUAL', isCustomerVisible: false, createdBy: BigInt(p.userId),
      },
    });
    return {
      id: row.id.toString(), tracking_number: number, status: 'REQUESTED',
      note: 'Our team will confirm shortly. Keep the parcel until then — the delivery charge is only dropped once the cancellation is approved.',
    };
  }

  /** The seller changed their mind about changing their mind. */
  @Post('shipments/:trackingNumber/cancel-request/withdraw')
  @RequirePermission('order.cancel_request')
  async withdrawCancel(@Param('trackingNumber') tn: string, @CurrentUser() p: Principal) {
    const { s, number } = await this.ownedShipment(p, tn);
    const updated = await this.prisma.cancellationRequest.updateMany({
      where: { shipmentId: s.id, status: 'REQUESTED' },
      data: { status: 'WITHDRAWN', decidedBy: BigInt(p.userId), decidedAt: new Date(), decisionNote: 'Withdrawn by the seller' },
    });
    if (updated.count === 0) throw new BadRequestException({ code: 'NOT_REQUESTED', message: 'There is no open cancellation request for this parcel' });
    return { tracking_number: number, status: 'WITHDRAWN' };
  }

  // ═══ Pickups ════════════════════════════════════════════════════════════

  @Get('pickups')
  @RequirePermission('pickup.manage')
  async pickups(@CurrentUser() p: Principal) {
    const own = branchWhere(p).branchId;
    const rows = await this.prisma.pickupRequest.findMany({ where: { branch: { sellerId: this.sid(p) }, ...(own ? { branchId: own } : {}) }, orderBy: { windowFrom: 'desc' }, include: { courier: { select: { name: true } }, branch: { select: { name: true } }, _count: { select: { items: true } } } });
    return rows.map((r) => ({ id: r.id.toString(), status: r.status, branch: r.branch.name, courier: r.courier.name, parcels: r._count.items, window_from: r.windowFrom, window_to: r.windowTo, courier_ref: r.courierRef, rider: r.riderName, rider_phone: r.riderPhone }));
  }

  @Get('pickups/ready')
  @RequirePermission('pickup.manage')
  async ready(@CurrentUser() p: Principal, @Query('branch_id', new ParseIntPipe({ optional: true })) branchId?: number) {
    if (branchId) assertBranchAllowed(p, branchId);
    const rows = await this.prisma.shipment.findMany({
      where: { order: { sellerId: this.sid(p), ...(branchId ? { branchId } : branchWhere(p)) }, status: 'CONFIRMED', pickupItems: { none: { pickupRequest: { status: { in: ['REQUESTED', 'SCHEDULED'] } } } } },
      include: { trackingNumber: true, courier: { select: { id: true, name: true } }, order: { select: { recipient: { select: { name: true } }, branchId: true } }, destAddress: { select: { cityName: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((s) => ({ tracking_number: s.trackingNumber?.number, courier_id: s.courierId, courier: s.courier?.name, branch_id: s.order.branchId, recipient: s.order.recipient.name, destination: s.destAddress.cityName, weight_grams: s.weightGrams, cod_minor: s.codAmountMinor.toString() }));
  }

  @Post('pickups')
  @RequirePermission('pickup.manage')
  async createPickup(@Body() dto: PickupDto, @CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const branch = await this.prisma.branch.findFirst({ where: { id: dto.branchId, sellerId } });
    if (!branch) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found' });
    assertBranchAllowed(p, branch.id);
    const from = new Date(dto.windowFrom), to = new Date(dto.windowTo);
    if (!(to > from)) throw new BadRequestException({ code: 'INVALID_WINDOW', message: 'The pickup window must end after it starts' });
    const numbers = dto.trackingNumbers.map(normaliseTrackingNumber);
    // Same predicate as /pickups/ready: confirmed, this carrier, not already on an open manifest.
    const shipments = await this.prisma.shipment.findMany({ where: { trackingNumber: { normalised: { in: numbers } }, order: { sellerId, branchId: branch.id }, courierId: dto.courierId, status: 'CONFIRMED', pickupItems: { none: { pickupRequest: { status: { in: ['REQUESTED', 'SCHEDULED'] } } } } }, select: { id: true } });
    if (shipments.length === 0) throw new BadRequestException({ code: 'NO_PARCELS', message: 'None of those parcels are with that carrier and ready for pickup' });
    const pk = await this.prisma.$transaction(async (tx) => {
      const created = await tx.pickupRequest.create({ data: { companyId: 1, branchId: branch.id, courierId: dto.courierId, status: 'REQUESTED', windowFrom: from, windowTo: to, notes: dto.notes ?? null, createdBy: BigInt(p.userId) } });
      await tx.pickupRequestItem.createMany({ data: shipments.map((s) => ({ pickupRequestId: created.id, shipmentId: s.id })) });
      await tx.shipment.updateMany({ where: { id: { in: shipments.map((s) => s.id) }, status: 'CONFIRMED' }, data: { status: 'PICKUP_REQUESTED', statusRank: STATUS_META.PICKUP_REQUESTED.rank, lastEventAt: new Date() } });
      for (const s of shipments) {
        await tx.trackingEvent.create({ data: { companyId: 1, shipmentId: s.id, internalStatus: 'PICKUP_REQUESTED', rank: STATUS_META.PICKUP_REQUESTED.rank, description: `Pickup requested from ${branch.name}`, occurredAt: new Date(), source: 'SYSTEM', isCustomerVisible: false } });
        // Recorded, not announced: PICKUP_REQUESTED has no counterpart on the
        // WhatsApp service, and is not customer-visible here either.
        await queueWhatsAppStatus(tx, { shipmentId: s.id, status: 'PICKUP_REQUESTED' });
      }
      return created;
    });
    return { id: pk.id.toString(), parcels: shipments.length, skipped: dto.trackingNumbers.length - shipments.length };
  }

  // ═══ Day book ═══════════════════════════════════════════════════════════

  /**
   * What the shop did, day by day.
   *
   * Gated on `report.view`, which counter staff do not hold: a clerk books
   * parcels, an owner or branch manager reads the takings. Branch managers
   * see their own branches only, through the same predicate every other
   * seller query uses.
   */
  @Get('day-book')
  @RequirePermission('report.view')
  async dayBook(@CurrentUser() p: Principal, @Query() query: DayBookQuery) {
    const sellerId = this.sid(p);
    const to = query.to ?? colomboDate();
    const from = query.from ?? to;
    if (from > to) {
      throw new BadRequestException({ code: 'BAD_RANGE', message: 'The start of the range is after its end' });
    }
    // A year of parcels loaded into memory to be summed is a way to take the
    // API down from a seller account. A quarter covers every question a day
    // book answers; anything longer belongs in an export.
    if (colomboDays(from, to).length > 92) {
      throw new BadRequestException({ code: 'RANGE_TOO_LONG', message: 'Choose a range of 92 days or less' });
    }
    const window = colomboRange(from, to);

    if (query.branch_id != null) assertBranchAllowed(p, query.branch_id);
    const branchFilter = query.branch_id != null ? { branchId: query.branch_id } : branchWhere(p);

    const [seller, rows] = await Promise.all([
      this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { currency: true } }),
      this.prisma.shipment.findMany({
        where: {
          order: { sellerId, ...branchFilter },
          // Two clocks, so two ways in: booked in the window, or delivered in
          // it. A parcel can qualify on either and is counted once on each.
          OR: [{ order: { createdAt: window } }, { deliveredAt: window }],
        },
        select: {
          status: true, deliveredAt: true, codAmountMinor: true,
          trackingNumber: { select: { number: true } },
          order: {
            select: {
              createdAt: true, branchId: true, createdBy: true, deliveryPayer: true,
              // The shop's own sale, kept apart from the delivery charge the
              // rider may be collecting alongside it.
              codAmountMinor: true,
              branch: { select: { name: true } },
            },
          },
          chargeLines: { select: { type: true, amountMinor: true } },
          codTransaction: { select: { collectedMinor: true, collectedAt: true } },
        },
      }),
    ]);

    // `orders.createdBy` is a plain user id with no relation, so the names
    // come in one extra query rather than one per row.
    const userIds = [...new Set(rows.map((r) => r.order.createdBy).filter((id): id is bigint => id != null))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
      : [];
    const nameOf = new Map(users.map((u) => [u.id.toString(), u.name]));

    return buildDayBook(
      rows.map((r) => ({
        trackingNumber: r.trackingNumber?.number ?? '',
        bookedAt: r.order.createdAt,
        deliveredAt: r.deliveredAt,
        status: r.status,
        branchId: r.order.branchId,
        branchName: r.order.branch?.name ?? null,
        bookedByUserId: r.order.createdBy?.toString() ?? null,
        bookedByName: r.order.createdBy != null ? nameOf.get(r.order.createdBy.toString()) ?? null : null,
        deliveryPayer: r.order.deliveryPayer === 'SENDER' ? 'SENDER' : 'RECIPIENT',
        goodsMinor: r.order.codAmountMinor,
        codAmountMinor: r.codAmountMinor,
        codCollectedMinor: r.codTransaction?.collectedMinor ?? 0n,
        codCollectedAt: r.codTransaction?.collectedAt ?? null,
        charges: r.chargeLines,
      })),
      { from, to, currency: seller.currency },
    );
  }

  // ═══ Money — which way the account runs ═════════════════════════════════

  /**
   * The seller's money position, in the direction it actually runs.
   *
   * A seller's account with LEOEX is two-way and the old screens only ever
   * showed one side of it. Cash-on-delivery the carrier has remitted is ours
   * to pay them; the delivery charges their senders paid across their counter
   * are theirs to hand back. Either can be the larger number, so this leads
   * with **which way it runs** rather than assuming a payout and leaving a
   * shop that owes money to work it out from a negative sign.
   *
   * Everything here is derived from the same charge lines, COD rows and
   * adjustments the statement is built from, so this screen and the statement
   * can never disagree.
   */
  /**
   * The seller's account statement: every movement in date order with a
   * running balance, tied to the balance on the home screen.
   */
  @Get('statement')
  @RequirePermission('settlement.read')
  async statement(@CurrentUser() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    return statementView(await this.accountStatements.build(this.sid(p), parseRange(from, to)));
  }

  @Get('statement/print')
  @RequirePermission('settlement.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async statementPrint(@CurrentUser() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    return statementHtml(await this.accountStatements.build(this.sid(p), parseRange(from, to)));
  }

  /**
   * What the shop made with LEOEX, month by month (or day by day): commission
   * on delivered parcels, less the COD fees and return costs, with sales,
   * payouts and cash handed in beside it. `?from=&to=` Colombo days,
   * `?group=day|month`.
   */
  @Get('earnings')
  @RequirePermission('settlement.read')
  async earningsReport(@CurrentUser() p: Principal, @Query() q: EarningsQuery) {
    return this.earnings.forSeller(this.sid(p), earningsWindow(q));
  }

  @Get('earnings/print')
  @RequirePermission('settlement.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async earningsPrint(@CurrentUser() p: Principal, @Query() q: EarningsQuery) {
    return earningsHtml(await this.earnings.forSeller(this.sid(p), earningsWindow(q)));
  }

  /**
   * The shop's orders, one line each: COD, delivery charge, fees, commission
   * and what the parcel nets them, with the payout that carried it.
   * `?from=&to=` are the booking days (Colombo). No carrier cost or LEOEX
   * margin — that is the platform's side of the book.
   */
  @Get('orders-statement')
  @RequirePermission('settlement.read')
  async ordersStatement(@CurrentUser() p: Principal, @Query() q: EarningsQuery) {
    return sellerOrdersView(await this.orderBook.build(earningsWindow(q), { sellerId: this.sid(p) }));
  }

  @Get('orders-statement/print')
  @RequirePermission('settlement.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async ordersStatementPrint(@CurrentUser() p: Principal, @Query() q: EarningsQuery) {
    const sellerId = this.sid(p);
    const s = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { businessName: true } });
    return sellerOrdersHtml(await this.orderBook.build(earningsWindow(q), { sellerId }), { name: s.businessName });
  }

  @Get('orders-statement/csv')
  @RequirePermission('settlement.read')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async ordersStatementCsv(@CurrentUser() p: Principal, @Query() q: EarningsQuery) {
    return sellerOrdersCsv(await this.orderBook.build(earningsWindow(q), { sellerId: this.sid(p) }));
  }

  @Get('payout')
  @RequirePermission('settlement.read')
  async payout(@CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const seller = await this.prisma.seller.findUniqueOrThrow({
      where: { id: sellerId },
      select: {
        currency: true, creditLimitMinor: true, settlementCycle: true, settlementDay: true,
        settlementHoldDays: true,
      },
    });
    const cycle = seller.settlementCycle as SettlementCycle;
    const schedule = nextPayout(cycle, seller.settlementDay);

    const [account, bank, lastPaid, lastCollected, pendingStatements] = await Promise.all([
      this.orders.sellerAccount(sellerId, seller.currency, seller.creditLimitMinor),
      this.prisma.sellerBankAccount.findFirst({
        where: { sellerId }, orderBy: { isPrimary: 'desc' },
        select: { bankName: true, accountNoLast4: true, verifiedAt: true },
      }),
      this.prisma.settlement.findFirst({
        where: { sellerId, status: 'PAID' }, orderBy: { paidAt: 'desc' },
        select: { paidAt: true, netMinor: true, paymentReference: true },
      }),
      this.prisma.adjustment.findFirst({
        where: { sellerId, direction: 'CREDIT', reasonCode: SELLER_REMITTANCE },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, amountMinor: true },
      }),
      this.prisma.settlement.findMany({
        where: { sellerId, status: { in: ['PENDING_APPROVAL', 'APPROVED', 'PROCESSING'] } },
        select: { id: true, netMinor: true, periodFrom: true, periodTo: true, status: true },
        orderBy: { periodTo: 'desc' },
      }),
    ]);

    // What is not payable yet, and why — the first question a small payout
    // produces. Named rather than left as a gap between two numbers.
    const [awaitingCarrier, undelivered] = await Promise.all([
      // "Waiting on the carrier" means delivered and collected, not yet
      // remitted. A PENDING row is a parcel still on the road — counting it
      // here told sellers the carrier was sitting on cash nobody had taken.
      this.prisma.codTransaction.aggregate({
        where: { sellerId, status: { in: ['COLLECTED', 'IN_REMITTANCE', 'DISPUTED'] } },
        _sum: { collectedMinor: true }, _count: true,
      }),
      this.prisma.shipment.count({
        where: { order: { sellerId }, deliveredAt: null, status: { notIn: ['CANCELLED', 'RETURNED', 'FAILED'] } },
      }),
    ]);

    const balance = account.balance.minor;
    // What is posted — the statement's closing. Parcels still on the road are
    // not in it: their charges are paid at the door, or posted when they
    // finish. Asking for them here billed COD shops for every delivery charge
    // a second time.
    const payable = account.payableNow.minor;
    const dueNow = account.dueNow.minor;
    // Cash of ours physically in their till: what senders paid at the counter,
    // less their margin, less what they have already handed in — capped at
    // what is actually due. Without the handed-in part a shop that paid its
    // slip every week still read as holding every rupee it ever took.
    const held = account.counterCash.stillHeld.minor;
    const inTill = held < dueNow ? held : dueNow;
    // Delivery charges on parcels still in transit, which the recipient has
    // not paid anyone yet. It counts against their credit limit — it is
    // exposure — but it is neither payable nor money the shop is holding.
    const inTransit = account.inFlight.minor < 0n ? -account.inFlight.minor : 0n;

    return {
      currency: account.balance.currency,
      // The single fact this screen exists to state. Any posted debt reads as
      // "you hold our cash" so older apps, which know no other word for it,
      // still show the right amount under the right sign.
      direction: payable > 0n ? 'WE_OWE_YOU' : dueNow > 0n ? 'YOU_HOLD_OUR_CASH' : balance < 0n ? 'CHARGES_RUNNING' : 'SQUARE',
      // The headline figure: what we owe them, or what they have to pay now.
      amount_minor: (payable > 0n ? payable : dueNow).toString(),
      // What they have to pay today (the Pay LEOEX figure), and the part of
      // it that is counter cash rather than, say, freight on a returned parcel.
      due_now_minor: dueNow.toString(),
      // Cash of ours physically in their till, right now.
      in_your_till_minor: inTill.toString(),
      // Delivery charges on parcels still moving. Nobody has paid this yet.
      charges_in_transit_minor: inTransit.toString(),
      // The credit position: posted debt + in transit. This is what the limit reads.
      credit_used_minor: (balance < 0n ? -balance : 0n).toString(),
      balance_minor: balance.toString(),

      schedule: {
        cycle,
        label: describeCycle(cycle, seller.settlementDay),
        next_payout_on: schedule?.payoutOn ?? null,
        covers_from: schedule?.from ?? null,
        covers_to: schedule?.to ?? null,
        hold_days: seller.settlementHoldDays,
      },

      // The money in their drawer that is not theirs. This is what "you owe
      // us" is made of, almost always.
      counter_cash: {
        collected_minor: account.counterCash.collected.minor.toString(),
        yours_minor: account.counterCash.yours.minor.toString(),
        owed_minor: account.counterCash.owed.minor.toString(),
        paid_in_minor: account.counterCash.paidIn.minor.toString(),
        still_held_minor: account.counterCash.stillHeld.minor.toString(),
      },

      breakdown: {
        cod_collected_minor: account.breakdown.codCollected.minor.toString(),
        seller_margin_minor: account.breakdown.sellerMargin.minor.toString(),
        delivery_charges_minor: account.breakdown.deliveryCharges.minor.toString(),
        service_fees_minor: account.breakdown.serviceFees.minor.toString(),
        adjustments_minor: account.breakdown.adjustments.minor.toString(),
        carry_forward_minor: account.breakdown.carryForward.minor.toString(),
        awaiting_payout_minor: account.breakdown.awaitingPayout.minor.toString(),
        // Taken back out to get from the balance to what is due now: the
        // charges above include parcels still on the road.
        on_the_way_minor: account.inFlight.minor.toString(),
      },

      not_yet_payable: {
        // Delivered, but the carrier has not paid us for it yet. This is the
        // gap sellers ask about, and it is deliberate: settling on delivery
        // would mean paying out of our own pocket and absorbing every carrier
        // that pays late.
        awaiting_carrier_minor: (awaitingCarrier._sum.collectedMinor ?? 0n).toString(),
        awaiting_carrier_count: awaitingCarrier._count,
        undelivered_parcels: undelivered,
      },

      in_progress: pendingStatements.map((x) => ({
        id: x.id.toString(), status: x.status,
        period_from: x.periodFrom, period_to: x.periodTo,
        net_minor: x.netMinor.toString(),
      })),

      bank: bank ? { name: bank.bankName, last4: bank.accountNoLast4, verified: bank.verifiedAt != null } : null,
      last_paid: lastPaid ? { at: lastPaid.paidAt, amount_minor: lastPaid.netMinor.toString(), reference: lastPaid.paymentReference } : null,
      last_collected: lastCollected ? { at: lastCollected.createdAt, amount_minor: lastCollected.amountMinor.toString() } : null,
    };
  }

  /**
   * The same itemisation the platform sees, for the seller's own next payout.
   *
   * A shop asking "what am I getting, and for which parcels" gets the answer
   * the operator gets, from the same call — so there is no version of this
   * conversation where the two sides are reading different numbers.
   */
  @Get('payout/detail')
  @RequirePermission('settlement.read')
  async payoutDetail(@CurrentUser() p: Principal) {
    const { seller, schedule, detail } = await this.statements.detail(this.sid(p));
    return {
      schedule: schedule
        ? { payout_on: schedule.payoutOn, from: schedule.from, to: schedule.to,
          label: describeCycle(seller.cycle, seller.settlementDay) }
        : null,
      hold_days: seller.holdDays,
      ...detail,
    };
  }

  // ═══ Settlements ════════════════════════════════════════════════════════

  @Get('settlements')
  @RequirePermission('settlement.read')
  async settlements(@CurrentUser() p: Principal, @Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where = { sellerId: this.sid(p), status: { not: 'DRAFT' as const } };
    const [rows, total] = await Promise.all([
      this.prisma.settlement.findMany({ where, skip, take, orderBy: { periodTo: 'desc' }, include: { _count: { select: { items: true } } } }),
      this.prisma.settlement.count({ where }),
    ]);
    return paged(rows.map((s) => ({ id: s.id.toString(), cycle: s.cycle, period_from: s.periodFrom, period_to: s.periodTo, gross_minor: s.grossMinor.toString(), deductions_minor: s.deductionsMinor.toString(), adjustments_minor: s.adjustmentsMinor.toString(), net_minor: s.netMinor.toString(), carry_forward_minor: s.carryForwardMinor.toString(), status: s.status, paid_at: s.paidAt, payment_reference: s.paymentReference, items: s._count.items })), total, page, perPage);
  }

  @Get('settlements/:id')
  @RequirePermission('settlement.read')
  async settlement(@Param('id') id: string, @CurrentUser() p: Principal) {
    const s = await this.prisma.settlement.findFirst({ where: { id: bigIntId(id), sellerId: this.sid(p) }, include: { items: { include: { shipment: { select: { trackingNumber: { select: { number: true } } } } }, orderBy: { id: 'asc' } } } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Statement not found' });
    // A statement that nets to zero because the last one ran short is not an
    // empty statement, and a seller who cannot see that will read it as a
    // missed payment. The shortfall is named on the statement itself.
    return { id: s.id.toString(), cycle: s.cycle, period_from: s.periodFrom, period_to: s.periodTo, status: s.status, gross_minor: s.grossMinor.toString(), deductions_minor: s.deductionsMinor.toString(), adjustments_minor: s.adjustmentsMinor.toString(), net_minor: s.netMinor.toString(), carry_forward_minor: s.carryForwardMinor.toString(), paid_at: s.paidAt, payment_reference: s.paymentReference, lines: s.items.map((i) => ({ tracking_number: i.shipment?.trackingNumber?.number ?? null, type: i.type, amount_minor: i.amountMinor.toString(), description: i.description })) };
  }

  // ═══ Profile, password, bank ════════════════════════════════════════════

  @Get('profile')
  @RequirePermission('order.read')
  async profile(@CurrentUser() p: Principal) {
    const [seller, user, banks, plan] = await Promise.all([
      this.prisma.seller.findUniqueOrThrow({ where: { id: this.sid(p) } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: BigInt(p.userId) } }),
      this.prisma.sellerBankAccount.findMany({ where: { sellerId: this.sid(p) }, orderBy: { isPrimary: 'desc' } }),
      this.prisma.sellerPricing.findFirst({ where: { sellerId: this.sid(p) }, orderBy: { effectiveFrom: 'desc' }, include: { plan: true } }),
    ]);
    return {
      business: { name: seller.businessName, owner: seller.ownerName, phone: seller.phone, email: seller.email, status: seller.status, registration_no: seller.registrationNo, selection_strategy: seller.selectionStrategy, settlement_cycle: seller.settlementCycle, cod_mode: seller.codMode, plan: plan?.plan.name ?? null },
      // The apps hide what a login cannot use — a counter clerk has no day
      // book menu item rather than a menu item that 403s. Roles alone are not
      // enough: a grant can be edited per user, so send the grants themselves.
      me: {
        name: user.name, email: user.email, phone: user.phone, locale: user.locale,
        roles: p.roleSlugs,
        permissions: [...new Set(p.grants.map((g) => g.permission))],
      },
      bank_accounts: banks.map((b) => ({ id: b.id.toString(), bank: b.bankName, branch: b.branchName, last4: b.accountNoLast4, holder: b.holderName, is_primary: b.isPrimary, verified: b.verifiedAt != null })),
    };
  }

  @Patch('profile')
  @RequirePermission('order.read')
  async updateProfile(@Body() dto: ProfileDto, @CurrentUser() p: Principal) {
    await this.prisma.user.update({ where: { id: BigInt(p.userId) }, data: { name: dto.name?.trim(), phone: dto.phone?.trim(), email: dto.email?.trim().toLowerCase(), locale: dto.locale } });
    if (dto.selectionStrategy && p.roleSlugs.includes(SYSTEM_ROLES.SELLER_OWNER)) {
      await this.prisma.seller.update({ where: { id: this.sid(p) }, data: { selectionStrategy: dto.selectionStrategy as never } });
    }
    return { saved: true };
  }

  @Post('password')
  @RequirePermission('order.read')
  async changePassword(@Body() dto: PasswordDto, @CurrentUser() p: Principal) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: BigInt(p.userId) } });
    if (!user.passwordHash || !(await verifyPassword(dto.current, user.passwordHash))) throw new BadRequestException({ code: 'WRONG_PASSWORD', message: 'Your current password is not correct' });
    const policy = checkPolicy(dto.next);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(dto.next) } });
    // Every other session ends; this one keeps its access token until expiry.
    const revoked = await this.prisma.session.updateMany({ where: { userId: user.id, revokedAt: null, familyId: { not: p.sessionFamily ?? '' } }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_CHANGED' } });
    return { changed: true, other_sessions_ended: revoked.count };
  }

  @Post('bank-accounts')
  @RequirePermission('wallet.manage')
  async addBank(@Body() dto: BankDto, @CurrentUser() p: Principal) {
    const digits = dto.accountNumber.replace(/\D/g, '');
    if (digits.length < 6) throw new BadRequestException({ code: 'INVALID_ACCOUNT', message: 'Enter the full account number' });
    const sellerId = this.sid(p);
    const count = await this.prisma.sellerBankAccount.count({ where: { sellerId } });
    const b = await this.prisma.sellerBankAccount.create({ data: { sellerId, bankName: dto.bankName.trim(), branchName: dto.branchName?.trim() ?? null, accountNoEnc: encryptSecret(digits), accountNoLast4: digits.slice(-4), holderName: dto.holderName.trim(), isPrimary: count === 0 } });
    // Verification is a staff step: money must not go to an account nobody has checked.
    return { id: b.id.toString(), last4: b.accountNoLast4, is_primary: b.isPrimary, verified: false, note: 'We verify new accounts before the first payout.' };
  }

  // ═══ Support, notifications ═════════════════════════════════════════════

  @Get('tickets')
  @RequirePermission('order.read')
  async tickets(@CurrentUser() p: Principal) {
    const rows = await this.prisma.supportTicket.findMany({ where: { sellerId: this.sid(p) }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((t) => ({ id: t.id.toString(), reference: t.reference, subject: t.subject, category: t.category, priority: t.priority, status: t.status, created_at: t.createdAt, resolved_at: t.resolvedAt }));
  }

  @Get('tickets/:id')
  @RequirePermission('order.read')
  async ticket(@Param('id') id: string, @CurrentUser() p: Principal) {
    const t = await this.prisma.supportTicket.findFirst({ where: { id: bigIntId(id), sellerId: this.sid(p) }, include: { messages: { where: { isInternal: false }, orderBy: { createdAt: 'asc' } } } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ticket not found' });
    return { id: t.id.toString(), reference: t.reference, subject: t.subject, body: t.body, category: t.category, status: t.status, created_at: t.createdAt, messages: t.messages.map((m) => ({ id: m.id.toString(), author: m.authorName, body: m.body, created_at: m.createdAt, mine: m.authorUserId?.toString() === String(p.userId) })) };
  }

  @Post('tickets')
  @RequirePermission('order.read')
  async createTicket(@Body() dto: TicketDto, @CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId } });
    let shipmentId: bigint | null = null;
    if (dto.trackingNumber) {
      const t = await this.prisma.trackingNumber.findUnique({ where: { normalised: normaliseTrackingNumber(dto.trackingNumber) } });
      const owned = t?.shipmentId ? await this.prisma.shipment.findFirst({ where: { id: t.shipmentId, order: { sellerId } }, select: { id: true } }) : null;
      shipmentId = owned?.id ?? null;
    }
    // The reference is derived from the row id after insert — a count-based
    // number collides under concurrency and after any deletion.
    const tk0 = await this.prisma.supportTicket.create({ data: { companyId: 1, reference: `TKT-tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, category: dto.category as never, subject: dto.subject.trim(), body: dto.body.trim(), sellerId, raisedByUserId: BigInt(p.userId), contactName: seller.ownerName, contactPhone: seller.phone, contactEmail: seller.email, shipmentId } });
    const tk = await this.prisma.supportTicket.update({ where: { id: tk0.id }, data: { reference: `TKT-${new Date().getUTCFullYear()}-${String(tk0.id).padStart(5, '0')}` } });
    return { id: tk.id.toString(), reference: tk.reference };
  }

  @Post('tickets/:id/reply')
  @RequirePermission('order.read')
  async reply(@Param('id') id: string, @Body() body: ReplyDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.supportTicket.findFirst({ where: { id: bigIntId(id), sellerId: this.sid(p) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ticket not found' });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: BigInt(p.userId) }, select: { name: true } });
    const m = await this.prisma.ticketMessage.create({ data: { ticketId: t.id, authorUserId: BigInt(p.userId), authorName: user.name, isInternal: false, body: body.body.trim() } });
    await this.prisma.supportTicket.update({ where: { id: t.id }, data: { status: t.status === 'WAITING_ON_USER' ? 'IN_PROGRESS' : t.status } });
    return { id: m.id.toString() };
  }

  @Get('notifications')
  @RequirePermission('order.read')
  async notifications(@CurrentUser() p: Principal) {
    const rows = await this.prisma.notification.findMany({ where: { userId: BigInt(p.userId), channel: 'IN_APP' }, orderBy: { createdAt: 'desc' }, take: 50 });
    const linkOf = (n: typeof rows[number]) => {
      const payload = (n.payload ?? {}) as { link?: string; tracking_number?: string; sellerId?: number };
      if (payload.link) return payload.link;
      if (payload.tracking_number) return `/seller/shipments/${payload.tracking_number}`;
      if (n.event.startsWith('seller.')) return '/seller/onboarding';
      return null;
    };
    return {
      unread: rows.filter((n) => !n.readAt).length,
      data: rows.map((n) => ({ id: n.id.toString(), event: n.event, subject: n.subject, body: n.body, read: n.readAt != null, created_at: n.createdAt, link: linkOf(n), tracking_number: ((n.payload ?? {}) as { tracking_number?: string }).tracking_number ?? null, image: ((n.payload ?? {}) as { image?: string }).image ?? null })),
    };
  }

  @Post('notifications/read')
  @RequirePermission('order.read')
  async markRead(@CurrentUser() p: Principal) {
    const r = await this.prisma.notification.updateMany({ where: { userId: BigInt(p.userId), channel: 'IN_APP', readAt: null }, data: { readAt: new Date() } });
    return { marked: r.count };
  }

  @Get('couriers')
  @RequirePermission('order.read')
  async couriers() {
    const rows = await this.prisma.courier.findMany({ where: { isActive: true, archivedAt: null }, select: { id: true, name: true }, orderBy: { priority: 'asc' } });
    return rows;
  }
}
