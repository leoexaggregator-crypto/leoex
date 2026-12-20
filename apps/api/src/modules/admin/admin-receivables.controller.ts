import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, Logger, Param, Post, UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsOptional } from 'class-validator';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { intId } from '../../common/validators.js';
import { canonicalPhone, isSriLankanMobile } from '../../common/phone.js';
import { PrismaService } from '../../common/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { REMINDER_EVENT, ReceivablesService } from '../settlement/receivables.service.js';
import {
  noticeHtml, noticeUrl, receivableView, receivablesReportHtml, reminderSms, type Receivable,
} from '../settlement/receivables.js';
import { WeeklyDueService, graceView } from '../settlement/weekly-due.service.js';
import { AUTO_REASON_PREFIX, GRACE_PREFIX, deadlineText, weekWindow, weeklyDue } from '../settlement/weekly-due.js';
import type { Principal } from '../identity/authorization.js';

class RemindDto {
  /** Send again although this shop was reminded in the last day. */
  @IsOptional() @IsBoolean() force?: boolean;
}
class EnforceDto {
  @IsBoolean() on!: boolean;
}
class RemindAllDto {
  /** True (the default): only shops with something older than the payment term. */
  @IsOptional() @IsBoolean() overdueOnly?: boolean;
}

/** A shop is not texted twice inside this window unless the desk insists. */
const REMIND_GAP_MS = 20 * 60 * 60 * 1000;
/** The bulk run leaves a shop alone for this long after any reminder. */
const BULK_GAP_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * The collections desk: who owes us, since when, and the notice they are sent.
 *
 * Reading is `finance.view`. Sending a reminder is `adjustment.approve` — the
 * key the desk that records a shop's payment already holds, so the person who
 * chases the money is the person who books it when it arrives.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminReceivablesController {
  private readonly logger = new Logger(AdminReceivablesController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly notifications: NotificationsService,
    private readonly weekly: WeeklyDueService,
  ) {}

  private async settings() {
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['topup.payTo', 'site.phone', 'site.whatsapp'] } } });
    const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
    return { payTo: get('topup.payTo'), hotline: get('site.phone'), whatsapp: get('site.whatsapp') };
  }

  @Get('finance/receivables')
  @RequirePermission('finance.view')
  async list() {
    const now = new Date();
    const [rows, cfg, sms, rule, autoSuspended] = await Promise.all([
      this.receivables.all(now), this.settings(), this.notifications.smsConfig(), this.weekly.state(),
      this.prisma.seller.findMany({ where: { status: 'SUSPENDED', statusReason: { startsWith: 'Weekly payment not received' }, deletedAt: null }, select: { id: true } }),
    ]);
    const window = weekWindow(now);
    const suspendedIds = new Set(autoSuspended.map((x) => x.id));
    const dues = new Map(rows.map((r) => [r.sellerId, weeklyDue(r.ageing, now)]));
    const next = this.weekly.nextEnforcedDeadline(rule.enforceFrom, now);
    const sum = (pick: (r: Receivable) => bigint) => rows.reduce((a, r) => a + pick(r), 0n).toString();
    return {
      as_at: now,
      term_days: rows[0]?.ageing.termDays ?? await this.receivables.termDays(),
      // Two things that make a reminder useless, said before anyone presses Send.
      pay_to_set: cfg.payTo.trim().length > 0,
      sms_ready: sms.enabled && Boolean(sms.apiToken),
      // The Monday 3:00 PM rule: this week's deadline, whether missing it suspends, and from when.
      week: {
        cutoff: window.cutoff, deadline: window.deadline, deadline_text: deadlineText(window.deadline), deadline_passed: now >= window.deadline,
        next_deadline_text: deadlineText(window.nextDeadline),
        enforce: rule.enforce, enforce_from: rule.enforceFrom,
        next_suspension_text: next ? deadlineText(next) : null,
        bill_minor: [...dues.values()].reduce((a, d) => a + d.billMinor, 0n).toString(),
        merchants_billed: [...dues.values()].filter((d) => d.billMinor > 0n).length,
        next_bill_minor: [...dues.values()].reduce((a, d) => a + d.nextMinor, 0n).toString(),
        suspended: suspendedIds.size,
      },
      summary: {
        merchants: rows.length,
        merchants_overdue: rows.filter((r) => r.ageing.overdueMinor > 0n).length,
        due_minor: sum((r) => r.ageing.dueMinor),
        overdue_minor: sum((r) => r.ageing.overdueMinor),
        current_minor: sum((r) => r.ageing.buckets.current),
        d8to14_minor: sum((r) => r.ageing.buckets.d8to14),
        d15to30_minor: sum((r) => r.ageing.buckets.d15to30),
        over30_minor: sum((r) => r.ageing.buckets.over30),
        // Not payable yet — shown so the desk knows what is coming.
        in_flight_minor: sum((r) => (r.inFlightMinor < 0n ? -r.inFlightMinor : 0n)),
        pending_slips_minor: sum((r) => r.pendingSlips.amountMinor),
      },
      data: rows.map((r) => {
        const d = dues.get(r.sellerId)!;
        return { ...receivableView(r), bill_minor: d.billMinor.toString(), bill_late: d.late, next_bill_minor: d.nextMinor.toString(), auto_suspended: suspendedIds.has(r.sellerId) };
      }),
    };
  }

  /**
   * Switches the Monday 3:00 PM suspension on or off. Suspending merchants is
   * `seller.suspend`; switched on, it applies from the next Monday deadline
   * that has not passed, never to one already gone.
   */
  @Post('finance/weekly-due/enforce')
  @RequirePermission('seller.suspend')
  async enforce(@Body() dto: EnforceDto, @CurrentUser() p: Principal) {
    const st = await this.weekly.setEnforce(dto.on, BigInt(p.userId), p.roleSlugs.join(','));
    const next = this.weekly.nextEnforcedDeadline(st.enforceFrom);
    return { enforce: st.enforce, enforce_from: st.enforceFrom, next_suspension_text: next ? deadlineText(next) : null };
  }

  /** Runs the rule now instead of waiting for the next pass — after approving slips, say. */
  @Post('finance/weekly-due/run')
  @RequirePermission('seller.suspend')
  async runNow() {
    return this.weekly.tick();
  }

  /**
   * Reopens a merchant the Monday rule suspended, for one day. After that the
   * rule suspends it again if the bill is still unpaid. `seller.suspend`, the
   * same key that switches the rule on.
   */
  @Post('finance/weekly-due/:sellerId/grace')
  @RequirePermission('seller.suspend')
  async grace(@Param('sellerId') sellerId: string, @CurrentUser() p: Principal) {
    return this.weekly.grace(intId(sellerId), BigInt(p.userId), p.roleSlugs.join(','));
  }

  /**
   * The finance desk's start page: what is waiting for a decision today, in
   * the order a finance manager works through it. Counts and totals only —
   * each one links to the screen that does the work.
   */
  @Get('finance/desk')
  @RequirePermission('finance.view')
  async desk() {
    const now = new Date();
    const window = weekWindow(now);
    const real = { seller: { isTest: false } } as const;
    const [rows, rule, slips, payouts, notes, codHeld, codPending, suspendedRows, gracedRows] = await Promise.all([
      this.receivables.all(now), this.weekly.state(),
      this.prisma.sellerTopup.aggregate({ where: { status: 'PENDING', ...real }, _sum: { amountMinor: true }, _count: true }),
      this.prisma.settlement.groupBy({ by: ['status'], where: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] }, ...real }, _sum: { netMinor: true }, _count: true }),
      this.prisma.adjustment.count({ where: { approvedBy: null, ...real } }),
      this.prisma.codTransaction.aggregate({ where: { status: { in: ['COLLECTED', 'IN_REMITTANCE'] }, shipment: { order: real } }, _sum: { expectedMinor: true }, _count: true }),
      this.prisma.codTransaction.aggregate({ where: { status: 'PENDING', shipment: { order: real } }, _sum: { expectedMinor: true }, _count: true }),
      this.prisma.seller.findMany({ where: { status: 'SUSPENDED', statusReason: { startsWith: AUTO_REASON_PREFIX }, deletedAt: null }, select: { id: true, businessName: true, statusReason: true, updatedAt: true }, orderBy: { businessName: 'asc' } }),
      this.prisma.seller.findMany({ where: { status: 'APPROVED', statusReason: { startsWith: GRACE_PREFIX }, deletedAt: null }, select: { id: true, businessName: true, statusReason: true }, orderBy: { businessName: 'asc' } }),
    ]);
    const dues = rows.map((r) => weeklyDue(r.ageing, now));
    const billOf = new Map(rows.map((r, i) => [r.sellerId, dues[i]!.billMinor]));
    const suspended = suspendedRows.length;
    const graced = gracedRows.map((s) => ({ s, g: graceView(s.statusReason, now) })).filter((x) => x.g.grace_until);
    const payout = (st: string) => payouts.find((x) => x.status === st);
    return {
      as_at: now,
      week: {
        deadline_text: deadlineText(window.deadline), deadline_passed: now >= window.deadline, next_deadline_text: deadlineText(window.nextDeadline),
        enforce: rule.enforce,
        bill_minor: dues.reduce((a, d) => a + d.billMinor, 0n).toString(),
        merchants_billed: dues.filter((d) => d.billMinor > 0n).length,
        next_bill_minor: dues.reduce((a, d) => a + d.nextMinor, 0n).toString(),
        suspended,
        // Who is shut for not paying, and who finance has let book for a day.
        suspended_sellers: suspendedRows.map((s) => ({ id: s.id, name: s.businessName, reason: s.statusReason, since: s.updatedAt, bill_minor: (billOf.get(s.id) ?? 0n).toString() })),
        grace_sellers: graced.map(({ s, g }) => ({ id: s.id, name: s.businessName, until: g.grace_until, until_text: g.grace_until_text, bill_minor: (billOf.get(s.id) ?? 0n).toString() })),
      },
      receivable: { merchants: rows.length, due_minor: rows.reduce((a, r) => a + r.ageing.dueMinor, 0n).toString() },
      slips: { count: slips._count, amount_minor: (slips._sum.amountMinor ?? 0n).toString() },
      payouts: {
        to_approve: payout('PENDING_APPROVAL')?._count ?? 0, to_approve_minor: (payout('PENDING_APPROVAL')?._sum.netMinor ?? 0n).toString(),
        to_pay: payout('APPROVED')?._count ?? 0, to_pay_minor: (payout('APPROVED')?._sum.netMinor ?? 0n).toString(),
      },
      notes_to_approve: notes,
      cod: {
        with_couriers: codHeld._count, with_couriers_minor: (codHeld._sum.expectedMinor ?? 0n).toString(),
        on_the_way: codPending._count, on_the_way_minor: (codPending._sum.expectedMinor ?? 0n).toString(),
      },
    };
  }

  /** The whole list on paper — declared before `:id` so "print" is never read as a seller. */
  @Get('finance/receivables/print')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async print() {
    const now = new Date();
    return receivablesReportHtml(await this.receivables.all(now), now);
  }

  /** One shop's open items, and the link its reminder carries. */
  @Get('finance/receivables/:sellerId')
  @RequirePermission('finance.view')
  async one(@Param('sellerId') sellerId: string) {
    const r = await this.receivables.forSeller(intId(sellerId));
    return { ...receivableView(r, true), notice_url: noticeUrl(r.sellerId) };
  }

  /** The notice exactly as the shop sees it, for printing or reading out on a call. */
  @Get('finance/receivables/:sellerId/notice')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async notice(@Param('sellerId') sellerId: string) {
    const now = new Date();
    const [r, cfg] = await Promise.all([this.receivables.forSeller(intId(sellerId), now), this.settings()]);
    return noticeHtml(r, { ...cfg, now, enforced: (await this.weekly.state()).enforce });
  }

  @Post('finance/receivables/:sellerId/remind')
  @RequirePermission('adjustment.approve')
  async remind(@Param('sellerId') sellerId: string, @Body() dto: RemindDto, @CurrentUser() p: Principal) {
    await this.assertSmsReady();
    const r = await this.receivables.forSeller(intId(sellerId));
    const refusal = this.refusal(r, dto.force ? 0 : REMIND_GAP_MS);
    if (refusal) throw new (refusal.code === 'REMINDED_RECENTLY' ? ConflictException : BadRequestException)(refusal);
    const result = await this.send(r, p);
    if (!result.sent) throw new BadRequestException({ code: 'SMS_FAILED', message: result.error ?? 'The SMS could not be sent' });
    return result;
  }

  /**
   * Reminds every shop that is late, once. A shop reminded in the last three
   * days, one with a slip waiting to be checked, and one whose statement does
   * not tie are left out and named — a reminder that is wrong costs more
   * goodwill than one that is late.
   */
  @Post('finance/receivables/remind-all')
  @RequirePermission('adjustment.approve')
  async remindAll(@Body() dto: RemindAllDto, @CurrentUser() p: Principal) {
    await this.assertSmsReady();
    const overdueOnly = dto.overdueOnly ?? true;
    const rows = (await this.receivables.all()).filter((r) => (overdueOnly ? r.ageing.overdueMinor > 0n : true)).slice(0, 300);
    const sent: { seller_id: number; seller: string; due_minor: string }[] = [];
    const skipped: { seller_id: number; seller: string; reason: string }[] = [];
    for (const r of rows) {
      const refusal = this.refusal(r, BULK_GAP_MS)
        ?? (r.pendingSlips.count > 0 ? { code: 'SLIP_WAITING', message: `Has ${r.pendingSlips.count} payment slip(s) waiting to be checked — check those first` } : null);
      if (refusal) { skipped.push({ seller_id: r.sellerId, seller: r.sellerName, reason: refusal.message }); continue; }
      const result = await this.send(r, p);
      if (result.sent) sent.push({ seller_id: r.sellerId, seller: r.sellerName, due_minor: r.ageing.dueMinor.toString() });
      else skipped.push({ seller_id: r.sellerId, seller: r.sellerName, reason: result.error ?? 'SMS failed' });
    }
    return { sent, skipped };
  }

  private async assertSmsReady() {
    const cfg = await this.notifications.smsConfig();
    if (!cfg.enabled) throw new BadRequestException({ code: 'SMS_OFF', message: 'SMS sending is switched off in System settings (sms.enabled)' });
    if (!cfg.apiToken) throw new BadRequestException({ code: 'SMS_NO_TOKEN', message: 'The SMS gateway token is not set' });
  }

  /** Why this shop should not be texted right now, or null. */
  private refusal(r: Receivable, gapMs: number): { code: string; message: string } | null {
    if (r.ageing.dueMinor <= 0n) return { code: 'NOTHING_DUE', message: 'Nothing is payable by this merchant right now' };
    if (!r.ties) return { code: 'STATEMENT_DOES_NOT_TIE', message: 'This account does not tie to its statement — run Reconciliation before chasing it' };
    const phone = canonicalPhone(r.phone ?? '');
    if (!phone || !isSriLankanMobile(phone)) return { code: 'NO_MOBILE', message: 'No usable mobile number on this merchant' };
    if (gapMs > 0 && r.lastReminderAt && Date.now() - r.lastReminderAt.getTime() < gapMs) {
      return { code: 'REMINDED_RECENTLY', message: `Already reminded on ${r.lastReminderAt.toISOString().slice(0, 10)}` };
    }
    return null;
  }

  private async send(r: Receivable, p: Principal): Promise<{ sent: boolean; to: string; error: string | null; notice_url: string }> {
    const phone = canonicalPhone(r.phone ?? '')!;
    const url = noticeUrl(r.sellerId);
    const { hotline, payTo } = await this.settings();
    const payload = { seller_id: r.sellerId, due_minor: r.ageing.dueMinor.toString(), overdue_minor: r.ageing.overdueMinor.toString(), by: p.userId.toString() };
    const result = await this.notifications.sms(phone, reminderSms(r, url, hotline, new Date(), payTo), { event: REMINDER_EVENT, payload });
    if (result.ok) {
      // The app as well, for the shops that read it there. Never the reason a reminder fails.
      const owners = await this.prisma.branchStaff.findMany({ where: { isActive: true, branch: { sellerId: r.sellerId } }, select: { userId: true, roleId: true } });
      const ownerRole = await this.prisma.role.findUnique({ where: { companyId_slug: { companyId: 1, slug: 'seller_owner' } }, select: { id: true } });
      const ids = owners.filter((o) => o.roleId === ownerRole?.id).map((o) => o.userId);
      if (ids.length) {
        void this.notifications.push(ids, { title: 'Payment due to LEOEX', body: `Rs ${(Number(r.ageing.dueMinor) / 100).toFixed(2)} is payable. Open Money to see the details and upload your slip.`, url }, { event: REMINDER_EVENT, payload, app: 'seller' })
          .catch((e) => this.logger.warn(`Reminder push for seller ${r.sellerId} failed: ${String((e as Error)?.message ?? e)}`));
      }
      await this.prisma.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','), entityType: 'Seller', entityId: String(r.sellerId),
          action: 'finance.reminder_sent', newValue: { due: payload.due_minor, overdue: payload.overdue_minor, oldest_days: r.ageing.oldestDays } as never,
        },
      });
    }
    return { sent: result.ok, to: phone, error: result.error, notice_url: url };
  }
}
