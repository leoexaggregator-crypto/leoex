import {
  BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Put, Query, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsMinorAmount, minor, bigIntId, intId } from '../../common/validators.js';
import { Type } from 'class-transformer';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { assertDocumentUpload, objectStream, persistUpload, type UploadLike } from '../../common/file-store.js';
import { computeSpecificity } from '../pricing/specificity.js';
import { computeQuote, PricingError, type MarginRuleRow, type PricingRuleRow, type RateContext } from '../pricing/pricing-engine.js';
import type { Party } from '@avc/shared-types';
import type { Principal } from '../identity/authorization.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { checkPolicy, hashPassword } from '../identity/password.js';

class CityIdsDto {
  @IsArray() @ArrayMaxSize(2000) @IsInt({ each: true }) cityIds!: number[];
}
class DistrictDto {
  @IsString() @MaxLength(120) district!: string;
}
class MatrixCellDto {
  @IsInt() zoneId!: number;
  @IsInt() weightSlabId!: number;
  /** Minor units as a string; empty or omitted with `remove` clears the cell. */
  @ValidateIf((o: MatrixCellDto) => o.baseMinor != null && o.baseMinor !== '') @IsMinorAmount() baseMinor?: string;
  @ValidateIf((o: MatrixCellDto) => o.perUnitMinor != null && o.perUnitMinor !== '') @IsMinorAmount() perUnitMinor?: string;
  @IsOptional() @IsInt() @Min(1) unitGrams?: number;
  @IsOptional() @IsInt() @Min(0) fuelSurchargeBp?: number;
  /** Sell price for the cell (empty string clears it → cost + margin rules again). */
  @ValidateIf((o: MatrixCellDto) => o.sellBaseMinor != null && o.sellBaseMinor !== '') @IsMinorAmount() sellBaseMinor?: string;
  @ValidateIf((o: MatrixCellDto) => o.sellPerUnitMinor != null && o.sellPerUnitMinor !== '') @IsMinorAmount() sellPerUnitMinor?: string;
  @IsOptional() @IsBoolean() remove?: boolean;
}
class MatrixDto {
  @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => MatrixCellDto) cells!: MatrixCellDto[];
}
class TestSmsDto {
  @IsString() @MaxLength(20) phone!: string;
  @IsOptional() @IsString() @MaxLength(300) message?: string;
}
class TestPushDto {
  @IsOptional() @IsInt() userId?: number;
  @IsOptional() @IsString() @MaxLength(300) message?: string;
}
class BroadcastDto {
  @IsIn(['ALL_SELLERS', 'SELLER', 'USER', 'ADMINS']) audience!: 'ALL_SELLERS' | 'SELLER' | 'USER' | 'ADMINS';
  @IsOptional() @IsInt() sellerId?: number;
  @IsOptional() @IsString() @MaxLength(30) userId?: string;
  @IsString() @MaxLength(80) title!: string;
  @IsString() @MaxLength(400) body!: string;
  @IsOptional() @IsString() @MaxLength(300) url?: string;
  /** Public https URL — normally the one returned by POST notifications/media. */
  @IsOptional() @IsString() @MaxLength(400) imageUrl?: string;
  @IsOptional() @IsBoolean() alsoSms?: boolean;
  @IsOptional() @IsBoolean() onlyApproved?: boolean;
}
class SellerPasswordDto {
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
}
class CountryCellDto {
  @IsInt() countryId!: number;
  @IsInt() weightSlabId!: number;
  @ValidateIf((o: CountryCellDto) => o.baseMinor != null && o.baseMinor !== '') @IsMinorAmount() baseMinor?: string;
  @ValidateIf((o: CountryCellDto) => o.perUnitMinor != null && o.perUnitMinor !== '') @IsMinorAmount() perUnitMinor?: string;
  @IsOptional() @IsInt() @Min(1) unitGrams?: number;
  @IsOptional() @IsInt() @Min(0) fuelSurchargeBp?: number;
  /** Sell price for the cell (empty string clears it → cost + margin rules again). */
  @ValidateIf((o: MatrixCellDto) => o.sellBaseMinor != null && o.sellBaseMinor !== '') @IsMinorAmount() sellBaseMinor?: string;
  @ValidateIf((o: MatrixCellDto) => o.sellPerUnitMinor != null && o.sellPerUnitMinor !== '') @IsMinorAmount() sellPerUnitMinor?: string;
  @IsOptional() @IsBoolean() remove?: boolean;
}
class CountryMatrixDto {
  @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => CountryCellDto) cells!: CountryCellDto[];
}

