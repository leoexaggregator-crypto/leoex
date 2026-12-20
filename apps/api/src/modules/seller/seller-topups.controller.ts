import { createHash } from 'node:crypto';
import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Logger, NotFoundException, Param, Post, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthGuard, PermissionGuard, SellerSurfaceGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { bigIntId, minor } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { assertDocumentUpload, MAX_DOCUMENT_BYTES, persistUpload, sendStoredFile, type UploadLike } from '../../common/file-store.js';
import { OrdersService } from '../orders/orders.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { TOPUP_METHODS, paidOnProblem, topupSummary, type TopupMethod } from '../settlement/topups.js';
import { WeeklyDueService } from '../settlement/weekly-due.service.js';
import type { Principal } from '../identity/authorization.js';

class TopupDto {
  /** Multipart fields arrive as strings; the amount is minor units (cents). */
  @IsString() @MaxLength(18) amountMinor!: string;
  @IsIn(TOPUP_METHODS as unknown as string[]) method!: TopupMethod;
  @IsOptional() @IsString() @MaxLength(80) reference?: string;
  @IsDateString() paidOn!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export function topupView(t: {
  id: bigint; amountMinor: bigint; currency: string; method: string; reference: string | null; paidOn: Date;
  note: string | null; status: string; approvedMinor: bigint | null; rejectReason: string | null;
  reviewedAt: Date | null; createdAt: Date;
}) {
  return {
    id: t.id.toString(), amount_minor: t.amountMinor.toString(), currency: t.currency,
    method: t.method, reference: t.reference, paid_on: t.paidOn, note: t.note, status: t.status,
    approved_minor: t.approvedMinor?.toString() ?? null, reject_reason: t.rejectReason,
    reviewed_at: t.reviewedAt, submitted_at: t.createdAt,
  };
}

/**
 * "Pay LEOEX" — the seller's top-up screen.
 *
 * Shows what the account owes (the same outstanding the credit limit reads),
 * where to send the money, and every slip already sent. A new slip waits for
 * review; only an approval moves the balance.
 *
 * `settlement.read` gates it because that is who sees the account's money:
 * the owner, not counter staff.
 */
@Controller('v1/seller')
@UseGuards(AuthGuard, SellerSurfaceGuard, PermissionGuard)
export class SellerTopupsController {
  private readonly logger = new Logger(SellerTopupsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly notifications: NotificationsService,
    private readonly weekly: WeeklyDueService,
  ) {}

  private sid(p: Principal): number {
    if (p.sellerId == null) throw new ForbiddenException({ code: 'NOT_A_SELLER_USER', message: 'This endpoint requires a seller account' });
    return p.sellerId;
  }

  @Get('topups')
  @RequirePermission('settlement.read')
  async list(@CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const [account, pending, rows, payTo, weekly] = await Promise.all([
      this.orders.sellerAccount(sellerId),
      this.prisma.sellerTopup.aggregate({ where: { sellerId, status: 'PENDING' }, _sum: { amountMinor: true }, _count: true }),
      this.prisma.sellerTopup.findMany({ where: { sellerId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'topup.payTo' } } }),
      this.weekly.sellerView(sellerId),
    ]);
    const payToText = typeof payTo?.value === 'string' ? payTo.value.trim() : '';
    return {
      ...topupSummary(account, pending._sum.amountMinor ?? 0n),
      pending_count: pending._count,
      pay_to: payToText || null,
      // This Monday's bill and the parcels it is for (see weekly-due.ts).
      weekly,
      methods: TOPUP_METHODS,
      items: rows.map(topupView),
    };
  }

  /**
   * What must be paid by Monday 3:00 PM, the parcels it is for, and the links
   * to the printable report and the spreadsheet. Small enough for the home
   * screen to ask for on every open.
   */
  @Get('weekly-due')
  @RequirePermission('settlement.read')
  weeklyDue(@CurrentUser() p: Principal) {
    return this.weekly.sellerView(this.sid(p));
  }

