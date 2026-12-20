import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { canonicalPhone, isSriLankanMobile } from '../../common/phone.js';
import type { Principal } from '../identity/authorization.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { matchesFilter, planSellerSms, type Activity, type SellerFacts } from '../notifications/bulk-sms.js';

const EVENT = 'admin.seller_sms';
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DISABLED'] as const;
/** Gap between two sends — keeps a big list well under the gateway's rate limit. */
const SEND_GAP_MS = 250;

class AudienceDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsIn(STATUSES, { each: true }) statuses?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(60, { each: true }) districts?: string[];
  @IsOptional() @IsISO8601() joinedFrom?: string;
  @IsOptional() @IsISO8601() joinedTo?: string;
  @IsOptional() @IsIn(['ANY', 'NEVER', 'BOOKED', 'ACTIVE', 'IDLE']) activity?: Activity;
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsBoolean() includeTest?: boolean;
}

class SendDto {
  @IsArray() @ArrayMaxSize(5000) @IsInt({ each: true }) sellerIds!: number[];
  @IsString() @MaxLength(600) message!: string;
}

/**
 * Super Admin's bulk SMS to sellers: filter the merchant list, untick anyone
 * who should not get it, write one message (with `{business}` / `{owner}`),
 * send. Every message is a `notifications` row tagged with the send's id, so
 * progress survives a page reload and shows up in the Message log too.
 */
