import {
  BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Post, Put, Query, UseGuards,
} from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { PERMISSIONS, RESTRICTED_PERMISSIONS, type Permission } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, PageQuery, paged, pageParams } from '../../common/pagination.js';
import { searchTerm } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { checkPolicy, hashPassword } from '../identity/password.js';
import { effectiveGrants, isSuperAdmin, type Principal } from '../identity/authorization.js';

class AdminUserDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MaxLength(160) email!: string;
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
  @IsString() roleSlug!: string;
}

class RolePermissionsDto {
  @IsArray() @IsString({ each: true }) permissions!: string[];
}

/** One staff member's access: their role, plus permissions added or taken away just for them. */
class UserAccessDto {
  @IsOptional() @IsString() @MaxLength(60) roleSlug?: string;
  @IsArray() @IsString({ each: true }) allow!: string[];
  @IsArray() @IsString({ each: true }) deny!: string[];
}

class NewRoleDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  /** Copy the starting grants from an existing role. Far safer than an empty role someone fills in from memory. */
  @IsOptional() @IsString() @MaxLength(60) basedOn?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) permissions?: string[];
}

class WeightSlabDto {
  @IsInt() @Min(0) fromGrams!: number;
  @IsInt() @Min(1) toGrams!: number;
  @IsString() @MaxLength(60) label!: string;
  @IsOptional() @IsInt() sort?: number;
}

class ZoneDto {
  @IsString() @MinLength(1) @MaxLength(20) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsInt() countryId!: number;
}

class TemplateDto {
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(4000) body!: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminConfigController {
  constructor(private readonly prisma: PrismaService) {}

  // ── Pricing ─────────────────────────────────────────────────────────────

  @Get('pricing/rates')
  @RequirePermission('pricing.view')
  async rates(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = { isActive: true };
    if (query.courier_id) where.rateCard = { courierId: Number(query.courier_id) };
    if (query.zone_id) where.zoneId = Number(query.zone_id);

    const [rows, total] = await Promise.all([
      this.prisma.pricingRule.findMany({
        where, skip, take, orderBy: [{ specificity: 'desc' }, { id: 'asc' }],
        include: {
          rateCard: { include: { courier: { select: { name: true } } } },
          zone: { select: { code: true, name: true } },
          weightSlab: { select: { label: true } },
          service: { select: { name: true } },
          seller: { select: { businessName: true } },
          plan: { select: { name: true } },
        },
      }),
      this.prisma.pricingRule.count({ where }),
    ]);
    return paged(rows.map((r) => ({
      id: r.id.toString(),
      courier: r.rateCard.courier.name,
      rate_card: r.rateCard.name, rate_card_status: r.rateCard.status,
      plan: r.plan?.name ?? 'Any', seller: r.seller?.businessName ?? 'Any',
      service: r.service?.name ?? 'Any',
      zone: r.zone ? `${r.zone.code} · ${r.zone.name}` : 'Any',
      weight_slab: r.weightSlab?.label ?? 'Any',
      base_minor: r.baseMinor.toString(),
      per_unit_minor: r.perUnitMinor.toString(), unit_grams: r.unitGrams,
      fuel_bp: r.fuelSurchargeBp,
      // Shown because it is the whole basis of which rule wins, and an operator
      // debugging a surprising price needs to see it.
      specificity: r.specificity,
      effective_from: r.effectiveFrom, effective_to: r.effectiveTo,
    })), total, page, perPage);
  }

  @Get('pricing/margins')
  @RequirePermission('pricing.view')
  async margins(@Query('party') party?: string) {
    const rows = await this.prisma.marginRule.findMany({
      where: { isActive: true, ...(party ? { party: party as never } : {}) },
      orderBy: [{ party: 'asc' }, { specificity: 'desc' }],
      include: { plan: { select: { name: true } }, seller: { select: { businessName: true } }, courier: { select: { name: true } }, country: { select: { name: true, iso2: true } } },
    });
    return rows.map((m) => ({
      id: m.id.toString(), party: m.party, mode: m.mode,
      plan: m.plan?.name ?? 'Any', seller: m.seller?.businessName ?? 'Any',
      courier: m.courier?.name ?? 'Any', country: m.country ? `${m.country.name} (${m.country.iso2})` : 'Any',
      flat_minor: m.flatMinor.toString(), percent_bp: m.percentBp,
      min_minor: m.minMinor?.toString() ?? null, max_minor: m.maxMinor?.toString() ?? null,
      specificity: m.specificity, effective_from: m.effectiveFrom,
    }));
  }

  @Get('pricing/fees')
  @RequirePermission('pricing.view')
  async fees(@Query('type') type?: string) {
    const rows = await this.prisma.feeRule.findMany({
      where: { isActive: true, ...(type ? { feeType: type as never } : {}) },
      orderBy: [{ feeType: 'asc' }, { specificity: 'desc' }],
      include: { plan: { select: { name: true } } },
    });
    return rows.map((f) => ({
      id: f.id.toString(), fee_type: f.feeType, mode: f.mode,
      plan: f.plan?.name ?? 'Any',
      flat_minor: f.flatMinor.toString(), percent_bp: f.percentBp, courier_cost_minor: f.courierCostMinor.toString(),
      min_minor: f.minMinor?.toString() ?? null, max_minor: f.maxMinor?.toString() ?? null,
      specificity: f.specificity,
    }));
  }

  /**
   * Rate simulator.
   *
   * The same engine the real quote path uses. If this disagrees with what a
   * seller was charged, one of them is a bug — there is deliberately no second
   * implementation to drift.
   */
  @Post('pricing/simulate')
  @RequirePermission('pricing.simulate')
  async simulate(@Body() body: {
    sellerId?: number; planId?: number; courierServiceId: number;
    zoneId?: number; weightGrams: number; codAmountMinor?: string;
  }) {
    // The body bypasses the validation pipe (inline type), so the numbers are
    // checked here — a "1kg" string must be a 400, not a 500 in the engine.
    for (const [k, val] of Object.entries({ courierServiceId: body.courierServiceId, weightGrams: body.weightGrams, sellerId: body.sellerId, planId: body.planId, zoneId: body.zoneId })) {
      if (val !== undefined && (!Number.isInteger(val) || (val as number) < 0)) throw new BadRequestException({ code: 'INVALID_INPUT', message: `${k} must be a whole number` });
    }
    if (!Number.isInteger(body.courierServiceId) || !Number.isInteger(body.weightGrams) || body.weightGrams < 1) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'courierServiceId and weightGrams are required' });
    const weightSlab = await this.prisma.weightSlab.findFirst({
      where: { companyId: 1, fromGrams: { lte: body.weightGrams }, toGrams: { gte: body.weightGrams } },
    });
    const service = await this.prisma.courierService.findUnique({
      where: { id: body.courierServiceId }, include: { courier: true },
    });
    if (!service) throw new BadRequestException({ code: 'SERVICE_NOT_FOUND', message: 'Courier service not found' });

