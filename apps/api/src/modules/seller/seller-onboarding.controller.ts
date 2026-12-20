import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { money } from '@avc/money';
import { AuthGuard, PermissionGuard, SellerSurfaceGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { bigIntId } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { assertDocumentUpload, MAX_DOCUMENT_BYTES, objectStream, persistUpload, type UploadLike } from '../../common/file-store.js';
import { SellerRatesService } from './seller-rates.service.js';
import type { Principal } from '../identity/authorization.js';

export const DOCUMENT_TYPES = ['BUSINESS_REGISTRATION', 'NIC_FRONT', 'NIC_BACK', 'BANK_PROOF', 'ADDRESS_PROOF', 'OTHER'] as const;
/** What a reviewer expects before approving. NIC is the fallback for sole traders without a BR. */
export const REQUIRED_DOCUMENTS: readonly { type: string; label: string; alt?: string }[] = [
  { type: 'BUSINESS_REGISTRATION', label: 'Business registration (BR)', alt: 'NIC_FRONT' },
  { type: 'NIC_FRONT', label: 'Owner NIC — front' },
  { type: 'NIC_BACK', label: 'Owner NIC — back' },
];

class DeviceDto {
  @IsString() @MaxLength(300) token!: string;
  @IsIn(['android', 'ios', 'web']) platform!: string;
  @IsOptional() @IsString() @MaxLength(40) app?: string;
}
class DocumentDto {
  @IsIn(DOCUMENT_TYPES as unknown as string[]) type!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

/**
 * Everything a merchant needs between "applied" and "approved", plus the
 * rate card they are on. Reads are open to every account status; the guard
 * lets uploads and bank details through for pending and rejected sellers so
 * they can fix what is holding them up.
 */
@Controller('v1/seller')
@UseGuards(AuthGuard, SellerSurfaceGuard, PermissionGuard)
export class SellerOnboardingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sellerRates: SellerRatesService,
  ) {}

  private sid(p: Principal): number {
    if (p.sellerId == null) throw new ForbiddenException({ code: 'NOT_A_SELLER_USER', message: 'This endpoint requires a seller account' });
    return p.sellerId;
  }

  // ═══ Onboarding status ══════════════════════════════════════════════════

  @Get('onboarding')
  @RequirePermission('order.read')
  async onboarding(@CurrentUser() p: Principal) {
    const sellerId = this.sid(p);
    const [seller, docs, banks, branches, plan] = await Promise.all([
      this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId } }),
      this.prisma.sellerDocument.findMany({ where: { sellerId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.sellerBankAccount.findMany({ where: { sellerId } }),
      this.prisma.branch.findMany({ where: { sellerId, deletedAt: null }, include: { address: true } }),
      this.prisma.sellerPricing.findFirst({ where: { sellerId }, orderBy: { effectiveFrom: 'desc' }, include: { plan: true } }),
    ]);
    // Latest upload per type is the one that counts; older ones are history.
    const latest = new Map<string, typeof docs[number]>();
    for (const d of docs) if (!latest.has(d.type)) latest.set(d.type, d);

    const documents = REQUIRED_DOCUMENTS.map((req) => {
      const d = latest.get(req.type);
      return { type: req.type, label: req.label, status: d?.status ?? 'MISSING', reject_reason: d?.rejectReason ?? null, uploaded_at: d?.createdAt ?? null };
    });
    const hasIdentity = ['APPROVED', 'PENDING'].includes(latest.get('BUSINESS_REGISTRATION')?.status ?? '')
      || (['APPROVED', 'PENDING'].includes(latest.get('NIC_FRONT')?.status ?? '') && ['APPROVED', 'PENDING'].includes(latest.get('NIC_BACK')?.status ?? ''));

    return {
      status: seller.status,
      reason: seller.statusReason,
      business: seller.businessName,
      applied_at: seller.createdAt,
      approved_at: seller.approvedAt,
      plan: plan?.plan.name ?? null,
      checklist: {
        identity: { done: hasIdentity, hint: 'A business registration, or both sides of the owner NIC' },
        bank: { done: banks.length > 0, verified: banks.some((b) => b.verifiedAt != null), hint: 'Where COD and settlements are paid' },
        pickup_address: { done: branches.some((b) => b.address?.cityId != null), hint: 'At least one branch with a city we can pick up from' },
      },
      documents,
      history: docs.map((d) => ({ id: d.id.toString(), type: d.type, status: d.status, reject_reason: d.rejectReason, uploaded_at: d.createdAt })),
    };
  }

  // ═══ Devices ════════════════════════════════════════════════════════════

  /** Records a push subscription id for this login (the app also sets our user id as the OneSignal external id). */
  @Post('devices')
  @RequirePermission('order.read')
  async registerDevice(@CurrentUser() p: Principal, @Body() dto: DeviceDto) {
    this.sid(p);
    // A subscription id that another account is still using is not taken
    // over: that would route this login's pushes to someone else's phone.
    const existing = await this.prisma.deviceToken.findUnique({ where: { token: dto.token }, select: { userId: true, isActive: true } });
    if (existing && existing.isActive && existing.userId !== BigInt(p.userId)) {
      throw new ConflictException({ code: 'TOKEN_IN_USE', message: 'This device is registered to another account. Sign out of that account first.' });
    }
    const row = await this.prisma.deviceToken.upsert({
      where: { token: dto.token },
      update: { userId: BigInt(p.userId), platform: dto.platform, app: dto.app ?? 'seller', isActive: true, lastSeenAt: new Date() },
      create: { userId: BigInt(p.userId), platform: dto.platform, app: dto.app ?? 'seller', token: dto.token, isActive: true },
    });
    return { id: row.id.toString(), external_id: p.userId.toString() };
  }

  // ═══ Documents ══════════════════════════════════════════════════════════

  @Get('documents')
  // ID cards, business registration and bank letters: the owner's, not the counter's.
  @RequirePermission('wallet.manage')
  async documents(@CurrentUser() p: Principal) {
    const rows = await this.prisma.sellerDocument.findMany({ where: { sellerId: this.sid(p) }, orderBy: { createdAt: 'desc' } });
    return rows.map((d) => ({ id: d.id.toString(), type: d.type, status: d.status, reject_reason: d.rejectReason, uploaded_at: d.createdAt }));
  }

  @Post('documents')
  // ID cards, business registration and bank letters: the owner's, not the counter's.
  @RequirePermission('wallet.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  async upload(@CurrentUser() p: Principal, @Body() dto: DocumentDto, @UploadedFile() file?: UploadLike) {
    const sellerId = this.sid(p);
    assertDocumentUpload(file);
    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { status: true } });
    if (seller.status === 'DISABLED') throw new ForbiddenException({ code: 'SELLER_NOT_ACTIVE', message: 'This account has been closed' });

    const stored = await persistUpload('documents', file);
    const doc = await this.prisma.$transaction(async (tx) => {
      const f = await tx.fileObject.create({
        data: {
          companyId: 1, bucket: 'documents', objectKey: stored.objectKey, filename: stored.filename,
          mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum,
          ownerType: 'Seller', ownerId: BigInt(sellerId), isPublic: false, uploadedBy: BigInt(p.userId),
        },
      });
      const d = await tx.sellerDocument.create({ data: { sellerId, type: dto.type, fileId: f.id, status: 'PENDING' } });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
          entityType: 'SellerDocument', entityId: String(d.id), action: 'seller_document.uploaded',
          newValue: { type: dto.type, filename: stored.filename, bytes: stored.sizeBytes },
        },
      });
      return d;
    });
    return { id: doc.id.toString(), type: doc.type, status: doc.status, uploaded_at: doc.createdAt };
  }

  @Get('documents/:id/file')
  // ID cards, business registration and bank letters: the owner's, not the counter's.
  @RequirePermission('wallet.manage')
  async documentFile(@CurrentUser() p: Principal, @Param('id') id: string, @Res() res: Response) {
    const doc = await this.prisma.sellerDocument.findFirst({ where: { id: bigIntId(id), sellerId: this.sid(p) } });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found' });
    const file = await this.prisma.fileObject.findUnique({ where: { id: doc.fileId } });
    const stream = file ? await objectStream(file.objectKey) : null;
    if (!file || !stream) throw new NotFoundException({ code: 'FILE_MISSING', message: 'The file is no longer available' });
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

  // ═══ My rates ═══════════════════════════════════════════════════════════

  /**
   * The seller's effective rate card: what their customer pays per zone and
   * weight, computed by the same engine that prices a real booking. Every
   * cell is a real quote (representative weight = top of the slab, no COD),
   * so the grid can never disagree with the checkout.
   */
  @Get('rates')
  @RequirePermission('order.read')
  async rates(@CurrentUser() p: Principal) {
    return this.sellerRates.build(this.sid(p));
  }
}
