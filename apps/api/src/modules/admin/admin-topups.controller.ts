import {
  BadRequestException, Body, ConflictException, Controller, Get, Logger, NotFoundException, Param, Post, Query, Res, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { TopupStatus } from '@prisma/client';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, Idempotent, RequirePermission } from '../../common/decorators.js';
import { bigIntId, minor } from '../../common/validators.js';
import { AdminListQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { PrismaService } from '../../common/prisma.service.js';
import { sendStoredFile } from '../../common/file-store.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SELLER_REMITTANCE, adjustmentPosting, collectionNote, type CollectionMethod } from '../settlement/collections.js';
import { approvedAmount, topupReference } from '../settlement/topups.js';
import { topupView } from '../seller/seller-topups.controller.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { WeeklyDueService } from '../settlement/weekly-due.service.js';
import type { Principal } from '../identity/authorization.js';

class ApproveTopupDto {
  /** What actually arrived, in minor units, when it differs from the seller's claim. */
  @IsOptional() @IsString() @MaxLength(18) receivedMinor?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class RejectTopupDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

const STATUSES: readonly TopupStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];
const rupees = (m: bigint) => `Rs ${(Number(m) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The review desk for seller payment slips.
 *
 * Reading is `finance.view`; deciding is `adjustment.approve` — the same key
 * "record cash" uses, because approving a slip *is* recording cash: it writes
 * the identical SELLER_REMITTANCE adjustment and ledger posting, so a top-up
 * shows on the seller's statement, earnings cash-in and the balance check
 * exactly as a counter collection does.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminTopupsController {
  private readonly logger = new Logger(AdminTopupsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly orders: OrdersService,
    private readonly notifications: NotificationsService,
    private readonly weekly: WeeklyDueService,
  ) {}

  @Get('topups')
  @RequirePermission('finance.view')
  async list(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = { companyId: 1 };
    if (query.status && (STATUSES as readonly string[]).includes(query.status)) where.status = query.status;
    if (query.seller_id && /^\d+$/.test(query.seller_id)) where.sellerId = Number(query.seller_id);
    const q = query.q?.trim();
    if (q) where.OR = [{ reference: { contains: q, mode: 'insensitive' } }, { seller: { businessName: { contains: q, mode: 'insensitive' } } }];
    if (realOnly(query)) where.seller = REAL_SELLER;
    const days = dayRange(query); // when the slip was sent
    if (days) where.createdAt = days;

    const [rows, total, pending] = await Promise.all([
      this.prisma.sellerTopup.findMany({
        where, skip, take, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        include: { seller: { select: { id: true, businessName: true, phone: true, currency: true, creditLimitMinor: true } } },
      }),
      this.prisma.sellerTopup.count({ where }),
      this.prisma.sellerTopup.aggregate({ where: { companyId: 1, status: 'PENDING', seller: REAL_SELLER }, _sum: { amountMinor: true }, _count: true }),
    ]);

    // What each seller on a waiting slip owes right now, so the reviewer can
    // see whether the payment matches the debt without opening another page.
    const waiting = [...new Map(rows.filter((r) => r.status === 'PENDING').map((r) => [r.sellerId, r.seller])).values()];
    const owed = new Map(await Promise.all(waiting.map(async (s) => {
      const a = await this.orders.sellerAccount(s.id, s.currency, s.creditLimitMinor);
      return [s.id, a.outstanding.minor] as const;
    })));

    return {
      ...paged(rows.map((r) => ({
        ...topupView(r),
        seller_id: r.sellerId, seller: r.seller.businessName, seller_phone: r.seller.phone,
        // Only a waiting slip needs it; on a decided row it would read as history.
        seller_owes_minor: r.status === 'PENDING' ? owed.get(r.sellerId)?.toString() ?? null : null,
      })), total, page, perPage),
      summary: { pending_count: pending._count, pending_minor: (pending._sum.amountMinor ?? 0n).toString() },
    };
  }

  @Get('topups/:id/file')
  @RequirePermission('finance.view')
  async file(@Param('id') id: string, @Res() res: Response) {
    const t = await this.prisma.sellerTopup.findUnique({ where: { id: bigIntId(id) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Payment not found' });
    const file = await this.prisma.fileObject.findUnique({ where: { id: t.fileId } });
    if (!file || !(await sendStoredFile(res, file))) throw new NotFoundException({ code: 'FILE_MISSING', message: 'The slip is no longer on disk' });
  }

  @Post('topups/:id/approve')
  @RequirePermission('adjustment.approve')
  @Idempotent()
  async approve(@Param('id') id: string, @Body() dto: ApproveTopupDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.sellerTopup.findUnique({ where: { id: bigIntId(id) }, include: { seller: { select: { businessName: true } } } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Payment not found' });
    if (t.status !== 'PENDING') throw new ConflictException({ code: 'NOT_PENDING', message: `This payment is already ${t.status.toLowerCase()}` });

    const received = dto.receivedMinor?.trim() ? minor(dto.receivedMinor, 'receivedMinor') : null;
    // Less than the slip is normal (bank charges); more is never booked on one
    // person's say-so — the seller uploads a slip for the difference instead.
    if (received != null && received > t.amountMinor) {
      throw new BadRequestException({ code: 'MORE_THAN_SLIP', message: `The slip is for ${rupees(t.amountMinor)}. To credit more, ask the seller to upload a slip for the difference.` });
    }
    const amount = approvedAmount(t.amountMinor, received);
    if (amount <= 0n) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'Approve the amount that actually arrived, or reject the slip' });

    // The same bank reference booked twice credits the seller twice. Only a
    // reference long enough to mean something is checked — "1" or "ok" would
    // match half the book.
    const ref = t.reference?.trim();
    if (ref && ref.length >= 4) {
      const dup = await this.prisma.adjustment.findFirst({
        where: { sellerId: t.sellerId, reasonCode: SELLER_REMITTANCE, note: { contains: ref } },
        select: { createdAt: true, amountMinor: true },
      });
      if (dup) {
        throw new ConflictException({
          code: 'DUPLICATE_COLLECTION',
          message: `Reference ${ref} was already credited to ${t.seller.businessName} on ${dup.createdAt.toISOString().slice(0, 10)} (${rupees(dup.amountMinor)}). Check the bank statement — if this is a second payment, reject this slip and record it with its own reference.`,
        });
      }
    }

    const note = [
      collectionNote(t.method as CollectionMethod, topupReference(t.id, t.reference)),
      received != null && received !== t.amountMinor ? `slip said ${rupees(t.amountMinor)}` : null,
      dto.note?.trim() || null,
    ].filter(Boolean).join(' — ');

    const adjustment = await this.prisma.$transaction(async (tx) => {
      // Claimed first, so two reviewers clicking together cannot both book it.
      const claimed = await tx.sellerTopup.updateMany({
        where: { id: t.id, status: 'PENDING' },
        data: { status: 'APPROVED', reviewedBy: BigInt(p.userId), reviewedAt: new Date(), approvedMinor: amount },
      });
      if (claimed.count === 0) throw new ConflictException({ code: 'NOT_PENDING', message: 'Someone else has just reviewed this payment' });
      const row = await tx.adjustment.create({
        data: {
          companyId: 1, sellerId: t.sellerId, amountMinor: amount, currency: t.currency,
          direction: 'CREDIT', reasonCode: SELLER_REMITTANCE, note,
          requestedBy: t.submittedBy, approvedBy: BigInt(p.userId), approvedAt: new Date(),
        },
      });
      await this.ledger.persist(tx, adjustmentPosting(row), BigInt(p.userId));
      await tx.sellerTopup.update({ where: { id: t.id }, data: { adjustmentId: row.id } });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
          entityType: 'SellerTopup', entityId: t.id.toString(), action: 'seller_topup.approved',
          oldValue: { status: 'PENDING', claimed: t.amountMinor.toString() },
          newValue: { status: 'APPROVED', booked: amount.toString(), adjustment: row.id.toString() },
          isSensitive: true,
        },
      });
      return row;
    });

    // A shop the Monday rule suspended is reopened the moment its bill is clear.
    const reopened = await this.weekly.liftIfCleared(t.sellerId).catch(() => false);

    await this.tellSeller(t.sellerId, 'seller_topup.approved', 'Payment received',
      `We have credited ${rupees(amount)} to your LEOEX account${received != null && received !== t.amountMinor ? ` (your slip said ${rupees(t.amountMinor)})` : ''}. Thank you!`);

    return {
      id: t.id.toString(), status: 'APPROVED', approved_minor: amount.toString(), adjustment_id: adjustment.id.toString(),
      reopened,
      balance_minor: (await this.orders.sellerAccount(t.sellerId)).balance.minor.toString(),
    };
  }

  @Post('topups/:id/reject')
  @RequirePermission('adjustment.approve')
  async reject(@Param('id') id: string, @Body() dto: RejectTopupDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.sellerTopup.findUnique({ where: { id: bigIntId(id) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Payment not found' });
    const reason = dto.reason.trim();
    const { count } = await this.prisma.sellerTopup.updateMany({
      where: { id: t.id, status: 'PENDING' },
      data: { status: 'REJECTED', reviewedBy: BigInt(p.userId), reviewedAt: new Date(), rejectReason: reason },
    });
    if (count === 0) throw new ConflictException({ code: 'NOT_PENDING', message: `This payment is already ${t.status.toLowerCase()}` });
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
        entityType: 'SellerTopup', entityId: t.id.toString(), action: 'seller_topup.rejected',
        oldValue: { status: 'PENDING' }, newValue: { status: 'REJECTED', reason }, isSensitive: true,
      },
    });
    await this.tellSeller(t.sellerId, 'seller_topup.rejected', 'Payment slip not accepted',
      `Your slip for ${rupees(t.amountMinor)} was not accepted: ${reason}. Nothing was credited — send a new slip or contact LEOEX.`);
    return { id: t.id.toString(), status: 'REJECTED' };
  }

  /** The account's owners hear about the decision in the app. Best effort — the decision stands either way. */
  private async tellSeller(sellerId: number, event: string, title: string, body: string): Promise<void> {
    try {
      const owners = await this.prisma.userRole.findMany({ where: { scopeType: 'SELLER', scopeId: BigInt(sellerId) }, select: { userId: true } });
      const ids = [...new Set(owners.map((o) => o.userId.toString()))].map((s) => BigInt(s));
      await this.notifications.inApp(ids, event, title, body, { link: '#/topup' });
      await this.notifications.push(ids, { title, body, data: { link: '#/topup' } }, { event, app: 'seller' });
    } catch (e) { this.logger.warn(`${event} notify seller ${sellerId}: ${(e as Error).message}`); }
  }
}
