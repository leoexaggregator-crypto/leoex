import { ConflictException, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { canonicalPhone, isSriLankanMobile } from '../../common/phone.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { REMINDER_EVENT, ReceivablesService } from './receivables.service.js';
import { byParcel, noticeUrl, payToSms, type Receivable } from './receivables.js';
import {
  AUTO_REASON_PREFIX, GRACE_MS, GRACE_PREFIX, deadlineText, graceReason, graceUntil, verdict, weekWindow, weeklyDue, type WeeklyDue,
} from './weekly-due.js';

const ENFORCE_KEY = 'finance.weeklyDue.enforce';
const ENFORCE_FROM_KEY = 'finance.weeklyDue.enforceFrom';
const rupees = (minor: bigint) => `Rs ${(Number(minor) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface TickResult {
  readonly reminded: string[]; readonly suspended: string[]; readonly lifted: string[];
  readonly held: { seller: string; why: string }[];
}

/**
 * Runs the Monday 3:00 PM rule.
 *
 * Every few minutes, on one worker: remind the shops that owe (Monday
 * morning), suspend the ones still unpaid at 3:00 PM, and reopen any shop this
 * rule suspended as soon as its bill is cleared. Each step is a conditional
 * write, so a second worker or a retry can never do it twice.
 *
 * The rule does nothing until it is switched on (`finance.weeklyDue.enforce`),
 * and then only for deadlines that fall after the switch — the shops must have
 * been shown the rule before it is used against them.
 */
@Injectable()
export class WeeklyDueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WeeklyDueService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    const every = Number(process.env.WEEKLY_DUE_INTERVAL_MS ?? 5 * 60_000);
    // One worker only (the cluster numbers them), and never under test.
    if (!every || process.env.NODE_ENV === 'test' || (process.env.WORKER_SLOT ?? '0') !== '0') return;
    this.timer = setInterval(() => { void this.tick().catch((e) => this.logger.error(`weekly due pass failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)); }, every);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async state(): Promise<{ enforce: boolean; enforceFrom: Date | null }> {
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: [ENFORCE_KEY, ENFORCE_FROM_KEY] } } });
    const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
    const from = new Date(get(ENFORCE_FROM_KEY));
    const enforce = get(ENFORCE_KEY) === 'true';
    return { enforce, enforceFrom: enforce && !Number.isNaN(from.getTime()) ? from : null };
  }

  /** Switches the rule on or off. On: it applies from the next Monday 3:00 PM that has not passed yet. */
  async setEnforce(on: boolean, actorUserId: bigint, actorRole: string): Promise<{ enforce: boolean; enforceFrom: Date | null }> {
    const now = new Date();
    const put = (key: string, value: string, description: string) => this.prisma.systemSetting.upsert({
      where: { companyId_key: { companyId: 1, key } },
      create: { companyId: 1, key, value, valueType: 'string', description, updatedBy: actorUserId },
      update: { value, updatedBy: actorUserId },
    });
    await this.prisma.$transaction([
      put(ENFORCE_KEY, on ? 'true' : 'false', 'Suspend merchants who have not paid their weekly bill by Monday 3:00 PM'),
      ...(on ? [put(ENFORCE_FROM_KEY, now.toISOString(), 'When the Monday 3:00 PM rule was last switched on')] : []),
      this.prisma.auditLog.create({ data: { companyId: 1, actorUserId, actorRole, entityType: 'SystemSetting', entityId: ENFORCE_KEY, action: on ? 'finance.weekly_due.enabled' : 'finance.weekly_due.disabled', isSensitive: true } }),
    ]);
    return this.state();
  }

  /** The Monday the rule will next act on, given when it was switched on. */
  nextEnforcedDeadline(enforceFrom: Date | null, now = new Date()): Date | null {
    if (!enforceFrom) return null;
    const w = weekWindow(now);
    return w.deadline >= enforceFrom && now < w.deadline ? w.deadline : w.nextDeadline;
  }

  due(r: Receivable, now = new Date()): WeeklyDue {
    return weeklyDue(r.ageing, now);
  }

  /** What a shop is shown: this Monday's bill, next Monday's so far, and where to get the report. */
  async sellerView(sellerId: number, now = new Date()) {
    const [r, st, seller] = await Promise.all([
      this.receivables.forSeller(sellerId, now), this.state(),
      this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { status: true, statusReason: true } }),
    ]);
    const d = weeklyDue(r.ageing, now);
    const item = (i: (typeof d.billItems)[number]) => ({ at: i.at, label: i.label, ref: i.ref, open_minor: i.openMinor.toString(), age_days: i.ageDays });
    const url = noticeUrl(sellerId, now);
    return {
      due_minor: d.billMinor.toString(),
      deadline: d.deadline,
      deadline_text: deadlineText(d.deadline),
      late: d.late,
      next_minor: d.nextMinor.toString(),
      next_deadline: d.nextDeadline,
      next_deadline_text: deadlineText(d.nextDeadline),
      pending_slips_minor: r.pendingSlips.amountMinor.toString(),
      // Whether missing the deadline suspends the account — said plainly, so nobody is surprised.
      enforced: st.enforce,
      suspended_for_payment: seller.status === 'SUSPENDED' && (seller.statusReason ?? '').startsWith(AUTO_REASON_PREFIX),
      ...graceView(seller.status === 'APPROVED' ? seller.statusReason : null, now),
      report_url: url,
      csv_url: `${url}/orders.csv`,
      items: byParcel(d.billItems).map(item),
      next_items: byParcel(d.nextItems).map(item),
    };
  }

  /** One pass of the rule. Safe to call at any time and from more than one place. */
  async tick(now = new Date()): Promise<TickResult> {
    const out: TickResult = { reminded: [], suspended: [], lifted: [], held: [] };
    if (this.busy) return out;
    this.busy = true;
    try {
      const { enforceFrom } = await this.state();
      const window = weekWindow(now);

      // Shops this rule suspended: reopened the moment their bill is clear —
      // also while the rule is off, so switching it off strands nobody.
      const ours = await this.prisma.seller.findMany({ where: { status: 'SUSPENDED', statusReason: { startsWith: AUTO_REASON_PREFIX }, deletedAt: null }, select: { id: true } });
      for (const s of ours) {
        const r = await this.receivables.forSeller(s.id, now);
        const v = verdict({ status: 'SUSPENDED', statusReason: AUTO_REASON_PREFIX, due: weeklyDue(r.ageing, now), pendingSlipsMinor: r.pendingSlips.amountMinor, ties: r.ties, lastReminderAt: r.lastReminderAt }, now, enforceFrom);
        if (v.action === 'LIFT' && await this.lift(r)) out.lifted.push(r.sellerName);
      }

      // A day's grace that has ended is wiped from a shop that paid or was let
      // off; one still owing is suspended below, which overwrites it anyway.
      const graced = await this.prisma.seller.findMany({ where: { status: 'APPROVED', statusReason: { startsWith: GRACE_PREFIX }, deletedAt: null }, select: { id: true, statusReason: true } });
      for (const s of graced) {
        const until = graceUntil(s.statusReason);
        if (until && now < until) continue;
        const r = await this.receivables.forSeller(s.id, now);
        if (weeklyDue(r.ageing, now).billMinor === 0n || !enforceFrom) {
          await this.prisma.seller.updateMany({ where: { id: s.id, status: 'APPROVED', statusReason: s.statusReason }, data: { statusReason: null } });
        }
      }

      if (!enforceFrom || window.deadline < enforceFrom) return out;

      const sellers = await this.prisma.seller.findMany({ where: { status: 'APPROVED', ...REAL_SELLER }, select: { id: true, statusReason: true }, orderBy: { id: 'asc' }, take: 5000 });
      const reasons = new Map(sellers.map((s) => [s.id, s.statusReason]));
      for (let i = 0; i < sellers.length; i += 8) {
        const batch = await Promise.all(sellers.slice(i, i + 8).map((s) => this.receivables.forSeller(s.id, now)));
        for (const r of batch) {
          const due = weeklyDue(r.ageing, now);
          const v = verdict({ status: 'APPROVED', statusReason: reasons.get(r.sellerId) ?? null, due, pendingSlipsMinor: r.pendingSlips.amountMinor, ties: r.ties, lastReminderAt: r.lastReminderAt }, now, enforceFrom);
          if (v.action === 'REMIND') { if (await this.remind(r, due)) out.reminded.push(r.sellerName); }
          else if (v.action === 'SUSPEND') { if (await this.suspend(r, due)) out.suspended.push(r.sellerName); }
          else if (v.action === 'HOLD') out.held.push({ seller: r.sellerName, why: v.why });
        }
      }
      if (out.reminded.length || out.suspended.length || out.lifted.length) {
        this.logger.log(`weekly due: ${out.reminded.length} reminded, ${out.suspended.length} suspended, ${out.lifted.length} reopened, ${out.held.length} held`);
      }
      return out;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Reopens a shop this rule suspended for one day. Finance's call — the
   * money is on its way, the owner asked, a slip is coming. The rule leaves the
   * shop alone until the day is up, then suspends it again if the bill is
   * still open. Only this rule's own suspensions: one a person placed is lifted
   * from the merchant's page, with a reason.
   */
  async grace(sellerId: number, actorUserId: bigint, actorRole: string, now = new Date()): Promise<{ seller_id: number; until: Date; until_text: string; sms_sent: boolean }> {
    const until = new Date(now.getTime() + GRACE_MS);
    const reason = graceReason(until);
    const before = await this.prisma.seller.findUnique({ where: { id: sellerId }, select: { statusReason: true } });
    const moved = await this.prisma.seller.updateMany({
      where: { id: sellerId, status: 'SUSPENDED', statusReason: { startsWith: AUTO_REASON_PREFIX }, deletedAt: null },
      data: { status: 'APPROVED', statusReason: reason },
    });
    if (moved.count !== 1) throw new ConflictException({ code: 'NOT_SUSPENDED_FOR_PAYMENT', message: 'This merchant is not suspended for a missed weekly payment' });
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId, actorRole, entityType: 'Seller', entityId: String(sellerId), action: 'seller.approved',
        oldValue: { status: 'SUSPENDED', reason: before?.statusReason ?? null }, newValue: { status: 'APPROVED', rule: 'weekly_due_grace', until: until.toISOString() } as never, isSensitive: true,
      },
    });
    const r = await this.receivables.forSeller(sellerId, now);
    const due = weeklyDue(r.ageing, now).billMinor;
    const sent = await this.tell(r, 'finance.weekly_due_grace',
      `LEOEX: ${r.sellerName.slice(0, 30)}, your account is open again until ${deadlineText(until)}. ${rupees(due)} is still due — pay and upload the slip before then, or bookings pause again.${await this.payTo()}`,
      { title: 'Account open for one day', body: `You can book until ${deadlineText(until)}. Pay ${rupees(due)} and upload the slip before then.` },
      { seller_id: sellerId, due_minor: due.toString(), until: until.toISOString() });
    return { seller_id: sellerId, until, until_text: deadlineText(until), sms_sent: sent };
  }

  /** Called the moment a payment is booked, so a shop that paid is not left waiting for the next pass. */
  async liftIfCleared(sellerId: number, now = new Date()): Promise<boolean> {
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId }, select: { status: true, statusReason: true } });
    if (seller?.status !== 'SUSPENDED' || !(seller.statusReason ?? '').startsWith(AUTO_REASON_PREFIX)) return false;
    const r = await this.receivables.forSeller(sellerId, now);
    return weeklyDue(r.ageing, now).billMinor === 0n ? this.lift(r) : false;
  }

  private mobile(r: Receivable): string | null {
    const phone = canonicalPhone(r.phone ?? '');
    return phone && isSriLankanMobile(phone) ? phone : null;
  }

  private async ownerIds(sellerId: number): Promise<bigint[]> {
    const role = await this.prisma.role.findUnique({ where: { companyId_slug: { companyId: 1, slug: 'seller_owner' } }, select: { id: true } });
    if (!role) return [];
    const rows = await this.prisma.branchStaff.findMany({ where: { isActive: true, roleId: role.id, branch: { sellerId } }, select: { userId: true } });
    return [...new Set(rows.map((x) => x.userId.toString()))].map((x) => BigInt(x));
  }

  private async tell(r: Receivable, event: string, sms: string, push: { title: string; body: string }, payload: Record<string, unknown>): Promise<boolean> {
    const phone = this.mobile(r);
    let sent = false;
    if (phone) sent = (await this.notifications.sms(phone, sms, { event, payload })).ok;
    const ids = await this.ownerIds(r.sellerId);
    if (ids.length) void this.notifications.push(ids, { ...push, url: noticeUrl(r.sellerId) }, { event, payload, app: 'seller' }).catch(() => undefined);
    return sent;
  }

  /** The bank account to pay into, as one SMS line ("" until `topup.payTo` is set). */
  private async payTo(): Promise<string> {
    const row = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'topup.payTo' } } });
    return payToSms(typeof row?.value === 'string' ? row.value : '');
  }

  private async remind(r: Receivable, due: WeeklyDue): Promise<boolean> {
    const payload = { seller_id: r.sellerId, due_minor: due.billMinor.toString(), deadline: due.deadline.toISOString(), by: 'system' };
    return this.tell(r, REMINDER_EVENT,
      `LEOEX: ${r.sellerName.slice(0, 30)}, ${rupees(due.billMinor)} must be paid before 3:00 PM today. Unpaid accounts are suspended.${await this.payTo()} Details: ${noticeUrl(r.sellerId)} Upload the slip in the app.`,
      { title: 'Pay before 3:00 PM today', body: `${rupees(due.billMinor)} is due to LEOEX today. Pay and upload the slip to keep booking.` }, payload);
  }

  private async suspend(r: Receivable, due: WeeklyDue): Promise<boolean> {
    const reason = `${AUTO_REASON_PREFIX}: ${rupees(due.billMinor)} was due ${deadlineText(due.deadline)}`;
    // Conditional: only a shop still approved is suspended, so two passes cannot both act.
    const moved = await this.prisma.seller.updateMany({ where: { id: r.sellerId, status: 'APPROVED' }, data: { status: 'SUSPENDED', statusReason: reason } });
    if (moved.count !== 1) return false;
    await this.prisma.auditLog.create({
      data: { companyId: 1, actorType: 'SYSTEM', entityType: 'Seller', entityId: String(r.sellerId), action: 'seller.suspended', oldValue: { status: 'APPROVED' }, newValue: { status: 'SUSPENDED', reason, due: due.billMinor.toString(), rule: 'weekly_due' } as never, isSensitive: true },
    });
    await this.tell(r, 'finance.weekly_due_suspended',
      `LEOEX: ${r.sellerName.slice(0, 30)}, ${rupees(due.billMinor)} due today 3:00 PM was not received, so new bookings are paused.${await this.payTo()} Pay and upload the slip in the app to reopen. ${noticeUrl(r.sellerId)}`,
      { title: 'Bookings paused — payment not received', body: `${rupees(due.billMinor)} was due at 3:00 PM. Pay and upload the slip to reopen your account.` },
      { seller_id: r.sellerId, due_minor: due.billMinor.toString() });
    return true;
  }

  private async lift(r: Receivable): Promise<boolean> {
    const moved = await this.prisma.seller.updateMany({ where: { id: r.sellerId, status: 'SUSPENDED', statusReason: { startsWith: AUTO_REASON_PREFIX } }, data: { status: 'APPROVED', statusReason: null } });
    if (moved.count !== 1) return false;
    await this.prisma.auditLog.create({
      data: { companyId: 1, actorType: 'SYSTEM', entityType: 'Seller', entityId: String(r.sellerId), action: 'seller.approved', oldValue: { status: 'SUSPENDED' }, newValue: { status: 'APPROVED', rule: 'weekly_due', note: 'weekly bill cleared' } as never, isSensitive: true },
    });
    await this.tell(r, 'finance.weekly_due_reopened',
      `LEOEX: ${r.sellerName.slice(0, 30)}, your payment is received. Your account is open again — you can book parcels now. Thank you.`,
      { title: 'Account open again', body: 'Your payment is received. You can book parcels now.' }, { seller_id: r.sellerId });
    return true;
  }
}

/** The grace a shop is on, if any, for the screens that show it. */
export function graceView(statusReason: string | null, now = new Date()): { grace_until: Date | null; grace_until_text: string | null } {
  const until = graceUntil(statusReason);
  return until && now < until ? { grace_until: until, grace_until_text: deadlineText(until) } : { grace_until: null, grace_until_text: null };
}
