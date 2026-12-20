import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, PageQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { searchTerm } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { colomboDate, colomboDayKey, colomboDays, colomboRange } from '../../common/dates.js';
import { REAL_ORDER, REAL_SELLER, REAL_SHIPMENT } from '../../common/test-sellers.js';
import { platformRevenue } from '../settlement/revenue.js';
import { holdsPermission, type Principal } from '../identity/authorization.js';

const DAY = 86_400_000;
const daysOf = (r?: string) => (r === '7d' ? 7 : r === '3m' ? 90 : r === '12m' ? 365 : 30);

const MONTHS_BACK = 24;
const RETURN_STATUSES: readonly ShipmentStatus[] = ['RETURN_REQUESTED', 'RETURNING', 'RETURNED', 'FAILED'];

export interface MonthOutcome { month: string; total: number; delivered: number; returned: number; moving: number }

/**
 * Counts per Colombo month, from the first month with a parcel up to
 * `thisMonth`, empty months included so the chart has no silent gaps.
 * "returned" = failed or on its way back; "moving" = everything not finished.
 */
export function monthlyOutcomes(rows: readonly { at: Date; status: ShipmentStatus }[], thisMonth: string): MonthOutcome[] {
  const by = new Map<string, MonthOutcome>();
  for (const r of rows) {
    const month = colomboDayKey(r.at).slice(0, 7);
    const o = by.get(month) ?? { month, total: 0, delivered: 0, returned: 0, moving: 0 };
    o.total += 1;
    if (r.status === 'DELIVERED') o.delivered += 1;
    else if (RETURN_STATUSES.includes(r.status)) o.returned += 1;
    else o.moving += 1;
    by.set(month, o);
  }
  if (by.size === 0) return [];
  const first = [...by.keys()].sort()[0]!;
  const out: MonthOutcome[] = [];
  let [y, m] = first.split('-').map(Number) as [number, number];
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > thisMonth) break;
    out.push(by.get(key) ?? { month: key, total: 0, delivered: 0, returned: 0, moving: 0 });
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** The longest custom period a report will draw: two years of daily bars. */
export const MAX_REPORT_DAYS = 731;

/**
 * The period a report covers: either a rolling preset (`range` = 7d/30d/3m/12m,
 * ending now) or Colombo calendar days `from`–`to`, both ends inclusive.
 * `days` is the period's length, so "previous period" can be the same length
 * immediately before it.
 */
export function analyticsWindow(range?: string, from?: string, to?: string, now = new Date()) {
  if (from || to) {
    if (!from || !to) {
      throw new BadRequestException({ code: 'BAD_RANGE', message: 'Pick both a start date and an end date' });
    }
    const r = dayRange({ from, to } as PageQuery)!; // validates real dates and order
    const days = colomboDays(from, to).length;
    if (days > MAX_REPORT_DAYS) {
      throw new BadRequestException({ code: 'BAD_RANGE', message: `Pick at most ${MAX_REPORT_DAYS} days` });
    }
    return { custom: true, gte: r.gte!, lt: r.lt, days, firstDay: from, lastDay: to };
  }
  const days = daysOf(range);
  const gte = new Date(now.getTime() - days * DAY);
  return { custom: false, gte, lt: undefined, days, firstDay: colomboDayKey(gte), lastDay: colomboDate(now) };
}

class TicketDto {
  @IsIn(['DELIVERY_ISSUE', 'COURIER_ISSUE', 'PAYMENT_ISSUE', 'COD_ISSUE', 'SELLER_ISSUE', 'TECHNICAL_ISSUE', 'OTHER'])
  category!: string;
  @IsString() @MinLength(3) @MaxLength(200) subject!: string;
  @IsString() @MinLength(3) @MaxLength(4000) body!: string;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH', 'URGENT']) priority?: string;
  @IsOptional() @IsString() trackingNumber?: string;
  @IsOptional() @IsString() @MaxLength(120) contactName?: string;
  @IsOptional() @IsString() @MaxLength(40) contactPhone?: string;
}