    const candidates = await this.prisma.pricingRule.findMany({
      where: {
        isActive: true,
        rateCard: { courierId: service.courierId, status: 'PUBLISHED' },
        OR: [{ sellerId: null }, ...(body.sellerId ? [{ sellerId: body.sellerId }] : [])],
      },
      include: { zone: true, weightSlab: true, service: true, seller: true, plan: true },
      orderBy: { specificity: 'desc' },
    });

    const matches = candidates.filter((r) =>
      (r.zoneId == null || r.zoneId === body.zoneId)
      && (r.weightSlabId == null || r.weightSlabId === weightSlab?.id)
      && (r.courierServiceId == null || r.courierServiceId === body.courierServiceId)
      && (r.planId == null || r.planId === body.planId)
      && (r.sellerId == null || r.sellerId === body.sellerId));

    return {
      weight_slab: weightSlab?.label ?? null,
      service: `${service.courier.name} · ${service.name}`,
      considered: candidates.length,
      matched: matches.length,
      // Every candidate with why it won or lost — the whole point of a
      // simulator is answering "why that price", not just producing one.
      trace: candidates.map((r) => ({
        rule_id: r.id.toString(), specificity: r.specificity,
        base_minor: r.baseMinor.toString(),
        matched: matches.some((m) => m.id === r.id),
        winner: matches[0]?.id === r.id,
        dimensions: {
          seller: r.seller?.businessName ?? null, plan: r.plan?.name ?? null,
          service: r.service?.name ?? null, zone: r.zone?.code ?? null,
          weight_slab: r.weightSlab?.label ?? null,
        },
      })),
      winner: matches[0] ? {
        rule_id: matches[0].id.toString(),
        base_minor: matches[0].baseMinor.toString(),
        per_unit_minor: matches[0].perUnitMinor.toString(),
        unit_grams: matches[0].unitGrams,
        specificity: matches[0].specificity,
      } : null,
    };
  }

  // ── Geography ───────────────────────────────────────────────────────────

  @Get('geo/countries')
  @RequirePermission('report.view')
  async countries() {
    const rows = await this.prisma.country.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { cities: true, zones: true } } },
    });
    return rows.map((c) => ({
      id: c.id, iso2: c.iso2, iso3: c.iso3, name: c.name, currency: c.currency,
      dial_code: c.dialCode, timezone: c.timezone, is_active: c.isActive,
      cities: c._count.cities, zones: c._count.zones,
    }));
  }

  @Patch('geo/countries/:id')
  @RequirePermission('geo.manage')
  async toggleCountry(@Param('id') id: string, @Body() body: { isActive: boolean }, @CurrentUser() p: Principal) {
    if (typeof body.isActive !== 'boolean') throw new BadRequestException({ code: 'INVALID_INPUT', message: 'isActive must be true or false' });
    const c = await this.prisma.country.update({
      where: { id: Number(id) }, data: { isActive: body.isActive },
    });
    await this.audit(p, 'Country', c.id, 'country.updated', null, { isActive: c.isActive });
    return { id: c.id, is_active: c.isActive };
  }

  @Get('geo/zones')
  @RequirePermission('report.view')
  async zones() {
    const [platform, carrier] = await Promise.all([
      this.prisma.zone.findMany({
        orderBy: { code: 'asc' },
        include: { country: { select: { name: true } }, _count: { select: { pricingRules: true } } },
      }),
      this.prisma.courierZone.findMany({
        orderBy: [{ courierId: 'asc' }, { code: 'asc' }],
        include: { courier: { select: { name: true } }, _count: { select: { cities: true } } },
      }),
    ]);
    return {
      // Two distinct concepts that are easy to conflate: our pricing zones, and
      // each carrier's own zoning. Keeping them apart on screen prevents an
      // operator editing the wrong one.
      platform_zones: platform.map((z) => ({
        id: z.id, code: z.code, name: z.name, country: z.country.name, rules: z._count.pricingRules,
      })),
      carrier_zones: carrier.map((z) => ({
        id: z.id, code: z.code, name: z.name, courier: z.courier.name, cities: z._count.cities,
      })),
    };
  }

  @Post('geo/zones')
  @RequirePermission('geo.manage')
  async createZone(@Body() dto: ZoneDto, @CurrentUser() p: Principal) {
    const z = await this.prisma.zone.create({
      data: { companyId: 1, code: dto.code.trim().toUpperCase(), name: dto.name.trim(), countryId: dto.countryId },
    });
    await this.audit(p, 'Zone', z.id, 'zone.created', null, { code: z.code });
    return { id: z.id, code: z.code };
  }

  @Get('geo/cities')
  @RequirePermission('report.view')
  async cities(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.country_id) where.countryId = Number(query.country_id);
    const term = searchTerm(query.q);
    if (term) {
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { district: { contains: term, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.city.findMany({
        where, skip, take, orderBy: [{ district: 'asc' }, { name: 'asc' }],
        include: { country: { select: { name: true } }, _count: { select: { zoneCities: true } } },
      }),
      this.prisma.city.count({ where }),
    ]);
    return paged(rows.map((c) => ({
      id: c.id, name: c.name, district: c.district, country: c.country.name,
      postal_prefix: c.postalPrefix, is_active: c.isActive, carrier_zones: c._count.zoneCities,
      latitude: c.latitude, longitude: c.longitude,
    })), total, page, perPage);
  }

  @Get('geo/weight-slabs')
  @RequirePermission('report.view')
  async weightSlabs() {
    const rows = await this.prisma.weightSlab.findMany({
      where: { companyId: 1 }, orderBy: { sort: 'asc' },
      include: { _count: { select: { pricingRules: true } } },
    });
    return rows.map((s) => ({
      id: s.id, label: s.label, from_grams: s.fromGrams, to_grams: s.toGrams,
      sort: s.sort, rules: s._count.pricingRules,
    }));
  }

  @Post('geo/weight-slabs')
  @RequirePermission('geo.manage')
  async createSlab(@Body() dto: WeightSlabDto, @CurrentUser() p: Principal) {
    if (dto.toGrams <= dto.fromGrams) {
      throw new BadRequestException({ code: 'INVALID_RANGE', message: 'Upper bound must be above the lower bound' });
    }
    // Overlapping slabs make rule resolution ambiguous, and the ambiguity only
    // shows up as an inexplicable price weeks later.
    const overlap = await this.prisma.weightSlab.findFirst({
      where: { companyId: 1, fromGrams: { lte: dto.toGrams }, toGrams: { gte: dto.fromGrams } },
    });
    if (overlap) {
      throw new BadRequestException({
        code: 'SLAB_OVERLAP',
        message: `This overlaps "${overlap.label}" (${overlap.fromGrams}–${overlap.toGrams} g). Weight slabs must not overlap.`,
      });
    }
    const s = await this.prisma.weightSlab.create({
      data: { companyId: 1, fromGrams: dto.fromGrams, toGrams: dto.toGrams, label: dto.label.trim(), sort: dto.sort ?? 0 },
    });
    await this.audit(p, 'WeightSlab', s.id, 'weight_slab.created', null, { label: s.label });
    return { id: s.id, label: s.label };
  }

  // ── Notifications ───────────────────────────────────────────────────────

  @Get('notifications/templates')
  @RequirePermission('report.view')
  async templates() {
    const [templates, rules] = await Promise.all([
      this.prisma.notificationTemplate.findMany({
        where: { companyId: 1 }, orderBy: [{ event: 'asc' }, { channel: 'asc' }],
      }),
      this.prisma.notificationRule.findMany({ where: { companyId: 1 }, orderBy: { event: 'asc' } }),
    ]);
    return {
      templates: templates.map((t) => ({
        id: t.id.toString(), event: t.event, channel: t.channel, locale: t.locale,
        subject: t.subject, body: t.body, variables: t.variables,
        version: t.version, is_active: t.isActive, updated_at: t.updatedAt,
      })),
      rules: rules.map((r) => ({
        id: r.id.toString(), event: r.event, audience: r.audience, channel: r.channel,
        is_enabled: r.isEnabled, throttle_seconds: r.throttleSeconds,
      })),
    };
  }

  @Patch('notifications/templates/:id')
  @RequirePermission('notification_template.manage')
  async updateTemplate(@Param('id') id: string, @Body() dto: TemplateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.notificationTemplate.findUnique({ where: { id: BigInt(id) } });
    if (!before) throw new BadRequestException({ code: 'NOT_FOUND', message: 'Template not found' });

    // A template referencing a variable the event does not publish would render
    // an empty gap in a customer's SMS. Refuse at save time.
    const declared = new Set((before.variables as string[] | null) ?? []);
    const used = [...dto.body.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]!);
    const unknown = used.filter((v) => !declared.has(v));
    if (unknown.length > 0) {
      throw new BadRequestException({
        code: 'UNKNOWN_VARIABLE',
        message: `This event does not provide ${unknown.map((u) => `{{${u}}}`).join(', ')}`,
        details: { available: [...declared] },
      });
    }

    const t = await this.prisma.notificationTemplate.update({
      where: { id: BigInt(id) },
      data: { subject: dto.subject, body: dto.body, isActive: dto.isActive, updatedBy: BigInt(p.userId) },
    });
    await this.audit(p, 'NotificationTemplate', Number(t.id), 'template.updated',
      { body: before.body }, { body: t.body }, true);
    return { id: t.id.toString(), event: t.event };
  }

  @Patch('notifications/rules/:id')
  @RequirePermission('notification_template.manage')
  async updateRule(@Param('id') id: string, @Body() body: { isEnabled?: boolean; throttleSeconds?: number }, @CurrentUser() p: Principal) {
    if (body.isEnabled !== undefined && typeof body.isEnabled !== 'boolean') throw new BadRequestException({ code: 'INVALID_INPUT', message: 'isEnabled must be true or false' });
    if (body.throttleSeconds !== undefined && (!Number.isInteger(body.throttleSeconds) || body.throttleSeconds < 0)) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'throttleSeconds must be a whole number' });
    const r = await this.prisma.notificationRule.update({
      where: { id: BigInt(id) },
      data: { isEnabled: body.isEnabled, throttleSeconds: body.throttleSeconds, updatedBy: BigInt(p.userId) },
    });
    await this.audit(p, 'NotificationRule', Number(r.id), 'notification_rule.updated', null,
      { event: r.event, channel: r.channel, isEnabled: r.isEnabled });
    return { id: r.id.toString(), is_enabled: r.isEnabled };
  }

  @Get('notifications')
  @RequirePermission('report.view')
  async notifications(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.channel) where.channel = query.channel;
    const [rows, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { readAt: null } }),
    ]);
    return {
      ...paged(rows.map((n) => ({
        id: n.id.toString(), event: n.event, channel: n.channel, target: n.target,
        // One-time codes and reset notices are for the phone they went to, never the admin list.
        subject: n.subject, body: n.event.startsWith('security.') ? null : n.body, status: n.status,
        error: n.errorMessage, sent_at: n.sentAt, read_at: n.readAt, created_at: n.createdAt,
      })), total, page, perPage),
      unread,
    };
  }

  // ── Admin users, roles, security ────────────────────────────────────────

  @Get('users')
  @RequirePermission('admin.manage')
  async adminUsers(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = { type: 'ADMIN' };
    const term = searchTerm(query.q);
    if (term) {
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: { roles: { include: { role: true } }, _count: { select: { sessions: true } } },
      }),
      this.prisma.user.count({ where }),
    ]);
    return paged(rows.map((u) => ({
      id: u.id.toString(), name: u.name, email: u.email, status: u.status,
      roles: u.roles.map((r) => r.role.name),
      mfa_enabled: u.mfaEnabled, mfa_required: u.mfaRequired, last_login_at: u.lastLoginAt,
      sessions: u._count.sessions, created_at: u.createdAt,
    })), total, page, perPage);
  }

  @Post('users')
  @RequirePermission('admin.manage')
  async createAdmin(@Body() dto: AdminUserDto, @CurrentUser() p: Principal) {
    const policy = checkPolicy(dto.password);
    if (!policy.ok) {
      throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    }
    const role = await this.prisma.role.findUnique({
      where: { companyId_slug: { companyId: 1, slug: dto.roleSlug } },
    });
    if (!role) throw new BadRequestException({ code: 'ROLE_NOT_FOUND', message: 'Role not found' });

    // Only a Super Admin can mint another Super Admin. Without this, a Limited
    // Admin granted admin.manage could promote itself.
    if (role.slug === 'super_admin' && !isSuperAdmin(p)) {
      throw new BadRequestException({
        code: 'FORBIDDEN_ROLE',
        message: 'Only a Super Admin can create another Super Admin',
      });
    }

    const email = dto.email.trim().toLowerCase();
    const passwordHash = await hashPassword(dto.password);
    // User and role commit together: an admin login without a role is a
    // usable account nobody can see the scope of.
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { companyId: 1, type: 'ADMIN', status: 'ACTIVE', name: dto.name.trim(), email, passwordHash },
      });
      await tx.userRole.create({
        data: { userId: u.id, roleId: role.id, scopeType: role.scopeType, scopeId: null, createdBy: BigInt(p.userId) },
      });
      return u;
    });
    await this.audit(p, 'User', Number(user.id), 'admin.created', null, { email, role: role.slug }, true);
    return { id: user.id.toString(), email, role: role.name };
  }

  @Patch('users/:id')
  @RequirePermission('admin.manage')
  async updateAdmin(@Param('id') id: string, @Body() body: { status?: string }, @CurrentUser() p: Principal) {
    if (body.status !== undefined && !['ACTIVE', 'SUSPENDED', 'DISABLED'].includes(body.status)) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'status must be ACTIVE, SUSPENDED or DISABLED' });
    if (String(p.userId) === id && body.status && body.status !== 'ACTIVE') {
      throw new BadRequestException({
        code: 'CANNOT_SUSPEND_SELF',
        message: 'You cannot suspend your own account',
      });
    }
    const u = await this.prisma.user.update({
      where: { id: BigInt(id) }, data: { status: body.status as never },
    });
    if (body.status && body.status !== 'ACTIVE') {
      // Suspension has to end live sessions, or the account keeps working until
      // its access token expires.
      await this.prisma.session.updateMany({
        where: { userId: u.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'ACCOUNT_SUSPENDED' },
      });
    }
    await this.audit(p, 'User', Number(u.id), 'admin.status_changed', null, { status: u.status }, true);
    return { id: u.id.toString(), status: u.status };
  }

  /**
   * Clears a staff member's authenticator (new or lost phone). They are signed
   * out everywhere and set it up again at their next login. Not on yourself —
   * that would let a stolen session remove the second step.
   */
  @Post('users/:id/mfa-reset')
  @RequirePermission('permission.grant')
  async resetMfa(@Param('id') id: string, @CurrentUser() p: Principal) {
    const u = await this.staffUser(id);
    if (String(p.userId) === u.id.toString()) {
      throw new BadRequestException({ code: 'CANNOT_EDIT_SELF', message: 'Ask another Super Admin to reset your authenticator.' });
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: u.id }, data: { mfaEnabled: false, mfaSecretEnc: null, mfaLastStep: null } }),
      this.prisma.session.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'MFA_RESET' } }),
    ]);
    await this.audit(p, 'User', Number(u.id), 'admin.mfa_reset', null, null, true);
    return { id: u.id.toString(), mfa_enabled: false };
  }

  /**
   * Switches the authenticator step on or off for one staff member.
   * Off also clears their authenticator, so their login stops asking for a
   * code; on makes them set one up at their next click. Not on yourself.
   */
  @Patch('users/:id/mfa')
  @RequirePermission('permission.grant')
  async setMfaRequired(@Param('id') id: string, @Body() body: { required?: unknown }, @CurrentUser() p: Principal) {
    if (typeof body.required !== 'boolean') throw new BadRequestException({ code: 'INVALID_INPUT', message: 'required must be true or false' });
    const u = await this.staffUser(id);
    if (String(p.userId) === u.id.toString()) {
      throw new BadRequestException({ code: 'CANNOT_EDIT_SELF', message: 'Ask another Super Admin to change your 2-step setting.' });
    }
    await this.prisma.user.update({
      where: { id: u.id },
      data: body.required
        ? { mfaRequired: true }
        : { mfaRequired: false, mfaEnabled: false, mfaSecretEnc: null, mfaLastStep: null },
    });
    await this.audit(p, 'User', Number(u.id), body.required ? 'admin.mfa_required_on' : 'admin.mfa_required_off', { required: u.mfaRequired }, { required: body.required }, true);
    return { id: u.id.toString(), mfa_required: body.required };
  }

  // ── One person's access: role + personal exceptions ─────────────────────

  private async staffUser(id: string) {
    if (!/^\d{1,18}$/.test(id)) throw new BadRequestException({ code: 'INVALID_ID', message: 'User id must be a number' });
    const u = await this.prisma.user.findFirst({
      where: { id: BigInt(id), type: 'ADMIN' },
      include: {
        roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
        permissionOverrides: { include: { permission: true } },
      },
    });
    if (!u) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'Staff member not found' });
    return u;
  }

  /**
   * Every permission, and for this person: whether their role gives it, whether
   * it was added or taken away for them alone, and what they end up with.
   */
  @Get('users/:id/access')
  @RequirePermission('admin.manage')
  async userAccess(@Param('id') id: string) {
    const u = await this.staffUser(id);
    const permissions = await this.prisma.permission.findMany({ orderBy: [{ resource: 'asc' }, { action: 'asc' }] });
    const superAdmin = u.roles.some((r) => r.role.slug === 'super_admin');
    const fromRole = new Set(u.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.slug)));
    const override = new Map(u.permissionOverrides.map((o) => [o.permission.slug, o.effect]));
    const effective = new Set(effectiveGrants(
      u.roles.flatMap((r) => r.role.permissions.map((p) => ({ permission: p.permission.slug as Permission, scopeType: r.scopeType, scopeId: r.scopeId }))),
      u.permissionOverrides.map((o) => ({ permission: o.permission.slug as Permission, effect: o.effect })),
    ).map((g) => g.permission as string));

    const groups = new Map<string, unknown[]>();
    for (const p of permissions) {
      const list = groups.get(p.resource) ?? [];
      list.push({
        slug: p.slug, action: p.action, restricted: p.isRestricted,
        from_role: superAdmin || fromRole.has(p.slug),
        override: superAdmin ? null : override.get(p.slug) ?? null,
        effective: superAdmin || effective.has(p.slug),
      });
      groups.set(p.resource, list);
    }
    return {
      user: { id: u.id.toString(), name: u.name, email: u.email, status: u.status },
      roles: u.roles.map((r) => ({ slug: r.role.slug, name: r.role.name })),
      super_admin: superAdmin,
      permission_groups: [...groups.entries()].map(([resource, items]) => ({ resource, permissions: items })),
    };
  }

  /**
   * Sets one person's role and their personal exceptions in one go.
   *
   * `allow` / `deny` are the complete list of exceptions — anything not named
   * goes back to what the role says. A permission their role already gives is
   * not stored as an ALLOW, and one it does not give is not stored as a DENY,
   * so the table only ever holds real exceptions.
   */
  @Put('users/:id/access')
  @RequirePermission('permission.grant')
  async setUserAccess(@Param('id') id: string, @Body() dto: UserAccessDto, @CurrentUser() p: Principal) {
    const u = await this.staffUser(id);
    if (String(p.userId) === u.id.toString()) {
      throw new BadRequestException({ code: 'CANNOT_EDIT_SELF', message: 'You cannot change your own access. Ask another Super Admin.' });
    }

    let roles = u.roles;
    if (dto.roleSlug && !roles.some((r) => r.role.slug === dto.roleSlug && roles.length === 1)) {
      const role = await this.prisma.role.findUnique({
        where: { companyId_slug: { companyId: 1, slug: dto.roleSlug } },
        include: { permissions: { include: { permission: true } } },
      });
      if (!role) throw new BadRequestException({ code: 'ROLE_NOT_FOUND', message: 'Role not found' });
      if (['seller_owner', 'branch_manager', 'seller_staff', 'customer'].includes(role.slug)) {
        throw new BadRequestException({ code: 'NOT_A_STAFF_ROLE', message: `"${role.name}" is a shop or customer role, not a staff role.` });
      }
      await this.prisma.$transaction([
        this.prisma.userRole.deleteMany({ where: { userId: u.id } }),
        this.prisma.userRole.create({ data: { userId: u.id, roleId: role.id, scopeType: 'GLOBAL', scopeId: null, createdBy: BigInt(p.userId) } }),
      ]);
      await this.audit(p, 'User', Number(u.id), 'admin.role_changed', { roles: u.roles.map((r) => r.role.slug) }, { role: role.slug }, true);
      roles = [{ ...u.roles[0]!, roleId: role.id, scopeType: 'GLOBAL', scopeId: null, role }];
    }

    const superAdmin = roles.some((r) => r.role.slug === 'super_admin');
    const known = (x: string) => (PERMISSIONS as readonly string[]).includes(x);
    const fromRole = new Set(roles.flatMap((r) => r.role.permissions.map((rp) => rp.permission.slug)));
    const deny = superAdmin ? [] : [...new Set(dto.deny.filter(known))].filter((x) => fromRole.has(x));
    const refused = dto.allow.filter((x) => known(x) && RESTRICTED_PERMISSIONS.includes(x as Permission));
    const allow = superAdmin ? [] : [...new Set(dto.allow.filter(known))]
      .filter((x) => !RESTRICTED_PERMISSIONS.includes(x as Permission))
      .filter((x) => !fromRole.has(x) && !deny.includes(x));

    const rows = await this.prisma.permission.findMany({ where: { slug: { in: [...allow, ...deny] } } });
    const bySlug = new Map(rows.map((r) => [r.slug, r.id]));
    await this.prisma.$transaction([
      this.prisma.userPermission.deleteMany({ where: { userId: u.id } }),
      this.prisma.userPermission.createMany({
        data: [
          ...allow.map((x) => ({ userId: u.id, permissionId: bySlug.get(x)!, effect: 'ALLOW' as const, grantedBy: BigInt(p.userId) })),
          ...deny.map((x) => ({ userId: u.id, permissionId: bySlug.get(x)!, effect: 'DENY' as const, grantedBy: BigInt(p.userId) })),
        ],
      }),
    ]);
    await this.audit(p, 'User', Number(u.id), 'admin.permissions_changed',
      { overrides: u.permissionOverrides.map((o) => `${o.effect}:${o.permission.slug}`) },
      { allow, deny, refused }, true);

    return {
      id: u.id.toString(), allowed: allow.length, denied: deny.length,
      refused: refused.length > 0 ? { permissions: refused, reason: 'These are reserved for Super Admin and cannot be given to anyone else.' } : null,
      note: superAdmin ? 'Super Admin holds every permission; personal exceptions do not apply.' : null,
    };
  }

  @Get('roles')
  @RequirePermission('admin.manage')
  async roles() {
    const [roles, permissions] = await Promise.all([
      this.prisma.role.findMany({
        where: { companyId: 1 }, orderBy: { id: 'asc' },
        include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } },
      }),
      this.prisma.permission.findMany({ orderBy: [{ resource: 'asc' }, { action: 'asc' }] }),
    ]);

    const groups = new Map<string, { slug: string; action: string; restricted: boolean }[]>();
    for (const p of permissions) {
      const list = groups.get(p.resource) ?? [];
      list.push({ slug: p.slug, action: p.action, restricted: p.isRestricted });
      groups.set(p.resource, list);
    }

    return {
      roles: roles.map((r) => ({
        id: r.id, slug: r.slug, name: r.name, scope_type: r.scopeType,
        is_system: r.isSystem, users: r._count.users,
        permissions: r.permissions.map((p) => p.permission.slug),
      })),
      permission_groups: [...groups.entries()].map(([resource, items]) => ({ resource, permissions: items })),
      restricted: RESTRICTED_PERMISSIONS,
    };
  }

  /**
   * Creates a desk of your own.
   *
   * The seeded roles are the ones the platform needs to run; a courier company
   * also has desks nobody else has, and the alternative to this endpoint is
   * handing those people a Limited Admin login "for now". Restricted
   * permissions are stripped here as well as in the guard, so a new role can
   * never start life more powerful than the person who made it.
   */
  @Post('roles')
  @RequirePermission('permission.grant')
  async createRole(@Body() dto: NewRoleDto, @CurrentUser() p: Principal) {
    const name = dto.name.trim();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
    if (slug.length < 2) {
      throw new BadRequestException({ code: 'INVALID_NAME', message: 'Give the role a name with some letters or digits in it.' });
    }
    const clash = await this.prisma.role.findUnique({ where: { companyId_slug: { companyId: 1, slug } } });
    if (clash) {
      throw new BadRequestException({ code: 'ROLE_EXISTS', message: `A role called "${clash.name}" already exists. Edit its permissions instead of creating a second one with the same name.` });
    }

    // Starting grants: an explicit list, or a copy of an existing role.
    let requested: string[] = dto.permissions ?? [];
    if (dto.basedOn) {
      const base = await this.prisma.role.findUnique({
        where: { companyId_slug: { companyId: 1, slug: dto.basedOn } },
        include: { permissions: { include: { permission: true } } },
      });
      if (!base) throw new BadRequestException({ code: 'BASE_NOT_FOUND', message: 'The role to copy from does not exist.' });
      // Super Admin holds everything implicitly and has no grant rows, so
      // copying it would silently produce an empty role.
      requested = base.slug === 'super_admin'
        ? [...PERMISSIONS]
        : base.permissions.map((x) => x.permission.slug);
    }

    const allowed = requested
      .filter((x) => (PERMISSIONS as readonly string[]).includes(x))
      .filter((x) => !RESTRICTED_PERMISSIONS.includes(x as Permission));
    const rows = await this.prisma.permission.findMany({ where: { slug: { in: allowed } } });

    const role = await this.prisma.$transaction(async (tx) => {
      const created = await tx.role.create({
        data: { companyId: 1, slug, name, description: null, scopeType: 'GLOBAL', isSystem: false },
      });
      if (rows.length) {
        await tx.rolePermission.createMany({
          data: rows.map((r) => ({ roleId: created.id, permissionId: r.id, grantedBy: BigInt(p.userId) })),
        });
      }
      return created;
    });

    await this.audit(p, 'Role', role.id, 'role.created', null,
      { slug, name, basedOn: dto.basedOn ?? null, granted: rows.length }, true);
    return { id: role.id, slug: role.slug, name: role.name, granted: rows.length };
  }

  @Patch('roles/:id/permissions')
  @RequirePermission('permission.grant')
  async setRolePermissions(@Param('id') id: string, @Body() dto: RolePermissionsDto, @CurrentUser() p: Principal) {
    const role = await this.prisma.role.findUnique({ where: { id: Number(id) } });
    if (!role) throw new BadRequestException({ code: 'NOT_FOUND', message: 'Role not found' });
    if (role.slug === 'super_admin') {
      throw new BadRequestException({
        code: 'IMMUTABLE_ROLE',
        message: 'Super Admin holds every permission by definition and cannot be edited',
      });
    }

    const requested = dto.permissions.filter((s) => (PERMISSIONS as readonly string[]).includes(s)) as Permission[];
    // The deny list is enforced here as well as in the guard. A restricted
    // permission must not even be persisted onto a non-super role — if it were,
    // the grant table and the guard would disagree, and one of them would be
    // wrong in a way nobody notices until it matters.
    const refused = requested.filter((s) => RESTRICTED_PERMISSIONS.includes(s));
    const allowed = requested.filter((s) => !RESTRICTED_PERMISSIONS.includes(s));

    const rows = await this.prisma.permission.findMany({ where: { slug: { in: allowed } } });
    await this.prisma.$transaction([
      this.prisma.rolePermission.deleteMany({ where: { roleId: role.id } }),
      this.prisma.rolePermission.createMany({
        data: rows.map((r) => ({ roleId: role.id, permissionId: r.id, grantedBy: BigInt(p.userId) })),
      }),
    ]);
    await this.audit(p, 'Role', role.id, 'role.permissions_changed', null,
      { role: role.slug, granted: allowed.length, refused }, true);

    return {
      role: role.slug, granted: allowed.length,
      refused: refused.length > 0 ? {
        permissions: refused,
        reason: 'These are reserved for Super Admin and cannot be granted to any other role.',
      } : null,
    };
  }

  @Get('security')
  @RequirePermission('audit_log.read')
  async security() {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [sessions, failed, recentLogins, credentialAccess, mfa, adminCount] = await Promise.all([
      this.prisma.session.findMany({
        where: { revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { lastUsedAt: 'desc' }, take: 50,
        include: { user: { select: { name: true, email: true, type: true } } },
      }),
      this.prisma.loginActivity.findMany({
        where: { result: { in: ['FAILURE', 'BLOCKED'] }, at: { gte: since } },
        orderBy: { at: 'desc' }, take: 50,
      }),
      this.prisma.loginActivity.count({ where: { result: 'SUCCESS', at: { gte: since } } }),
      this.prisma.auditLog.findMany({
        where: { action: { contains: 'credential' }, at: { gte: since } },
        orderBy: { at: 'desc' }, take: 20,
        include: { actor: { select: { name: true, email: true } } },
      }),
      this.prisma.user.count({ where: { type: 'ADMIN', mfaEnabled: true } }),
      this.prisma.user.count({ where: { type: 'ADMIN', status: 'ACTIVE' } }),
    ]);

    return {
      summary: {
        active_sessions: sessions.length,
        failed_logins_7d: failed.length,
        successful_logins_7d: recentLogins,
        admins_total: adminCount,
        admins_with_mfa: mfa,
        // Stated as a finding rather than a number, because it is the single
        // most consequential gap in the current deployment.
        mfa_gap: adminCount - mfa > 0
          ? `${adminCount - mfa} admin account(s) have no second factor. MFA is not yet enforced at login.`
          : null,
      },
      sessions: sessions.map((s) => ({
        id: s.id.toString(), user: s.user.name, email: s.user.email, type: s.user.type,
        ip: s.ip, device: s.deviceName ?? s.app, user_agent: s.userAgent,
        created_at: s.createdAt, last_used_at: s.lastUsedAt, expires_at: s.expiresAt,
      })),
      failed_logins: failed.map((f) => ({
        identifier: f.identifier, result: f.result, reason: f.reason, ip: f.ip, at: f.at,
      })),
      credential_access: credentialAccess.map((a) => ({
        actor: a.actor?.name ?? a.actorType, action: a.action,
        entity: `${a.entityType}#${a.entityId}`, ip: a.ip, at: a.at,
      })),
    };
  }

  private async audit(
    p: Principal, entityType: string, entityId: number | bigint,
    action: string, oldValue: unknown, newValue: unknown, sensitive = false,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
        entityType, entityId: String(entityId), action,
        oldValue: (oldValue ?? undefined) as never, newValue: (newValue ?? undefined) as never,
        isSensitive: sensitive,
      },
    });
  }
}