/**
 * Curfox-style zone pricing: cities are mapped straight onto platform zones,
 * and a rate card is edited as a zone × weight grid rather than one rule at a
 * time. Both write through the same `pricing_rules` rows the engine already
 * resolves, so nothing about quoting changes — only how fast an operator can
 * set it up.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminZonePricingController {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  // ═══ SMS ════════════════════════════════════════════════════════════════

  /** Proves the gateway, sender ID and token work before a customer depends on them. */
  @Post('notifications/test-sms')
  @RequirePermission('system_setting.manage')
  async testSms(@Body() dto: TestSmsDto, @CurrentUser() p: Principal) {
    const cfg = await this.notifications.smsConfig();
    const result = await this.notifications.sms(dto.phone, dto.message?.trim() || `LEOEX test message — SMS gateway is working (${new Date().toISOString().slice(0, 16)}Z)`, { event: 'admin.test_sms', userId: BigInt(p.userId), force: true });
    await this.audit(p, 'SystemSetting', 'sms', 'sms.test_sent', null, { phone: dto.phone, ok: result.ok, error: result.error });
    return { ...result, sender_id: cfg.senderId, endpoint: cfg.endpoint, enabled: cfg.enabled, token_configured: Boolean(cfg.apiToken) };
  }

  /** Sends a push to your own account (or a chosen user) to prove the OneSignal keys and the app are linked. */
  @Post('notifications/test-push')
  @RequirePermission('system_setting.manage')
  async testPush(@Body() dto: TestPushDto, @CurrentUser() p: Principal) {
    const cfg = await this.notifications.pushConfig();
    const target = dto.userId != null ? BigInt(dto.userId) : BigInt(p.userId);
    const result = await this.notifications.push([target], { title: 'LEOEX test', body: dto.message?.trim() || 'Push notifications are working.', data: { event: 'admin.test_push' } }, { event: 'admin.test_push', force: true });
    await this.audit(p, 'SystemSetting', 'push', 'push.test_sent', null, { userId: target.toString(), ok: result.ok, error: result.error });
    return { ...result, provider: cfg.provider, app_id: cfg.appId, enabled: cfg.enabled, key_configured: Boolean(cfg.apiKey), user_id: target.toString() };
  }

  /**
   * Manual push (and optionally SMS) from Super Admin to sellers or staff —
   * a rate change, a holiday pickup schedule, a service notice. Recipients
   * are resolved server-side from the audience, never from a pasted list.
   */
  @Post('notifications/broadcast')
  @RequirePermission('admin.manage')
  async broadcast(@Body() dto: BroadcastDto, @CurrentUser() p: Principal) {
    let userIds: bigint[] = [];
    let phones: string[] = [];
    let label = '';
    if (dto.audience === 'ALL_SELLERS' || dto.audience === 'SELLER') {
      const where = dto.audience === 'SELLER' ? { id: dto.sellerId ?? -1 } : (dto.onlyApproved === false ? { deletedAt: null } : { status: 'APPROVED' as const, deletedAt: null });
      const sellers = await this.prisma.seller.findMany({ where, select: { id: true, phone: true, businessName: true } });
      if (dto.audience === 'SELLER' && sellers.length === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });
      const roles = await this.prisma.userRole.findMany({ where: { scopeType: 'SELLER', scopeId: { in: sellers.map((s) => BigInt(s.id)) } }, select: { userId: true } });
      const staff = await this.prisma.branchStaff.findMany({ where: { isActive: true, branch: { sellerId: { in: sellers.map((s) => s.id) } } }, select: { userId: true } });
      userIds = [...new Set([...roles, ...staff].map((r) => r.userId.toString()))].map((s) => BigInt(s));
      phones = sellers.map((s) => s.phone).filter(Boolean);
      label = dto.audience === 'SELLER' ? sellers[0]!.businessName : `${sellers.length} seller(s)`;
    } else if (dto.audience === 'USER') {
      const u = await this.prisma.user.findUnique({ where: { id: BigInt(dto.userId ?? '0') }, select: { id: true, name: true, phone: true } });
      if (!u) throw new NotFoundException({ code: 'NOT_FOUND', message: 'User not found' });
      userIds = [u.id]; phones = u.phone ? [u.phone] : []; label = u.name;
    } else {
      const admins = await this.prisma.user.findMany({ where: { companyId: 1, type: 'ADMIN', status: 'ACTIVE' }, select: { id: true, phone: true } });
      userIds = admins.map((a) => a.id); phones = admins.map((a) => a.phone).filter((x): x is string => Boolean(x)); label = `${admins.length} admin(s)`;
    }
    if (userIds.length === 0) throw new BadRequestException({ code: 'NO_RECIPIENTS', message: 'Nobody matches that audience' });

    const imageUrl = dto.imageUrl?.trim() || null;
    if (imageUrl && !/^https:\/\//.test(imageUrl)) throw new BadRequestException({ code: 'IMAGE_URL', message: 'The image must be an https:// URL' });
    const link = dto.url?.trim() || null;
    // The in-app copy is what the portal bell and the app popup show — with the picture.
    await this.notifications.inApp(userIds, 'admin.broadcast', dto.title.trim(), dto.body.trim(), { link: link && link.startsWith('https://leoex.lk') ? link.replace('https://leoex.lk', '') : link, image: imageUrl, audience: dto.audience });
    const push = await this.notifications.push(userIds, { title: dto.title.trim(), body: dto.body.trim(), url: link, imageUrl, data: { event: 'admin.broadcast' } }, { event: 'admin.broadcast', payload: { audience: dto.audience, label, by: p.userId.toString(), image: imageUrl } });
    let sms: { attempted: number; sent: number } | null = null;
    if (dto.alsoSms) {
      sms = { attempted: 0, sent: 0 };
      for (const phone of [...new Set(phones)]) {
        sms.attempted++;
        const r = await this.notifications.sms(phone, `${dto.title.trim()}: ${dto.body.trim()}`, { event: 'admin.broadcast' });
        if (r.ok) sms.sent++;
      }
    }
    await this.audit(p, 'Notification', 'broadcast', 'notification.broadcast', null, { audience: dto.audience, label, users: userIds.length, push_ok: push.ok, push_recipients: push.recipients, sms });
    return { audience: dto.audience, label, users: userIds.length, push, sms };
  }

  /** Picture for a rich push. Stored under the public media bucket and served from /v1/public/media/:id. */
  @Post('notifications/media')
  @RequirePermission('admin.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 3 * 1024 * 1024, files: 1 } }))
  async uploadMedia(@CurrentUser() p: Principal, @UploadedFile() file?: UploadLike) {
    assertDocumentUpload(file);
    if (!file.mimetype.startsWith('image/')) throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'Upload a JPG, PNG or WEBP image' });
    const stored = await persistUpload('push', file);
    const f = await this.prisma.fileObject.create({
      data: { companyId: 1, bucket: 'push', objectKey: stored.objectKey, filename: stored.filename, mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum, ownerType: 'Broadcast', isPublic: true, uploadedBy: BigInt(p.userId) },
    });
    return { id: f.id.toString(), url: `https://leoex.lk/v1/public/media/${f.id.toString()}`, bytes: f.sizeBytes, mime: f.mime };
  }

  @Get('notifications/broadcasts')
  @RequirePermission('admin.manage')
  async broadcasts() {
    const rows = await this.prisma.notification.findMany({ where: { event: 'admin.broadcast', channel: 'PUSH' }, orderBy: { createdAt: 'desc' }, take: 400 });
    // One row per send: rows created together share the provider id (or the same minute when it failed).
    const groups = new Map<string, { key: string; subject: string | null; body: string | null; status: string; users: number; error: string | null; at: Date; payload: unknown }>();
    for (const n of rows) {
      const key = n.providerRef ?? `${n.subject}|${n.createdAt.toISOString().slice(0, 16)}`;
      const g = groups.get(key);
      if (g) { g.users++; continue; }
      groups.set(key, { key, subject: n.subject, body: n.body, status: n.status, users: 1, error: n.errorMessage, at: n.createdAt, payload: n.payload });
    }
    return [...groups.values()].slice(0, 50).map((g) => ({ ...g, audience: (g.payload as { audience?: string; label?: string } | null)?.audience ?? null, label: (g.payload as { label?: string } | null)?.label ?? null, image: (g.payload as { image?: string } | null)?.image ?? null, payload: undefined }));
  }

  // ═══ Seller logins ══════════════════════════════════════════════════════

  @Get('sellers/:id/users')
  @RequirePermission('seller.read')
  async sellerUsers(@Param('id') id: string) {
    return this.usersOfSeller(Number(id));
  }

  private async usersOfSeller(sellerId: number) {
    const branchIds = (await this.prisma.branch.findMany({ where: { sellerId }, select: { id: true } })).map((b) => b.id);
    const [owners, staff] = await Promise.all([
      this.prisma.userRole.findMany({ where: { scopeType: 'SELLER', scopeId: BigInt(sellerId) }, include: { user: true, role: true } }),
      this.prisma.branchStaff.findMany({ where: { branchId: { in: branchIds } }, include: { user: true, branch: { select: { name: true } } } }),
    ]);
    const roleIds = [...new Set(staff.map((s) => s.roleId))];
    const roles = roleIds.length ? await this.prisma.role.findMany({ where: { id: { in: roleIds } }, select: { id: true, slug: true } }) : [];
    const roleSlug = (id: number) => roles.find((r) => r.id === id)?.slug ?? 'seller_staff';
    const seen = new Map<string, { id: string; name: string; email: string | null; phone: string | null; status: string; role: string; branch: string | null; last_login_at: Date | null }>();
    for (const o of owners) seen.set(o.user.id.toString(), { id: o.user.id.toString(), name: o.user.name, email: o.user.email, phone: o.user.phone, status: o.user.status, role: o.role.slug, branch: null, last_login_at: o.user.lastLoginAt ?? null });
    for (const s of staff) if (!seen.has(s.user.id.toString())) seen.set(s.user.id.toString(), { id: s.user.id.toString(), name: s.user.name, email: s.user.email, phone: s.user.phone, status: s.user.status, role: roleSlug(s.roleId), branch: s.branch.name, last_login_at: s.user.lastLoginAt ?? null });
    return [...seen.values()];
  }

  /**
   * Sets a new password for one of the seller's logins. Every session of that
   * user ends immediately.
   *
   * Gated on `seller.impersonate` — a Super-Admin-only permission — rather
   * than `seller.update`: whoever can set a merchant's password can log in as
   * that merchant, so this is impersonation by another name and must not be
   * reachable by a limited admin who can edit seller profiles. The password
   * itself is never logged or echoed.
   */
  @Post('sellers/:id/users/:userId/reset-password')
  @RequirePermission('seller.impersonate')
  async resetSellerPassword(@Param('id') id: string, @Param('userId') userId: string, @Body() dto: SellerPasswordDto, @CurrentUser() p: Principal) {
    if (!/^\d{1,9}$/.test(id) || !/^\d{1,18}$/.test(userId)) throw new BadRequestException({ code: 'INVALID_ID', message: 'Invalid seller or user id' });
    const sellerId = Number(id);
    const users = await this.usersOfSeller(sellerId);
    if (!users.some((u) => u.id === userId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That login does not belong to this seller' });
    const policy = checkPolicy(dto.password);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    const user = await this.prisma.user.update({ where: { id: BigInt(userId) }, data: { passwordHash: await hashPassword(dto.password) } });
    const revoked = await this.prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' } });
    await this.audit(p, 'User', user.id, 'seller_user.password_reset', null, { sellerId, email: user.email, sessionsRevoked: revoked.count });
    // Only the fact of the reset goes back — never the password, hashed or not.
    return { id: user.id.toString(), sessions_revoked: revoked.count };
  }

  private async audit(p: Principal, entityType: string, entityId: string | number | bigint, action: string, oldValue: unknown, newValue: unknown) {
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
        entityType, entityId: String(entityId), action,
        oldValue: oldValue as never, newValue: newValue as never,
      },
    });
  }

  // ═══ City → zone map ════════════════════════════════════════════════════

  @Get('geo/zone-map')
  @RequirePermission('report.view')
  async zoneMap(@Query('country_id') countryId?: string) {
    const where = countryId ? { countryId: Number(countryId) } : {};
    const [zones, cities, branches] = await Promise.all([
      this.prisma.zone.findMany({ where, orderBy: { code: 'asc' }, include: { _count: { select: { cities: true, pricingRules: true } }, country: { select: { name: true } } } }),
      this.prisma.city.findMany({ where: { ...where, isActive: true }, orderBy: [{ district: 'asc' }, { name: 'asc' }], select: { id: true, name: true, district: true, zoneId: true, postalPrefix: true } }),
      // Where the registered shops are: the city on each branch's address
      // (the pickup address a seller gives at sign-up). A seller with two
      // branches in two towns counts in both.
      this.prisma.branch.findMany({
        where: { seller: { deletedAt: null } },
        select: { sellerId: true, address: { select: { cityId: true } }, seller: { select: { businessName: true, status: true, isTest: true } } },
      }),
    ]);
    const sellersByCity = new Map<number, Map<number, { id: number; name: string; status: string; is_test: boolean }>>();
    const placed = new Set<number>();
    for (const b of branches) {
      const cityId = b.address?.cityId;
      if (cityId == null) continue;
      placed.add(b.sellerId);
      if (!sellersByCity.has(cityId)) sellersByCity.set(cityId, new Map());
      sellersByCity.get(cityId)!.set(b.sellerId, { id: b.sellerId, name: b.seller.businessName, status: b.seller.status, is_test: b.seller.isTest });
    }
    const allSellers = new Set(branches.map((b) => b.sellerId));
    const byDistrict = new Map<string, typeof cities>();
    for (const c of cities) {
      const key = c.district ?? '—';
      if (!byDistrict.has(key)) byDistrict.set(key, []);
      byDistrict.get(key)!.push(c);
    }
    return {
      zones: zones.map((z) => ({ id: z.id, code: z.code, name: z.name, country: z.country.name, cities: z._count.cities, rules: z._count.pricingRules })),
      unassigned: cities.filter((c) => c.zoneId == null).length,
      districts: [...byDistrict.entries()].map(([district, rows]) => ({
        district,
        cities: rows.map((c) => ({
          id: c.id, name: c.name, zone_id: c.zoneId, postal_prefix: c.postalPrefix,
          sellers: [...(sellersByCity.get(c.id)?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
        })),
      })),
      sellers_without_city: [...allSellers].filter((id) => !placed.has(id)).length,
    };
  }

  @Post('geo/zones/:id/cities')
  @RequirePermission('geo.manage')
  async assignCities(@Param('id') id: string, @Body() dto: CityIdsDto, @CurrentUser() p: Principal) {
    const zone = await this.prisma.zone.findUnique({ where: { id: Number(id) } });
    if (!zone) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Zone not found' });
    // A city in another country cannot be in this zone — refuse rather than
    // silently create a rate that never matches.
    const foreign = await this.prisma.city.count({ where: { id: { in: dto.cityIds }, countryId: { not: zone.countryId } } });
    if (foreign > 0) throw new BadRequestException({ code: 'CROSS_COUNTRY', message: 'Some of those cities are in a different country from this zone' });
    const r = await this.prisma.city.updateMany({ where: { id: { in: dto.cityIds } }, data: { zoneId: zone.id } });
    await this.audit(p, 'Zone', zone.id, 'zone.cities_assigned', null, { count: r.count, cityIds: dto.cityIds.slice(0, 200) });
    return { zone_id: zone.id, assigned: r.count };
  }

  @Post('geo/zones/:id/districts')
  @RequirePermission('geo.manage')
  async assignDistrict(@Param('id') id: string, @Body() dto: DistrictDto, @CurrentUser() p: Principal) {
    const zone = await this.prisma.zone.findUnique({ where: { id: Number(id) } });
    if (!zone) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Zone not found' });
    const r = await this.prisma.city.updateMany({ where: { countryId: zone.countryId, district: dto.district }, data: { zoneId: zone.id } });
    await this.audit(p, 'Zone', zone.id, 'zone.district_assigned', null, { district: dto.district, count: r.count });
    return { zone_id: zone.id, district: dto.district, assigned: r.count };
  }

  @Post('geo/zone-map/unassign')
  @RequirePermission('geo.manage')
  async unassign(@Body() dto: CityIdsDto, @CurrentUser() p: Principal) {
    const r = await this.prisma.city.updateMany({ where: { id: { in: dto.cityIds } }, data: { zoneId: null } });
    await this.audit(p, 'Zone', 0, 'zone.cities_unassigned', null, { count: r.count, cityIds: dto.cityIds.slice(0, 200) });
    return { unassigned: r.count };
  }

  // ═══ Rate matrix ════════════════════════════════════════════════════════

  @Get('pricing/rate-cards/:id/matrix')
  @RequirePermission('pricing.view')
  async matrix(@Param('id') id: string) {
    const card = await this.prisma.rateCard.findUnique({
      where: { id: BigInt(id) }, include: { courier: { select: { name: true } }, plan: { select: { name: true } } },
    });
    if (!card) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rate card not found' });
    const [zones, slabs, rules] = await Promise.all([
      this.prisma.zone.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, include: { _count: { select: { cities: true } } } }),
      this.prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: [{ sort: 'asc' }, { fromGrams: 'asc' }] }),
      this.prisma.pricingRule.findMany({
        where: { rateCardId: card.id, isActive: true, sellerId: null, branchId: null, courierServiceId: null, zoneId: { not: null }, weightSlabId: { not: null } },
      }),
    ]);
    return {
      card: { id: card.id.toString(), name: card.name, courier: card.courier.name, plan: card.plan?.name ?? 'Any', status: card.status, currency: card.currency, version: card.version },
      zones: zones.map((z) => ({ id: z.id, code: z.code, name: z.name, cities: z._count.cities })),
      slabs: slabs.map((s) => ({ id: s.id, label: s.label, from_grams: s.fromGrams, to_grams: s.toGrams })),
      cells: rules.map((r) => ({
        rule_id: r.id.toString(), zone_id: r.zoneId, weight_slab_id: r.weightSlabId,
        base_minor: r.baseMinor.toString(), per_unit_minor: r.perUnitMinor.toString(),
        unit_grams: r.unitGrams, fuel_bp: r.fuelSurchargeBp,
        included_grams: r.includedGrams,
        sell_base_minor: r.sellBaseMinor?.toString() ?? null, sell_per_unit_minor: r.sellPerUnitMinor?.toString() ?? null,
      })),
      // Rules with a seller, service or branch pinned are not part of the grid;
      // the count is shown so nobody thinks the grid is the whole card.
      other_rules: await this.prisma.pricingRule.count({
        where: { rateCardId: card.id, isActive: true, OR: [{ sellerId: { not: null } }, { branchId: { not: null } }, { courierServiceId: { not: null } }, { zoneId: null }, { weightSlabId: null }] },
      }),
    };
  }

  @Put('pricing/rate-cards/:id/matrix')
  @RequirePermission('pricing_rule.write')
  async saveMatrix(@Param('id') id: string, @Body() dto: MatrixDto, @CurrentUser() p: Principal) {
    const card = await this.prisma.rateCard.findUnique({ where: { id: BigInt(id) } });
    if (!card) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rate card not found' });
    if (card.status === 'ARCHIVED') {
      throw new BadRequestException({ code: 'CARD_ARCHIVED', message: 'This card is archived. Create a new version instead of editing history.' });
    }
    const zoneIds = new Set((await this.prisma.zone.findMany({ where: { companyId: 1 }, select: { id: true } })).map((z) => z.id));
    const slabs = new Map((await this.prisma.weightSlab.findMany({ where: { companyId: 1 } })).map((s) => [s.id, s]));
    const slabIds = new Set(slabs.keys());

    let created = 0, updated = 0, removed = 0, skipped = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const cell of dto.cells) {
        if (!zoneIds.has(cell.zoneId) || !slabIds.has(cell.weightSlabId)) { skipped++; continue; }
        const existing = await tx.pricingRule.findFirst({
          where: { rateCardId: card.id, isActive: true, sellerId: null, branchId: null, courierServiceId: null, zoneId: cell.zoneId, weightSlabId: cell.weightSlabId },
        });
        const clearing = cell.remove || cell.baseMinor == null || cell.baseMinor === '';
        if (clearing) {
          if (existing) {
            // Deactivated, never deleted — a historic charge line may point at it.
            await tx.pricingRule.update({ where: { id: existing.id }, data: { isActive: false, effectiveTo: new Date() } });
            removed++;
          }
          continue;
        }
        const slab = slabs.get(cell.weightSlabId)!;
        const unitGrams = cell.unitGrams ?? existing?.unitGrams ?? 1000;
        const data = {
          baseMinor: minor(cell.baseMinor!, 'baseMinor'),
          perUnitMinor: cell.perUnitMinor ? minor(cell.perUnitMinor, 'perUnitMinor') : (existing?.perUnitMinor ?? 0n),
          unitGrams,
          // A slab wider than the per-unit step is priced as "base at the
          // slab's lower edge + per unit inside it" (a 10–30 kg column charges
          // the 10 kg base plus per-kg), otherwise flat within the slab.
          includedGrams: slab.fromGrams > 1 && slab.toGrams - slab.fromGrams + 1 > unitGrams ? slab.fromGrams - 1 : null,
          fuelSurchargeBp: cell.fuelSurchargeBp ?? existing?.fuelSurchargeBp ?? 0,
          sellBaseMinor: cell.sellBaseMinor === undefined ? (existing?.sellBaseMinor ?? null) : (cell.sellBaseMinor === '' ? null : minor(cell.sellBaseMinor, 'sellBaseMinor')),
          sellPerUnitMinor: cell.sellPerUnitMinor === undefined ? (existing?.sellPerUnitMinor ?? null) : (cell.sellPerUnitMinor === '' ? null : minor(cell.sellPerUnitMinor, 'sellPerUnitMinor')),
        };
        if (data.sellBaseMinor == null) data.sellPerUnitMinor = null;
        if (existing) {
          const same = existing.baseMinor === data.baseMinor && existing.perUnitMinor === data.perUnitMinor
            && existing.unitGrams === data.unitGrams && existing.fuelSurchargeBp === data.fuelSurchargeBp
            && existing.includedGrams === data.includedGrams && existing.sellBaseMinor === data.sellBaseMinor && existing.sellPerUnitMinor === data.sellPerUnitMinor;
          if (same) continue;
          await tx.pricingRule.update({ where: { id: existing.id }, data });
          updated++;
        } else {
          const dims = { sellerId: null, branchId: null, courierServiceId: null, zoneId: cell.zoneId, countryId: null, weightSlabId: cell.weightSlabId, planId: card.planId ?? null };
          await tx.pricingRule.create({
            data: {
              companyId: 1, rateCardId: card.id, ...dims, ...data,
              remoteAreaMinor: 0n, currency: card.currency,
              specificity: computeSpecificity(dims), isActive: true, createdBy: BigInt(p.userId),
            },
          });
          created++;
        }
      }
    });
    await this.audit(p, 'RateCard', card.id, 'rate_card.matrix_saved', null, { created, updated, removed, skipped });
    return { card_id: card.id.toString(), created, updated, removed, skipped, affects: card.status === 'PUBLISHED' ? 'future quotes only' : 'nothing until published' };
  }

  // ═══ International rates: country × weight, with the markup shown ═══════

  /**
   * What an international carrier charges us per destination country and
   * weight, and — next to every cost — what the customer would pay and what
   * we keep, computed by the real engine with the margin rules in force.
   */
  @Get('pricing/rate-cards/:id/country-matrix')
  @RequirePermission('pricing.view')
  async countryMatrix(@Param('id') id: string) {
    const card = await this.prisma.rateCard.findUnique({
      where: { id: BigInt(id) }, include: { courier: { select: { id: true, name: true, services: { where: { isActive: true }, orderBy: { id: 'asc' } } } }, plan: { select: { id: true, name: true } } },
    });
    if (!card) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rate card not found' });
    const [countries, slabs, rules, marginRules, defaultPlan, floor] = await Promise.all([
      this.prisma.country.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
      this.prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: [{ sort: 'asc' }, { fromGrams: 'asc' }] }),
      this.prisma.pricingRule.findMany({
        where: { rateCardId: card.id, isActive: true, sellerId: null, branchId: null, courierServiceId: null, zoneId: null, countryId: { not: null }, weightSlabId: { not: null } },
        include: { weightSlab: { select: { toGrams: true } } },
      }),
      this.prisma.marginRule.findMany({ where: { isActive: true, party: 'PLATFORM', sellerId: null } }),
      this.prisma.pricingPlan.findFirst({ where: { companyId: 1, isDefault: true } }),
      this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'pricing.minPlatformMarginMinor' } } }),
    ]);
    const home = await this.prisma.country.findFirst({ where: { iso2: 'LK' }, select: { id: true } });
    const planId = card.planId ?? defaultPlan?.id ?? null;
    const sharePlan = planId != null ? await this.prisma.pricingPlan.findUnique({ where: { id: planId }, select: { spreadSellerShareBp: true } }) : null;
    const service = card.courier.services.find((s) => s.scope === 'INTERNATIONAL') ?? card.courier.services[0] ?? null;

    const pricingRows: PricingRuleRow[] = rules.map((r) => ({
      id: r.id, sellerId: r.sellerId, branchId: r.branchId, courierServiceId: r.courierServiceId, zoneId: r.zoneId, countryId: r.countryId,
      weightSlabId: r.weightSlabId, planId: r.planId, baseMinor: r.baseMinor, perUnitMinor: r.perUnitMinor, unitGrams: r.unitGrams,
      fuelSurchargeBp: r.fuelSurchargeBp, remoteAreaMinor: r.remoteAreaMinor, currency: r.currency, specificity: r.specificity,
      effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, isActive: r.isActive, slabToGrams: r.weightSlab?.toGrams ?? null, includedGrams: r.includedGrams, sellBaseMinor: r.sellBaseMinor, sellPerUnitMinor: r.sellPerUnitMinor,
    }));
    const marginRows: MarginRuleRow[] = marginRules.map((r) => ({
      id: r.id, party: r.party as Party, mode: r.mode, flatMinor: r.flatMinor, percentBp: r.percentBp, minMinor: r.minMinor, maxMinor: r.maxMinor,
      slabs: r.slabs as MarginRuleRow['slabs'], currency: r.currency, specificity: r.specificity, planId: r.planId, sellerId: r.sellerId,
      courierId: r.courierId, countryId: r.countryId, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, isActive: r.isActive,
    }));
    const at = new Date();

    const cells = rules.map((r) => {
      const slab = slabs.find((s) => s.id === r.weightSlabId);
      let preview: { customer_minor: string; margin_minor: string; reason: null } | { customer_minor: null; margin_minor: null; reason: string };
      try {
        const ctx: RateContext = {
          sellerId: 0, planId, courierId: card.courier.id, courierServiceId: service?.id ?? 0, zoneId: null, countryId: r.countryId,
          weightSlabId: r.weightSlabId, weightGrams: slab?.toGrams ?? 1000, declaredValueMinor: 0n, codAmountMinor: 0n, currency: card.currency, at,
        };
        // The plan's spread split, so the margin shown is what LEOEX keeps — not the
        // whole sell-minus-cost, half of which goes to the merchant.
        const q = computeQuote(ctx, { pricingRules: pricingRows, marginRules: marginRows, feeRules: [], minPlatformMarginMinor: floor?.value ? BigInt(String(floor.value)) : null, spreadSellerShareBp: sharePlan?.spreadSellerShareBp ?? 0 });
        preview = { customer_minor: q.customerCharge.minor.toString(), margin_minor: q.platformMargin.minor.toString(), reason: null };
      } catch (e) {
        preview = { customer_minor: null, margin_minor: null, reason: e instanceof PricingError ? e.code : 'UNAVAILABLE' };
      }
      return {
        rule_id: r.id.toString(), country_id: r.countryId, weight_slab_id: r.weightSlabId,
        base_minor: r.baseMinor.toString(), per_unit_minor: r.perUnitMinor.toString(), unit_grams: r.unitGrams, fuel_bp: r.fuelSurchargeBp,
        ...preview,
      };
    });

    // Which margin rule would apply per country, so the page can say "20% (DHL → UK rule)".
    const marginFor = (countryId: number) => {
      const candidates = marginRows.filter((m) => (m.courierId == null || m.courierId === card.courier.id) && (m.countryId == null || m.countryId === countryId) && (m.planId == null || m.planId === planId));
      const best = [...candidates].sort((a, b) => ((b.courierId != null ? 16 : 0) + (b.countryId != null ? 4 : 0) + (b.planId != null ? 1 : 0)) - ((a.courierId != null ? 16 : 0) + (a.countryId != null ? 4 : 0) + (a.planId != null ? 1 : 0)))[0];
      return best ? { id: best.id.toString(), mode: best.mode, flat_minor: best.flatMinor.toString(), percent_bp: best.percentBp, min_minor: best.minMinor?.toString() ?? null, max_minor: best.maxMinor?.toString() ?? null, scope: best.countryId != null ? 'country' : best.courierId != null ? 'carrier' : best.planId != null ? 'plan' : 'default' } : null;
    };

    return {
      card: { id: card.id.toString(), name: card.name, courier: card.courier.name, courier_id: card.courier.id, plan: card.plan?.name ?? 'Any', status: card.status, currency: card.currency, version: card.version },
      service: service ? { id: service.id, code: service.code, name: service.name, scope: service.scope } : null,
      countries: countries.filter((c) => c.id !== home?.id).map((c) => ({ id: c.id, iso2: c.iso2, name: c.name, margin: marginFor(c.id) })),
      slabs: slabs.map((s) => ({ id: s.id, label: s.label, from_grams: s.fromGrams, to_grams: s.toGrams })),
      cells,
      margin_floor_minor: floor?.value ? String(floor.value) : null,
    };
  }

  @Put('pricing/rate-cards/:id/country-matrix')
  @RequirePermission('pricing_rule.write')
  async saveCountryMatrix(@Param('id') id: string, @Body() dto: CountryMatrixDto, @CurrentUser() p: Principal) {
    const card = await this.prisma.rateCard.findUnique({ where: { id: BigInt(id) } });
    if (!card) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rate card not found' });
    if (card.status === 'ARCHIVED') throw new BadRequestException({ code: 'CARD_ARCHIVED', message: 'This card is archived. Create a new version instead of editing history.' });
    const countryIds = new Set((await this.prisma.country.findMany({ select: { id: true } })).map((c) => c.id));
    const slabIds = new Set((await this.prisma.weightSlab.findMany({ where: { companyId: 1 }, select: { id: true } })).map((s) => s.id));

    let created = 0, updated = 0, removed = 0, skipped = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const cell of dto.cells) {
        if (!countryIds.has(cell.countryId) || !slabIds.has(cell.weightSlabId)) { skipped++; continue; }
        const existing = await tx.pricingRule.findFirst({
          where: { rateCardId: card.id, isActive: true, sellerId: null, branchId: null, courierServiceId: null, zoneId: null, countryId: cell.countryId, weightSlabId: cell.weightSlabId },
        });
        const clearing = cell.remove || cell.baseMinor == null || cell.baseMinor === '';
        if (clearing) {
          if (existing) { await tx.pricingRule.update({ where: { id: existing.id }, data: { isActive: false, effectiveTo: new Date() } }); removed++; }
          continue;
        }
        const data = {
          baseMinor: minor(cell.baseMinor!, 'baseMinor'),
          perUnitMinor: cell.perUnitMinor ? minor(cell.perUnitMinor, 'perUnitMinor') : (existing?.perUnitMinor ?? 0n),
          unitGrams: cell.unitGrams ?? existing?.unitGrams ?? 500,
          fuelSurchargeBp: cell.fuelSurchargeBp ?? existing?.fuelSurchargeBp ?? 0,
        };
        if (existing) {
          const same = existing.baseMinor === data.baseMinor && existing.perUnitMinor === data.perUnitMinor && existing.unitGrams === data.unitGrams && existing.fuelSurchargeBp === data.fuelSurchargeBp;
          if (same) continue;
          await tx.pricingRule.update({ where: { id: existing.id }, data }); updated++;
        } else {
          const dims = { sellerId: null, branchId: null, courierServiceId: null, zoneId: null, countryId: cell.countryId, weightSlabId: cell.weightSlabId, planId: card.planId ?? null };
          await tx.pricingRule.create({ data: { companyId: 1, rateCardId: card.id, ...dims, ...data, remoteAreaMinor: 0n, currency: card.currency, specificity: computeSpecificity(dims), isActive: true, createdBy: BigInt(p.userId) } });
          created++;
        }
      }
    });
    await this.audit(p, 'RateCard', card.id, 'rate_card.country_matrix_saved', null, { created, updated, removed, skipped });
    return { card_id: card.id.toString(), created, updated, removed, skipped, affects: card.status === 'PUBLISHED' ? 'future quotes only' : 'nothing until published' };
  }

  // ═══ Seller document files ══════════════════════════════════════════════

  @Get('sellers/:id/documents/:docId/file')
  @RequirePermission('seller.read')
  async documentFile(@Param('id') id: string, @Param('docId') docId: string, @Res() res: Response) {
    // Parse through the shared validators: a bare BigInt()/Number() on a route
    // param throws an uncaught SyntaxError (500) for `.../documents/abc/file`
    // instead of the 400 the sibling seller endpoint returns.
    const doc = await this.prisma.sellerDocument.findFirst({ where: { id: bigIntId(docId, 'docId'), sellerId: intId(id, 'id') } });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found' });
    const file = await this.prisma.fileObject.findUnique({ where: { id: doc.fileId } });
    const stream = file ? await objectStream(file.objectKey) : null;
    if (!file || !stream) throw new NotFoundException({ code: 'FILE_MISSING', message: 'The file for this document is no longer on disk' });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Length', String(file.sizeBytes));
    // A PDF is handed over as a download, never rendered in place: PDFs can
    // carry scripts and an inline view runs them on our own origin. Images
    // stay inline so the document reviewer can just look at them.
    const disposition = file.mime === 'application/pdf' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disposition}; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; object-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    stream.pipe(res);
  }
}