class TicketUpdateDto {
  @IsOptional() @IsIn(['OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'RESOLVED', 'CLOSED']) status?: string;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH', 'URGENT']) priority?: string;
  @IsOptional() @IsString() assignedToUserId?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
  @IsOptional() @IsBoolean() isInternal?: boolean;
}

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminAnalyticsController {
  constructor(private readonly prisma: PrismaService) {}

  // ── Shipment analytics ──────────────────────────────────────────────────

  /**
   * Parcels month by month (Colombo months), oldest first, up to 24 months
   * ending this month, from the first month that has any. Each month splits by
   * where those parcels are now. `basis=waybill` counts a parcel in the month
   * its first carrier waybill went on, as the Parcels report does.
   */
  @Get('analytics/shipments/monthly')
  @RequirePermission('report.view')
  async shipmentsMonthly(@Query('basis') basis?: string, now = new Date()) {
    const thisMonth = colomboDate(now).slice(0, 7);
    const [y, m] = thisMonth.split('-').map(Number);
    const firstMonth = new Date(Date.UTC(y!, m! - 1 - (MONTHS_BACK - 1), 1)).toISOString().slice(0, 7);
    const since = colomboRange(`${firstMonth}-01`, `${firstMonth}-01`).gte;

    let rows: { at: Date; status: ShipmentStatus }[];
    if (basis === 'waybill') {
      const firsts = await this.prisma.externalTrackingNumber.groupBy({
        by: ['shipmentId'],
        where: { type: 'AWB', isActive: true, createdAt: { gte: since }, shipment: { status: { not: 'CANCELLED' }, ...REAL_SHIPMENT } },
        _min: { createdAt: true },
      });
      const statusOf = new Map<bigint, ShipmentStatus>();
      for (let i = 0; i < firsts.length; i += 1000) {
        const ids = firsts.slice(i, i + 1000).map((f) => f.shipmentId);
        for (const sh of await this.prisma.shipment.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } })) {
          statusOf.set(sh.id, sh.status);
        }
      }
      rows = firsts.map((f) => ({ at: f._min.createdAt!, status: statusOf.get(f.shipmentId)! })).filter((r) => r.status);
    } else {
      rows = (await this.prisma.shipment.findMany({
        where: { createdAt: { gte: since }, status: { not: 'CANCELLED' }, ...REAL_SHIPMENT }, select: { createdAt: true, status: true },
      })).map((sh) => ({ at: sh.createdAt, status: sh.status }));
    }
    return { basis: basis === 'waybill' ? 'waybill' : 'booked', months: monthlyOutcomes(rows, thisMonth) };
  }

  @Get('analytics/shipments')
  @RequirePermission('report.view')
  async shipments(
    @Query('range') range?: string, @Query('from') fromDay?: string, @Query('to') toDay?: string,
    @Query('basis') basis?: string,
  ) {
    const w = analyticsWindow(range, fromDay, toDay);
    const from = w.gte;
    const end = w.lt ?? new Date();
    const priorFrom = new Date(from.getTime() - w.days * DAY);
    const byWaybill = basis === 'waybill';

    // One row per parcel counted in the period: the moment it counts from, plus
    // what the status and local/international tables need.
    let rows: { at: Date; status: ShipmentStatus; courierServiceId: number | null }[];
    let prior: number;
    if (byWaybill) {
      // A parcel counts once a carrier waybill (AWB) is on it, on the day the
      // first one went on: from the carrier's API or typed in by staff. Cancelled
      // parcels and test shops never count. Asked for by the owner, 2026-12-08.
      const firsts = await this.prisma.externalTrackingNumber.groupBy({
        by: ['shipmentId'],
        where: {
          type: 'AWB', isActive: true, createdAt: { gte: priorFrom, lt: end },
          shipment: { status: { not: 'CANCELLED' }, ...REAL_SHIPMENT },
        },
        _min: { createdAt: true },
      });
      const firstAt = new Map(firsts.map((f) => [f.shipmentId, f._min.createdAt!]));
      const currentIds = firsts.filter((f) => f._min.createdAt! >= from).map((f) => f.shipmentId);
      prior = firsts.length - currentIds.length;
      const ships = currentIds.length === 0 ? [] : await this.prisma.shipment.findMany({
        where: { id: { in: currentIds } }, select: { id: true, status: true, courierServiceId: true },
      });
      rows = ships.map((sh) => ({ at: firstAt.get(sh.id)!, status: sh.status, courierServiceId: sh.courierServiceId }));
    } else {
      const inWindow = { gte: w.gte, ...(w.lt ? { lt: w.lt } : {}) };
      const [ships, priorCount] = await Promise.all([
        this.prisma.shipment.findMany({
          where: { createdAt: inWindow, ...REAL_SHIPMENT }, select: { createdAt: true, status: true, courierServiceId: true },
        }),
        this.prisma.shipment.count({ where: { createdAt: { gte: priorFrom, lt: from }, ...REAL_SHIPMENT } }),
      ]);
      rows = ships.map((sh) => ({ at: sh.createdAt, status: sh.status, courierServiceId: sh.courierServiceId }));
      prior = priorCount;
    }
    const current = rows.length;

    // Where the parcels counted in this period stand now, so the table follows
    // the dates picked above it.
    const statusCount = new Map<ShipmentStatus, number>();
    for (const r of rows) statusCount.set(r.status, (statusCount.get(r.status) ?? 0) + 1);
    const byStatus = [...statusCount.entries()]
      .sort(([a], [b]) => STATUS_META[a].rank - STATUS_META[b].rank)
      .map(([status, count]) => ({ status, _count: count }));

    const services = await this.prisma.courierService.findMany({ select: { id: true, scope: true } });
    const scopeOf = new Map(services.map((s) => [s.id, s.scope]));
    let local = 0, intl = 0;
    for (const r of rows) {
      if (scopeOf.get(r.courierServiceId ?? -1) === 'INTERNATIONAL') intl += 1; else local += 1;
    }

    // Bucketed on the Colombo calendar day, not the UTC one. Sri Lanka is
    // UTC+05:30, so everything booked between midnight and 05:30 local falls
    // on the previous UTC date — which is the busiest part of a counter's
    // morning, silently attributed to yesterday.
    const buckets = new Map<string, number>();
    for (const r of rows) {
      const k = colomboDayKey(r.at);
      buckets.set(k, (buckets.get(k) ?? 0) + 1);
    }
    // Zero-fill so the chart and sparkline show the whole range, not just the
    // days that happened to have a parcel.
    for (const k of colomboDays(w.firstDay, w.lastDay)) {
      if (!buckets.has(k)) buckets.set(k, 0);
    }

    return {
      range: w.custom ? 'custom' : range ?? '30d',
      from: w.firstDay, to: w.lastDay, days: w.days, basis: byWaybill ? 'waybill' : 'booked',
      total: current,
      // Growth against the immediately preceding window of the same length, so
      // "30 days" is compared to the 30 days before it rather than to all time.
      growth_pct: prior > 0 ? Math.round(((current - prior) / prior) * 100) : null,
      prior_period: prior,
      series: [...buckets.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([period, count]) => ({ period, count })),
      by_status: byStatus.map((s) => ({
        status: s.status, label: STATUS_META[s.status as ShipmentStatus].label, count: s._count,
      })),
      split: { local, international: intl },
    };
  }

  // ── Delivery performance ────────────────────────────────────────────────

  @Get('analytics/performance')
  @RequirePermission('report.view')
  async performance(@Query('range') range?: string) {
    const from = new Date(Date.now() - daysOf(range) * DAY);
    const [delivered, failed, returned, total, times] = await Promise.all([
      this.prisma.shipment.count({ where: { createdAt: { gte: from }, status: 'DELIVERED', ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: { createdAt: { gte: from }, status: { in: ['FAILED', 'DELIVERY_ATTEMPTED'] }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: { createdAt: { gte: from }, status: { in: ['RETURNED', 'RETURNING'] }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: { createdAt: { gte: from }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.findMany({
        where: { deliveredAt: { not: null }, pickedUpAt: { not: null }, createdAt: { gte: from }, ...REAL_SHIPMENT },
        select: { pickedUpAt: true, deliveredAt: true, courierId: true },
      }),
    ]);

    const hours = times.map((t) => (t.deliveredAt!.getTime() - t.pickedUpAt!.getTime()) / 3_600_000);
    const avg = hours.length ? hours.reduce((a, b) => a + b, 0) / hours.length : null;
    const sorted = [...hours].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : null;

    return {
      range: range ?? '30d',
      total,
      delivered, failed, returned,
      // Percentages of a small base are misleading, so the base is always
      // returned alongside them.
      success_rate: total > 0 ? Math.round((delivered / total) * 100) : null,
      failure_rate: total > 0 ? Math.round((failed / total) * 100) : null,
      return_rate: total > 0 ? Math.round((returned / total) * 100) : null,
      avg_delivery_hours: avg != null ? Math.round(avg * 10) / 10 : null,
      median_delivery_hours: median != null ? Math.round(median * 10) / 10 : null,
      sample_size: hours.length,
    };
  }

  // ── Seller analytics ────────────────────────────────────────────────────

  @Get('analytics/sellers')
  @RequirePermission('report.view')
  async sellers(@CurrentUser() p: Principal, @Query('range') range?: string) {
    const from = new Date(Date.now() - daysOf(range) * DAY);
    const [sellers, lastOrders] = await Promise.all([
      this.prisma.seller.findMany({
        where: { status: 'APPROVED', ...REAL_SELLER },
        select: { id: true, businessName: true, ownerName: true, phone: true, email: true, createdAt: true },
      }),
      // Last confirmed order ever, so the "no orders" export shows how long a
      // merchant has gone quiet, not just that the window was empty.
      this.prisma.order.groupBy({
        by: ['sellerId'], where: { status: { not: 'DRAFT' } }, _max: { createdAt: true },
      }),
    ]);
    const lastOrderOf = new Map(lastOrders.map((o) => [o.sellerId, o._max.createdAt]));
    // Phone and email are seller.read data; report.view alone gets the numbers.
    const contacts = holdsPermission(p, 'seller.read').allowed;

    const rows = await Promise.all(sellers.map(async (s) => {
      const [shipments, delivered, failed, revenue, cod] = await Promise.all([
        this.prisma.shipment.count({ where: { order: { sellerId: s.id }, createdAt: { gte: from } } }),
        this.prisma.shipment.count({ where: { order: { sellerId: s.id }, status: 'DELIVERED', createdAt: { gte: from } } }),
        this.prisma.shipment.count({ where: { order: { sellerId: s.id }, status: { in: ['FAILED', 'RETURNED'] }, createdAt: { gte: from } } }),
        platformRevenue(this.prisma, { shipment: { order: { sellerId: s.id, createdAt: { gte: from } } } }),
        this.prisma.codTransaction.aggregate({
          where: { sellerId: s.id, createdAt: { gte: from } }, _sum: { expectedMinor: true },
        }),
      ]);
      return {
        seller_id: s.id, seller: s.businessName,
        ...(contacts ? { owner: s.ownerName, phone: s.phone, email: s.email } : {}),
        joined_at: s.createdAt.toISOString(),
        last_order_at: lastOrderOf.get(s.id)?.toISOString() ?? null,
        shipments, delivered, failed,
        success_rate: delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : null,
        platform_revenue_minor: revenue.toString(),
        cod_volume_minor: (cod._sum.expectedMinor ?? 0n).toString(),
      };
    }));

    return {
      range: range ?? '30d',
      sellers: rows.sort((a, b) => b.shipments - a.shipments),
    };
  }

  // ── Carrier analytics ───────────────────────────────────────────────────

  @Get('analytics/carriers')
  @RequirePermission('report.view')
  async carriers(@Query('range') range?: string) {
    const from = new Date(Date.now() - daysOf(range) * DAY);
    const couriers = await this.prisma.courier.findMany({
      where: { archivedAt: null }, select: { id: true, name: true, integrationType: true },
    });

    const rows = await Promise.all(couriers.map(async (c) => {
      const [shipments, delivered, failed, cost, times, apiFails] = await Promise.all([
        this.prisma.shipment.count({ where: { courierId: c.id, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
        this.prisma.shipment.count({ where: { courierId: c.id, status: 'DELIVERED', createdAt: { gte: from }, ...REAL_SHIPMENT } }),
        this.prisma.shipment.count({ where: { courierId: c.id, status: { in: ['FAILED', 'RETURNED'] }, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
        this.prisma.chargeLine.aggregate({
          where: { payee: 'COURIER', shipment: { courierId: c.id, ...REAL_SHIPMENT }, createdAt: { gte: from } },
          _sum: { amountMinor: true },
        }),
        this.prisma.shipment.findMany({
          where: { courierId: c.id, deliveredAt: { not: null }, pickedUpAt: { not: null }, createdAt: { gte: from }, ...REAL_SHIPMENT },
          select: { pickedUpAt: true, deliveredAt: true },
        }),
        this.prisma.courierApiLog.count({ where: { courierId: c.id, success: false, at: { gte: from } } }),
      ]);
      const hrs = times.map((t) => (t.deliveredAt!.getTime() - t.pickedUpAt!.getTime()) / 3_600_000);
      return {
        courier_id: c.id, courier: c.name, integration_type: c.integrationType,
        shipments, delivered, failed,
        success_rate: delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : null,
        cost_minor: (cost._sum.amountMinor ?? 0n).toString(),
        avg_delivery_hours: hrs.length ? Math.round((hrs.reduce((a, b) => a + b, 0) / hrs.length) * 10) / 10 : null,
        api_failures: apiFails,
      };
    }));
    return { range: range ?? '30d', carriers: rows.sort((a, b) => b.shipments - a.shipments) };
  }

  // ── Recipients (who parcels are delivered to) ───────────────────────────

  @Get('recipients')
  @RequirePermission('recipient.read')
  async recipients(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    const term = searchTerm(query.q);
    if (term) {
      where.OR = [
        { phone: { contains: term } },
        { name: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
      ];
    }
    // A recipient only ever sent parcels by test shops is test data too; one
    // with no orders yet (or any real one) stays.
    const ro = realOnly(query);
    if (ro) where.NOT = { AND: [{ orders: { some: {} } }, { orders: { every: { seller: { isTest: true } } } }] };
    const real = ro ? REAL_ORDER : {};
    const days = dayRange(query); // date added
    if (days) where.createdAt = days;
    const [rows, total] = await Promise.all([
      this.prisma.recipient.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: { _count: { select: { orders: ro ? { where: REAL_ORDER } : true, addresses: true } } },
      }),
      this.prisma.recipient.count({ where }),
    ]);

    const enriched = await Promise.all(rows.map(async (c) => {
      const [delivered, active, returned] = await Promise.all([
        this.prisma.shipment.count({ where: { order: { recipientId: c.id, ...real }, status: 'DELIVERED' } }),
        this.prisma.shipment.count({ where: { order: { recipientId: c.id, ...real }, status: { notIn: ['DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED'] } } }),
        this.prisma.shipment.count({ where: { order: { recipientId: c.id, ...real }, status: { in: ['RETURNED', 'RETURNING'] } } }),
      ]);
      return {
        id: c.id.toString(), name: c.name, phone: c.phone, email: c.email,
        is_registered: c.isRegistered, blocked: c.blockedAt != null,
        orders: c._count.orders, addresses: c._count.addresses,
        delivered, active, returned, created_at: c.createdAt,
      };
    }));
    return paged(enriched, total, page, perPage);
  }

  @Get('recipients/:id')
  @RequirePermission('recipient.read')
  async recipient(@Param('id') id: string) {
    const c = await this.prisma.recipient.findUnique({
      where: { id: BigInt(id) },
      include: {
        addresses: { include: { city: { select: { name: true } } } },
        orders: {
          orderBy: { createdAt: 'desc' }, take: 50,
          include: {
            seller: { select: { businessName: true } },
            shipments: {
              include: { trackingNumber: { select: { number: true } }, courier: { select: { name: true } } },
            },
          },
        },
      },
    });
    if (!c) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Recipient not found' });

    return {
      id: c.id.toString(), name: c.name, phone: c.phone, email: c.email,
      is_registered: c.isRegistered, blocked: c.blockedAt != null, created_at: c.createdAt,
      addresses: c.addresses.map((a) => ({
        id: a.id.toString(),
        line: [a.line1, a.line2, a.cityName, a.postalCode].filter(Boolean).join(', '),
        city: a.city?.name ?? a.cityName, is_default: a.isDefault,
      })),
      shipments: c.orders.flatMap((o) => o.shipments.map((s) => ({
        tracking_number: s.trackingNumber?.number,
        seller: o.seller.businessName, courier: s.courier?.name ?? null,
        status: s.status, status_label: STATUS_META[s.status as ShipmentStatus].label,
        cod_minor: s.codAmountMinor.toString(), created_at: s.createdAt,
      }))),
    };
  }

  // ── Support tickets ─────────────────────────────────────────────────────

  @Get('tickets')
  @RequirePermission('ticket.manage')
  async tickets(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.category) where.category = query.category;
    if (query.priority) where.priority = query.priority;
    const term = searchTerm(query.q);
    if (term) {
      where.OR = [
        { reference: { contains: term, mode: 'insensitive' } },
        { subject: { contains: term, mode: 'insensitive' } },
      ];
    }
    const [rows, total, summary] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where, skip, take,
        // Urgent first, then oldest — an urgent ticket from this morning should
        // not sit behind an urgent ticket raised a minute ago.
        orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      }),
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.groupBy({ by: ['status'], _count: true }),
    ]);

    const assignees = await this.prisma.user.findMany({
      where: { id: { in: rows.map((r) => r.assignedToUserId).filter((x): x is bigint => x != null) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(assignees.map((a) => [a.id.toString(), a.name]));

    return {
      ...paged(rows.map((t) => ({
        id: t.id.toString(), reference: t.reference, category: t.category,
        priority: t.priority, status: t.status, subject: t.subject,
        contact: t.contactName ?? t.contactPhone ?? t.contactEmail,
        assigned_to: t.assignedToUserId ? nameOf.get(t.assignedToUserId.toString()) ?? null : null,
        shipment_id: t.shipmentId?.toString() ?? null,
        // Age is the operative number on a support queue, not creation date.
        age_hours: Math.round((Date.now() - t.createdAt.getTime()) / 3_600_000),
        created_at: t.createdAt, resolved_at: t.resolvedAt,
      })), total, page, perPage),
      summary: summary.map((s) => ({ status: s.status, count: s._count })),
    };
  }

  @Post('tickets')
  @RequirePermission('ticket.manage')
  async createTicket(@Body() dto: TicketDto, @CurrentUser() p: Principal) {
    let shipmentId: bigint | null = null;
    if (dto.trackingNumber) {
      const tn = await this.prisma.trackingNumber.findUnique({
        where: { normalised: dto.trackingNumber.toUpperCase().replace(/[^A-Z0-9]/g, '') },
      });
      shipmentId = tn?.shipmentId ?? null;
    }
    const created = await this.prisma.supportTicket.create({
      data: {
        companyId: 1,
        reference: `TKT-tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        category: dto.category as never, priority: (dto.priority ?? 'NORMAL') as never,
        subject: dto.subject.trim(), body: dto.body.trim(),
        contactName: dto.contactName ?? null, contactPhone: dto.contactPhone ?? null,
        shipmentId, raisedByUserId: BigInt(p.userId),
      },
    });
    const ticket = await this.prisma.supportTicket.update({ where: { id: created.id }, data: { reference: `TKT-${new Date().getUTCFullYear()}-${String(created.id).padStart(5, '0')}` } });
    return { id: ticket.id.toString(), reference: ticket.reference };
  }

  @Patch('tickets/:id')
  @RequirePermission('ticket.manage')
  async updateTicket(@Param('id') id: string, @Body() dto: TicketUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.supportTicket.findUnique({ where: { id: BigInt(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ticket not found' });

    const ticket = await this.prisma.supportTicket.update({
      where: { id: BigInt(id) },
      data: {
        status: dto.status as never, priority: dto.priority as never,
        assignedToUserId: dto.assignedToUserId ? BigInt(dto.assignedToUserId) : undefined,
        resolvedAt: dto.status === 'RESOLVED' ? new Date() : undefined,
        // Recorded the first time anyone responds, so first-response time can be
        // measured rather than guessed at from the message list.
        firstResponseAt: before.firstResponseAt ?? (dto.note ? new Date() : undefined),
      },
    });

    if (dto.note) {
      const author = await this.prisma.user.findUnique({ where: { id: BigInt(p.userId) }, select: { name: true } });
      await this.prisma.ticketMessage.create({
        data: {
          ticketId: ticket.id, authorUserId: BigInt(p.userId),
          authorName: author?.name ?? 'Staff', isInternal: dto.isInternal ?? false, body: dto.note,
        },
      });
    }
    return { id: ticket.id.toString(), status: ticket.status, priority: ticket.priority };
  }

  @Get('tickets/:id')
  @RequirePermission('ticket.manage')
  async ticket(@Param('id') id: string) {
    const t = await this.prisma.supportTicket.findUnique({
      where: { id: BigInt(id) }, include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ticket not found' });

    let trackingNumber: string | null = null;
    if (t.shipmentId) {
      const tn = await this.prisma.trackingNumber.findUnique({ where: { shipmentId: t.shipmentId } });
      trackingNumber = tn?.number ?? null;
    }
    return {
      id: t.id.toString(), reference: t.reference, category: t.category,
      priority: t.priority, status: t.status, subject: t.subject, body: t.body,
      contact: { name: t.contactName, phone: t.contactPhone, email: t.contactEmail },
      tracking_number: trackingNumber,
      created_at: t.createdAt, resolved_at: t.resolvedAt,
      messages: t.messages.map((m) => ({
        id: m.id.toString(), author: m.authorName, is_internal: m.isInternal,
        body: m.body, created_at: m.createdAt,
      })),
    };
  }
}