  @Post('topups')
  @RequirePermission('settlement.read')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  async submit(@CurrentUser() p: Principal, @Body() dto: TopupDto, @UploadedFile() file?: UploadLike) {
    const sellerId = this.sid(p);
    const amount = minor(dto.amountMinor, 'amountMinor');
    if (amount <= 0n) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'Enter the amount you paid' });
    // A single slip for more than Rs 10 million is a typo (an extra zero or
    // two), and would sit in the review queue looking like real money.
    if (amount > 1_000_000_000n) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'That amount is too large — check the figure' });
    const paidOn = new Date(dto.paidOn);
    const problem = paidOnProblem(paidOn);
    if (problem) throw new BadRequestException({ code: 'INVALID_DATE', message: problem });
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a photo of the slip or the PDF receipt' });
    assertDocumentUpload(file);

    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { businessName: true, currency: true, status: true } });
    if (seller.status === 'DISABLED') throw new ForbiddenException({ code: 'SELLER_NOT_ACTIVE', message: 'This account has been closed' });

    // The same slip sent twice (a double tap, or a retry on a bad signal)
    // would otherwise sit in the queue twice and could be approved twice.
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const sameFile = await this.prisma.fileObject.findMany({ where: { ownerType: 'SellerTopup', ownerId: BigInt(sellerId), checksum }, select: { id: true } });
    const again = sameFile.length
      ? await this.prisma.sellerTopup.findFirst({ where: { sellerId, status: { in: ['PENDING', 'APPROVED'] }, fileId: { in: sameFile.map((f) => f.id) } }, select: { status: true } })
      : null;
    if (again) {
      throw new ConflictException({
        code: 'DUPLICATE_SLIP',
        message: again.status === 'APPROVED' ? 'This slip was already approved — it has been credited to your account.' : 'You have already sent this slip. It is waiting for LEOEX to check it.',
      });
    }
    const stored = await persistUpload('topups', file);

    const row = await this.prisma.$transaction(async (tx) => {
      const f = await tx.fileObject.create({
        data: {
          companyId: 1, bucket: 'topups', objectKey: stored.objectKey, filename: stored.filename,
          mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum,
          ownerType: 'SellerTopup', ownerId: BigInt(sellerId), isPublic: false, uploadedBy: BigInt(p.userId),
        },
      });
      const t = await tx.sellerTopup.create({
        data: {
          companyId: 1, sellerId, amountMinor: amount, currency: seller.currency, method: dto.method,
          reference: dto.reference?.trim() || null, paidOn, note: dto.note?.trim() || null,
          fileId: f.id, submittedBy: BigInt(p.userId),
        },
      });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
          entityType: 'SellerTopup', entityId: t.id.toString(), action: 'seller_topup.submitted',
          newValue: { amount: amount.toString(), method: dto.method, reference: t.reference, file: stored.filename },
          isSensitive: true,
        },
      });
      return t;
    });

    // Tell the desk there is a slip to look at. Best effort — a failed
    // notification must never lose a payment the seller has already made.
    try {
      const admins = await this.prisma.user.findMany({ where: { companyId: 1, type: 'ADMIN', status: 'ACTIVE' }, select: { id: true } });
      await this.notifications.inApp(admins.map((a) => a.id), 'seller_topup.submitted',
        `Payment slip from ${seller.businessName}`,
        `${seller.businessName} says they paid Rs ${(Number(amount) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2 })}. Check the slip and approve it.`,
        { link: '/admin/seller-payments', topup_id: row.id.toString() });
    } catch (e) { this.logger.warn(`top-up notify: ${(e as Error).message}`); }

    return topupView(row);
  }

  @Get('topups/:id/file')
  @RequirePermission('settlement.read')
  async file(@CurrentUser() p: Principal, @Param('id') id: string, @Res() res: Response) {
    const t = await this.prisma.sellerTopup.findFirst({ where: { id: bigIntId(id), sellerId: this.sid(p) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Payment not found' });
    const file = await this.prisma.fileObject.findUnique({ where: { id: t.fileId } });
    if (!file || !(await sendStoredFile(res, file))) throw new NotFoundException({ code: 'FILE_MISSING', message: 'The slip is no longer available' });
  }

  /** Withdraws a slip sent by mistake. Only while nobody has reviewed it. */
  @Post('topups/:id/cancel')
  @RequirePermission('settlement.read')
  async cancel(@CurrentUser() p: Principal, @Param('id') id: string) {
    const sellerId = this.sid(p);
    const { count } = await this.prisma.sellerTopup.updateMany({
      where: { id: bigIntId(id), sellerId, status: 'PENDING' },
      data: { status: 'CANCELLED', reviewedAt: new Date() },
    });
    if (count === 0) throw new ConflictException({ code: 'NOT_PENDING', message: 'Only a payment that is still waiting for review can be withdrawn' });
    await this.prisma.auditLog.create({
      data: { companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','), entityType: 'SellerTopup', entityId: id, action: 'seller_topup.cancelled' },
    });
    return { id, status: 'CANCELLED' };
  }
}
