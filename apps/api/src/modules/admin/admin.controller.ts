import { BadRequestException, Body, Controller, Get, HttpException, NotFoundException, Param, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Allow, ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { Audit, CurrentUser, RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, PageQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { REAL_SHIPMENT } from '../../common/test-sellers.js';
import { searchTerm } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { MAX_DOCUMENT_BYTES, type UploadLike } from '../../common/file-store.js';
import { bustMaintenanceCache } from '../../common/maintenance.js';
import { holdsPermission, type Principal } from '../identity/authorization.js';
import { AdminService } from './admin.service.js';

class SellerStatusDto {
  @IsIn(['APPROVED', 'REJECTED', 'SUSPENDED', 'DISABLED']) status!: 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED';
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  /** Plan to attach on approval. Without it the seller keeps their current plan, or gets the default. */
  @IsOptional() @IsInt() planId?: number;
}

class StatusUpdateDto {
  @IsString() @MinLength(3) status!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(160) location?: string;
  @IsOptional() @IsBoolean() force?: boolean;
}

class StatusCorrectDto {
  @IsString() @MinLength(3) status!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(160) location?: string;
}

/** The most parcels one bulk update may touch. A run bigger than this is an import, not a correction. */
const BULK_STATUS_MAX = 200;

class BulkStatusDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(BULK_STATUS_MAX) @IsString({ each: true }) trackingNumbers!: string[];
  @IsString() @MinLength(3) status!: string;
  /** Where the parcels are. The reason this screen exists: a hub scan is one place and many parcels. */
  @IsOptional() @IsString() @MaxLength(160) location?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsBoolean() force?: boolean;
}

class AwbDto {
  @IsString() @MinLength(3) @MaxLength(64) awb!: string;
}

class SettingDto {
  /** Any JSON value — the setting's declared type decides how it is read. Without a decorator the strict whitelist rejects the field. */
  @Allow() value!: unknown;
}

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminController {
  constructor(private readonly admin: AdminService, private readonly prisma: PrismaService) {}

  @Get('dashboard')
  @RequirePermission('report.view')
  dashboard(@CurrentUser() p: Principal) {
    return this.admin.dashboard({ money: holdsPermission(p, 'finance.view').allowed });
  }

  // ── Sellers ─────────────────────────────────────────────────────────────

  @Get('sellers')
  @RequirePermission('seller.read')
  async sellers(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    // Removed shops (deleted at the owner's/client's request) never appear in
    // the sellers list, the merchant pickers or the ranked search.
    const where: Record<string, unknown> = { deletedAt: null };
    if (query.status) where.status = query.status;
    const term = searchTerm(query.q);
    const { rows, total } = term
      ? await this.admin.searchSellers(term, where, skip, take)
      : await this.admin.listSellers(where, skip, take);
    return paged(rows, total, page, perPage);
  }

  @Post('sellers/:id/status')
  @RequirePermission('seller.approve')
  @Audit('Seller', 'status_change')
  setSellerStatus(
    @Param('id') id: string,
    @Body() dto: SellerStatusDto,
    @CurrentUser() principal: Principal,
  ) {
    return this.admin.setSellerStatus(Number(id), dto.status, dto.reason ?? null, principal, dto.planId ?? null);
  }

  // ── Shipments ───────────────────────────────────────────────────────────

  @Get('shipments')
  @RequirePermission('shipment.read')
  async shipments(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.courier_id) where.courierId = Number(query.courier_id);
    // Reached from a branch pin on the live map: "the parcels waiting at this shop".
    if (query.seller_id && Number.isInteger(Number(query.seller_id))) where.order = { sellerId: Number(query.seller_id) };
    if (realOnly(query)) where.AND = [REAL_SHIPMENT];
    const days = dayRange(query); // booking date
    if (days) where.createdAt = days;
    const term = searchTerm(query.q);
    if (term) {
      // One search box across our number, the carrier AWB, and the recipient.
      where.OR = [
        { trackingNumber: { normalised: { contains: term.toUpperCase().replace(/[^A-Z0-9]/g, '') } } },
        { externalRefs: { some: { awb: { contains: term, mode: 'insensitive' } } } },
        { order: { recipient: { phone: { contains: term } } } },
        { order: { recipient: { name: { contains: term, mode: 'insensitive' } } } },
        { order: { customer: { phone: { contains: term } } } },
        { order: { customer: { name: { contains: term, mode: 'insensitive' } } } },
        { order: { sellerReference: { contains: term, mode: 'insensitive' } } },
      ];
    }
    const { rows, total } = await this.admin.listShipments(where, skip, take);
    return paged(rows, total, page, perPage);
  }

  @Get('shipments/:trackingNumber')
  @RequirePermission('shipment.read')
  shipment(@Param('trackingNumber') trackingNumber: string) {
    return this.admin.shipmentDetail(trackingNumber);
  }

  @Post('shipments/:trackingNumber/status')
  @RequirePermission('shipment.status.update')
  updateStatus(
    @Param('trackingNumber') trackingNumber: string,
    @Body() dto: StatusUpdateDto,
    @CurrentUser() principal: Principal,
  ) {
    return this.admin.updateStatus(
      trackingNumber, dto.status, dto.note ?? null, dto.location ?? null, dto.force ?? false, principal, true,
    );
  }

  /** Corrects a status that was entered wrongly — see `AdminService.correctStatus`. */
  @Post('shipments/:trackingNumber/events/:eventId/correct')
  @RequirePermission('shipment.status.update')
  correctStatus(
    @Param('trackingNumber') trackingNumber: string,
    @Param('eventId') eventId: string,
    @Body() dto: StatusCorrectDto,
    @CurrentUser() principal: Principal,
  ) {
    return this.admin.correctStatus(trackingNumber, eventId, dto.status, dto.note?.trim() || null, dto.location?.trim() || null, principal);
  }

  /**
   * A photo for one status already on the timeline (`event_id`).
   *
   * Separate from the status itself so a photo can be added to a status that
   * is already there — the carrier's proof usually turns up after the parcel
   * was marked delivered, not with it.
   */
  @Post('shipments/:trackingNumber/status-photos')
  @RequirePermission('shipment.status.update')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  addStatusPhoto(
    @Param('trackingNumber') trackingNumber: string,
    @Body('event_id') eventId: string,
    @CurrentUser() principal: Principal,
    @UploadedFile() file?: UploadLike,
  ) {
    return this.admin.addStatusPhoto(trackingNumber, eventId, file, principal);
  }

  /**
   * Moves many parcels to one status, with one location and one note.
   *
   * The real shape of the job: a van arrives at a hub and forty parcels are
   * now at that hub. Doing that one screen at a time is how a person gives up
   * halfway and the tracking page goes stale.
   *
   * Every parcel goes through the same state machine as a single update — no
   * shortcut, no bypass — so a bulk run cannot put a shipment somewhere the
   * pipeline does not understand. Each is reported on its own: a parcel that
   * could not move says why, and the rest still move. Nothing is rolled back
   * on a partial failure, because forty parcels that legitimately arrived
   * should not be un-arrived because the forty-first was already cancelled.
   */
  @Post('shipments/bulk-status')
  @RequirePermission('shipment.status.bulk_update')
  async bulkStatus(@Body() dto: BulkStatusDto, @CurrentUser() principal: Principal) {
    const numbers = [...new Set(dto.trackingNumbers.map((t) => t.trim()).filter(Boolean))];
    if (numbers.length === 0) {
      throw new BadRequestException({ code: 'NOTHING_SELECTED', message: 'No tracking numbers were given' });
    }

    const results: { tracking_number: string; applied: string; reason: string | null }[] = [];
    for (const number of numbers) {
      try {
        const r = await this.admin.updateStatus(number, dto.status, dto.note ?? null, dto.location ?? null, dto.force ?? false, principal);
        results.push({ tracking_number: number, applied: r.applied, reason: r.reason });
      } catch (err) {
        const message = err instanceof HttpException
          ? String((err.getResponse() as { message?: string })?.message ?? err.message)
          : ((err as Error)?.message ?? String(err));
        results.push({ tracking_number: number, applied: 'FAILED', reason: message });
      }
    }

    const applied = results.filter((r) => r.applied === 'APPLY').length;
    // One audit row for the run as a whole, on top of the per-shipment rows
    // `updateStatus` already writes — so "who moved forty parcels at 2am" is
    // one question with one answer.
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(principal.userId), actorRole: principal.roleSlugs.join(','),
        entityType: 'Shipment', entityId: 'bulk', action: 'shipment.status.bulk_updated',
        newValue: { status: dto.status, location: dto.location ?? null, note: dto.note ?? null, force: dto.force ?? false, attempted: results.length, applied },
        isSensitive: true,
      },
    });

    return { attempted: results.length, applied, results };
  }

  @Post('shipments/:trackingNumber/awb')
  @RequirePermission('shipment.assign_awb')
  assignAwb(
    @Param('trackingNumber') trackingNumber: string,
    @Body() dto: AwbDto,
    @CurrentUser() principal: Principal,
  ) {
    return this.admin.assignAwb(trackingNumber, dto.awb, principal);
  }

  @Get('manual-bookings')
  @RequirePermission('shipment.read')
  async manualBookings(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where = { status: { in: ['OPEN' as const, 'IN_PROGRESS' as const] } };
    const [rows, total] = await Promise.all([
      this.prisma.manualBookingTask.findMany({
        where, skip, take, orderBy: { slaDueAt: 'asc' },
        include: {
          courier: { select: { name: true } },
          shipment: {
            select: {
              codAmountMinor: true, weightGrams: true,
              trackingNumber: { select: { number: true } },
              // This queue exists precisely because these parcels are typed
              // into a carrier's own portal by hand, so the whole address
              // travels with the row rather than one page-load per parcel.
              destAddress: { select: { line1: true, line2: true, cityName: true, district: true, postalCode: true, contactName: true, contactPhone: true } },
              order: {
                select: {
                  notes: true, sellerReference: true,
                  seller: { select: { businessName: true } },
                  recipient: { select: { name: true, phone: true, email: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.manualBookingTask.count({ where }),
    ]);
    const assigneeIds = [...new Set(rows.map((t) => t.assignedTo).filter((x): x is bigint => x != null))];
    const assignees = new Map((await this.prisma.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true } })).map((u) => [u.id.toString(), u.name]));
    return paged(rows.map((t) => ({
      id: t.id.toString(),
      tracking_number: t.shipment.trackingNumber?.number,
      courier: t.courier.name,
      seller: t.shipment.order.seller.businessName,
      recipient: t.shipment.order.recipient.name,
      recipient_phone: t.shipment.order.recipient.phone,
      destination: t.shipment.destAddress.cityName,
      cod_minor: t.shipment.codAmountMinor.toString(),
      weight_grams: t.shipment.weightGrams,
      delivery: {
        name: t.shipment.destAddress.contactName ?? t.shipment.order.recipient.name,
        phone: t.shipment.destAddress.contactPhone ?? t.shipment.order.recipient.phone,
        email: t.shipment.order.recipient.email,
        line1: t.shipment.destAddress.line1,
        line2: t.shipment.destAddress.line2,
        city: t.shipment.destAddress.cityName,
        district: t.shipment.destAddress.district,
        postal_code: t.shipment.destAddress.postalCode,
        address_full: [t.shipment.destAddress.line1, t.shipment.destAddress.line2, t.shipment.destAddress.district, t.shipment.destAddress.cityName, t.shipment.destAddress.postalCode]
          .filter((x) => x && String(x).trim()).join(', '),
        notes: t.shipment.order.notes,
        seller_reference: t.shipment.order.sellerReference,
      },
      status: t.status,
      sla_due_at: t.slaDueAt,
      overdue: t.slaDueAt ? t.slaDueAt < new Date() : false,
      assigned_to: t.assignedTo?.toString() ?? null,
      assignee: t.assignedTo ? (assignees.get(t.assignedTo.toString()) ?? null) : null,
    })), total, page, perPage);
  }

  // ── Network & configuration ─────────────────────────────────────────────

  @Get('couriers')
  @RequirePermission('courier.read')
  async couriers() {
    const rows = await this.prisma.courier.findMany({
      where: { archivedAt: null },
      orderBy: { priority: 'asc' },
      include: { services: { where: { isActive: true } }, _count: { select: { shipments: true } } },
    });
    // Credential columns are never selected here. The vault service is the only
    // component that reads them, and only Super Admin can reach it.
    return rows.map((c) => ({
      id: c.id, name: c.name, slug: c.slug,
      integration_type: c.integrationType,
      is_active: c.isActive, is_default: c.isDefault,
      priority: c.priority, breaker_state: c.breakerState,
      disclose_to_customer: c.discloseToCustomer,
      environment: c.environment,
      shipments: c._count.shipments,
      services: c.services.map((s) => ({
        id: s.id, code: s.code, name: s.name,
        transit_hours: [s.transitMinHours, s.transitMaxHours],
        supports_cod: s.supportsCod,
      })),
    }));
  }

  @Get('pricing/plans')
  @RequirePermission('pricing.view')
  async plans() {
    const rows = await this.prisma.pricingPlan.findMany({
      where: { companyId: 1 },
      include: {
        _count: { select: { sellerPricing: true } },
        marginRules: { where: { isActive: true } },
        feeRules: { where: { isActive: true } },
      },
    });
    return rows.map((p) => ({
      id: p.id, code: p.code, name: p.name,
      is_default: p.isDefault, is_active: p.isActive,
      settlement_cycle: p.settlementCycle,
      max_seller_margin_minor: p.maxSellerMarginMinor?.toString() ?? null,
      spread_seller_share_bp: p.spreadSellerShareBp,
      sellers: p._count.sellerPricing,
      margins: p.marginRules.map((m) => ({
        party: m.party, mode: m.mode,
        flat_minor: m.flatMinor.toString(), percent_bp: m.percentBp,
      })),
      fees: p.feeRules.map((f) => ({
        fee_type: f.feeType, mode: f.mode,
        flat_minor: f.flatMinor.toString(), percent_bp: f.percentBp,
      })),
    }));
  }

  @Get('settings')
  @RequirePermission('report.view')
  async settings() {
    const rows = await this.prisma.systemSetting.findMany({
      where: { companyId: 1 }, orderBy: { key: 'asc' },
    });
    return rows.map((s) => ({
      key: s.key,
      // A secret setting's value never leaves the process, even for Super Admin.
      value: s.isSecret ? null : s.value,
      is_secret: s.isSecret,
      type: s.valueType,
      description: s.description,
      updated_at: s.updatedAt,
    }));
  }

  @Patch('settings/:key')
  @RequirePermission('system_setting.manage')
  async updateSetting(
    @Param('key') key: string,
    @Body() dto: SettingDto,
    @CurrentUser() principal: Principal,
  ) {
    const existing = await this.prisma.systemSetting.findUnique({
      where: { companyId_key: { companyId: 1, key } },
    });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such setting' });
    // The declared type is enforced on write: a "true" string stored into a
    // boolean switch silently disables it, and a non-numeric *Minor value
    // would 500 every quote that reads it.
    const v = dto.value;
    const typeOk = existing.valueType === 'boolean' ? typeof v === 'boolean'
      : existing.valueType === 'number' ? (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+$/.test(v))
      : existing.valueType === 'string' ? typeof v === 'string'
      : true;
    if (!typeOk) throw new BadRequestException({ code: 'WRONG_TYPE', message: `This setting is a ${existing.valueType}` });
    if (key === 'maintenance.page' && v !== 'maintenance' && v !== 'down') {
      throw new BadRequestException({ code: 'WRONG_TYPE', message: 'The page is either "maintenance" or "down"' });
    }
    if (/minor$/i.test(key) && !(typeof v === 'number' ? Number.isInteger(v) && v >= 0 : typeof v === 'string' && /^\d{1,15}$/.test(v))) {
      throw new BadRequestException({ code: 'WRONG_TYPE', message: 'Money settings take a whole number of minor units (cents)' });
    }
    const updated = await this.prisma.systemSetting.update({
      where: { companyId_key: { companyId: 1, key } },
      data: { value: dto.value as never, updatedBy: BigInt(principal.userId) },
    });
    if (key.startsWith('maintenance.')) bustMaintenanceCache();
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(principal.userId),
        entityType: 'SystemSetting', entityId: key, action: 'setting.updated',
        oldValue: existing?.isSecret ? { redacted: true } : ({ value: existing?.value } as never),
        newValue: existing?.isSecret ? { redacted: true } : ({ value: dto.value } as never),
        isSensitive: true,
      },
    });
    return { key, value: updated.isSecret ? null : updated.value };
  }

  @Get('audit-logs')
  @RequirePermission('audit_log.read')
  async auditLogs(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = { companyId: 1 };
    if (query.sensitive === 'true') where.isSensitive = true;
    if (query.entity) where.entityType = query.entity;
    const term = searchTerm(query.q);
    if (term) where.action = { contains: term, mode: 'insensitive' };

    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where, skip, take, orderBy: { at: 'desc' },
        include: { actor: { select: { name: true, email: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paged(rows.map((a) => ({
      id: a.id.toString(),
      actor: a.actor?.name ?? a.actorType,
      actor_email: a.actor?.email ?? null,
      entity_type: a.entityType, entity_id: a.entityId,
      action: a.action, is_sensitive: a.isSensitive,
      old_value: a.oldValue, new_value: a.newValue,
      ip: a.ip, at: a.at,
    })), total, page, perPage);
  }

  // GET geo/cities lives in admin-config.controller.ts (paged, with country,
  // postcode, status and carrier zones). A second, shorter copy here was
  // registered first and answered instead, so the Cities page showed every
  // city as "inactive" with country "undefined" (2026-11-21). One route only.
}