@Controller('v1/admin/seller-sms')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminSellerSmsController {
  private readonly logger = new Logger(AdminSellerSmsController.name);

  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  @Post('audience')
  @RequirePermission('admin.manage')
  async audience(@Body() dto: AudienceDto) {
    const all = await this.sellerFacts();
    const now = new Date();
    const rows = all.filter((s) => matchesFilter(s, {
      statuses: dto.statuses, districts: dto.districts, activity: dto.activity, days: dto.days, q: dto.q, includeTest: dto.includeTest,
      joinedFrom: dto.joinedFrom ? new Date(`${dto.joinedFrom.slice(0, 10)}T00:00:00+05:30`) : null,
      joinedTo: dto.joinedTo ? new Date(`${dto.joinedTo.slice(0, 10)}T00:00:00+05:30`) : null,
    }, now));
    const districts = [...new Set(all.flatMap((s) => s.districts))].sort();
    return {
      districts,
      sellers: rows.map((s) => {
        const phone = canonicalPhone(s.phone);
        return {
          id: s.id, business_name: s.businessName, owner_name: s.ownerName, phone: s.phone, status: s.status, is_test: s.isTest,
          districts: s.districts, joined_at: s.createdAt, orders: s.orders, last_order_at: s.lastOrderAt,
          phone_ok: Boolean(phone && isSriLankanMobile(phone)),
        };
      }),
    };
  }

  @Post('send')
  @RequirePermission('admin.manage')
  async send(@Body() dto: SendDto, @CurrentUser() p: Principal) {
    const message = dto.message.trim();
    if (!message) throw new BadRequestException({ code: 'EMPTY_MESSAGE', message: 'Write the message first' });
    const ids = [...new Set(dto.sellerIds)];
    if (ids.length === 0) throw new BadRequestException({ code: 'NO_RECIPIENTS', message: 'Tick at least one seller' });
    const cfg = await this.notifications.smsConfig();
    if (!cfg.enabled) throw new BadRequestException({ code: 'SMS_OFF', message: 'SMS sending is switched off in System settings (sms.enabled)' });
    if (!cfg.apiToken) throw new BadRequestException({ code: 'SMS_NO_TOKEN', message: 'The SMS gateway token is not set' });

    const byId = new Map((await this.sellerFacts()).map((s) => [s.id, s]));
    const chosen = ids.map((id) => byId.get(id)).filter((s): s is SellerFacts => Boolean(s));
    const plan = planSellerSms(chosen, message);
    if (plan.send.length === 0) throw new BadRequestException({ code: 'NO_RECIPIENTS', message: 'None of the ticked sellers has a usable mobile number' });

    const campaign = randomUUID();
    const by = p.userId.toString();
    await this.prisma.notification.createMany({
      data: plan.send.map((m) => ({
        companyId: 1, event: EVENT, channel: 'SMS' as const, target: m.phone, body: m.body, status: 'QUEUED' as const, segments: m.segments,
        payload: { campaign, sellerId: m.sellerId, by, template: message },
      })),
    });
    const segments = plan.send.reduce((n, m) => n + m.segments, 0);
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','), entityType: 'Notification', entityId: campaign, action: 'sms.seller_bulk',
        newValue: { sellers: chosen.length, messages: plan.send.length, segments, skipped_invalid: plan.invalid.length, skipped_duplicates: plan.duplicates, message } as never,
      },
    });
    // The request answers straight away; the texts go out one by one behind it.
    void this.drain(campaign).catch((err) => this.logger.error(`Seller SMS ${campaign} stopped: ${String((err as Error)?.message ?? err)}`));
    return { campaign, queued: plan.send.length, segments, invalid: plan.invalid, duplicates: plan.duplicates, unknown_sellers: ids.length - chosen.length };
  }

  /** Recent sends, newest first, with their counts. */
  @Get('campaigns')
  @RequirePermission('admin.manage')
  async campaigns() {
    const rows = await this.prisma.notification.findMany({
      where: { companyId: 1, event: EVENT, channel: 'SMS' }, orderBy: { id: 'desc' }, take: 5000,
      select: { status: true, providerRef: true, segments: true, createdAt: true, payload: true },
    });
    const groups = new Map<string, { campaign: string; at: Date; by: string | null; message: string | null; total: number; sent: number; failed: number; waiting: number; unknown: number; segments: number }>();
    for (const r of rows) {
      const pl = (r.payload ?? {}) as { campaign?: string; by?: string; template?: string };
      if (!pl.campaign) continue;
      let g = groups.get(pl.campaign);
      if (!g) { g = { campaign: pl.campaign, at: r.createdAt, by: pl.by ?? null, message: pl.template ?? null, total: 0, sent: 0, failed: 0, waiting: 0, unknown: 0, segments: 0 }; groups.set(pl.campaign, g); }
      g.total++;
      g.segments += r.segments ?? 0;
      bump(g, r.status, r.providerRef);
    }
    const list = [...groups.values()].slice(0, 30);
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(list.map((g) => g.by).filter((x): x is string => Boolean(x)))].map((x) => BigInt(x)) } }, select: { id: true, name: true } });
    const name = new Map(users.map((u) => [u.id.toString(), u.name]));
    return list.map((g) => ({ ...g, by_name: g.by ? name.get(g.by) ?? null : null }));
  }

  /** One send, message by message. */
  @Get('campaigns/:id')
  @RequirePermission('admin.manage')
  async campaign(@Param('id') id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such send' });
    const rows = await this.prisma.notification.findMany({
      where: { companyId: 1, event: EVENT, channel: 'SMS', payload: { path: ['campaign'], equals: id } }, orderBy: { id: 'asc' },
      select: { id: true, target: true, body: true, status: true, providerRef: true, errorMessage: true, segments: true, sentAt: true, payload: true },
    });
    if (rows.length === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such send' });
    const sellerIds = rows.map((r) => (r.payload as { sellerId?: number }).sellerId).filter((x): x is number => typeof x === 'number');
    const sellers = new Map((await this.prisma.seller.findMany({ where: { id: { in: sellerIds } }, select: { id: true, businessName: true } })).map((s) => [s.id, s.businessName]));
    const counts = { total: rows.length, sent: 0, failed: 0, waiting: 0, unknown: 0 };
    for (const r of rows) bump(counts, r.status, r.providerRef);
    return {
      campaign: id,
      ...counts,
      messages: rows.map((r) => {
        const sellerId = (r.payload as { sellerId?: number }).sellerId ?? null;
        return {
          id: r.id.toString(), seller_id: sellerId, business_name: sellerId != null ? sellers.get(sellerId) ?? null : null, phone: r.target, body: r.body,
          state: state(r.status, r.providerRef), error: r.errorMessage, segments: r.segments, sent_at: r.sentAt,
        };
      }),
    };
  }

  /**
   * Picks up messages a restart left waiting. Only rows never handed to the
   * gateway are touched; the claim in `sendQueuedSms` makes a second press
   * harmless.
   */
  @Post('campaigns/:id/resume')
  @RequirePermission('admin.manage')
  async resume(@Param('id') id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such send' });
    const waiting = await this.prisma.notification.count({ where: { companyId: 1, event: EVENT, status: 'QUEUED', providerRef: null, payload: { path: ['campaign'], equals: id } } });
    if (waiting > 0) void this.drain(id).catch((err) => this.logger.error(`Seller SMS ${id} stopped: ${String((err as Error)?.message ?? err)}`));
    return { waiting };
  }

  private async drain(campaign: string): Promise<void> {
    const rows = await this.prisma.notification.findMany({
      where: { companyId: 1, event: EVENT, status: 'QUEUED', providerRef: null, payload: { path: ['campaign'], equals: campaign } },
      orderBy: { id: 'asc' }, select: { id: true },
    });
    let sent = 0;
    for (const [i, r] of rows.entries()) {
      if (i > 0) await new Promise((res) => setTimeout(res, SEND_GAP_MS));
      if (await this.notifications.sendQueuedSms(r.id)) sent++;
    }
    this.logger.log(`Seller SMS ${campaign}: ${sent}/${rows.length} sent`);
  }

  /** Every live seller with what the filters need: districts from their branches, booked-order counts. */
  private async sellerFacts(): Promise<SellerFacts[]> {
    const [sellers, stats] = await Promise.all([
      this.prisma.seller.findMany({
        where: { companyId: 1, deletedAt: null }, orderBy: { id: 'asc' },
        select: {
          id: true, businessName: true, ownerName: true, phone: true, status: true, isTest: true, createdAt: true,
          branches: { where: { deletedAt: null }, select: { address: { select: { district: true, city: { select: { district: true } } } } } },
        },
      }),
      this.prisma.order.groupBy({ by: ['sellerId'], where: { status: 'CONFIRMED' }, _count: { _all: true }, _max: { createdAt: true } }),
    ]);
    const byId = new Map(stats.map((s) => [s.sellerId, s]));
    return sellers.map((s) => ({
      id: s.id, businessName: s.businessName, ownerName: s.ownerName, phone: s.phone, status: s.status, isTest: s.isTest, createdAt: s.createdAt,
      districts: [...new Set(s.branches.map((b) => b.address?.district?.trim() || b.address?.city?.district?.trim() || '').filter(Boolean))],
      orders: byId.get(s.id)?._count._all ?? 0,
      lastOrderAt: byId.get(s.id)?._max.createdAt ?? null,
    }));
  }
}

type State = 'SENT' | 'FAILED' | 'WAITING' | 'UNKNOWN';
function state(status: string, providerRef: string | null): State {
  if (status === 'SENT' || status === 'DELIVERED') return 'SENT';
  if (status === 'FAILED') return 'FAILED';
  return providerRef === 'sending' ? 'UNKNOWN' : 'WAITING';
}
function bump(c: { sent: number; failed: number; waiting: number; unknown: number }, status: string, providerRef: string | null): void {
  const s = state(status, providerRef);
  if (s === 'SENT') c.sent++; else if (s === 'FAILED') c.failed++; else if (s === 'WAITING') c.waiting++; else c.unknown++;
}
