import { BadRequestException, Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { REAL_SHIPMENT } from '../../common/test-sellers.js';
import type { Principal } from '../identity/authorization.js';
import { DEFAULT_DEX_SENDER, buildDexRow, fillDexTemplate, loadDexTemplate, matchSender, type DexBulkParcel } from './dex-bulk-excel.js';

class DexExcelQuery {
  /** Comma-separated tracking numbers. Absent = every parcel waiting for DEX. */
  @IsOptional() @IsString() @MaxLength(8000) numbers?: string;
  @IsOptional() @IsString() @MaxLength(120) sender?: string;
}

/** The most parcels in one file. The OMS template itself stops at row 5001. */
const MAX_ROWS = 1000;

/**
 * The manual queue's DEX parcels as DEX's own bulk-import Excel.
 *
 * While the EPIS API cannot fetch labels, DEX parcels are created in their
 * OMS by hand so the OMS prints the sticker. Typing them one by one is the
 * slow part; this fills DEX's template so the whole queue is one upload.
 * Read-only: nothing is booked or closed here — the AWBs DEX gives back are
 * still recorded with "Booked" on the queue.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminDexExcelController {
  constructor(private readonly prisma: PrismaService) {}

  private async parcels(numbers: string[] | null): Promise<(DexBulkParcel & { destination: string })[]> {
    const tasks = await this.prisma.manualBookingTask.findMany({
      where: {
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        courier: { slug: 'daraz-express' },
        // Test shops' parcels never go to a real carrier, and a parcel that
        // has moved on (cancelled, already delivered by hand) has no business
        // being created at DEX now.
        shipment: {
          ...REAL_SHIPMENT,
          status: { in: ['CREATED', 'CONFIRMED'] },
          ...(numbers ? { trackingNumber: { number: { in: numbers } } } : {}),
        },
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_ROWS,
      include: {
        shipment: {
          select: {
            weightGrams: true, lengthCm: true, widthCm: true, heightCm: true, pieces: true, parcelType: true,
            codAmountMinor: true, declaredValueMinor: true,
            trackingNumber: { select: { number: true } },
            destAddress: { select: { line1: true, line2: true, cityName: true, district: true, contactName: true, contactPhone: true } },
            order: { select: { notes: true, seller: { select: { businessName: true } }, recipient: { select: { name: true, phone: true } } } },
          },
        },
      },
    });
    return tasks.filter((t) => t.shipment.trackingNumber).map(({ shipment: s }) => ({
      trackingNumber: s.trackingNumber!.number,
      sellerName: s.order.seller.businessName,
      recipientName: s.destAddress.contactName ?? s.order.recipient.name ?? '',
      phone: s.destAddress.contactPhone ?? s.order.recipient.phone,
      line1: s.destAddress.line1,
      line2: s.destAddress.line2,
      cityName: s.destAddress.cityName,
      district: s.destAddress.district,
      weightGrams: s.weightGrams,
      lengthCm: s.lengthCm, widthCm: s.widthCm, heightCm: s.heightCm,
      pieces: s.pieces,
      codMinor: s.codAmountMinor,
      declaredMinor: s.declaredValueMinor,
      parcelType: s.parcelType,
      notes: s.order.notes?.replace(/^\[Booked by platform staff\]\s*/, '') || null,
      destination: [s.destAddress.cityName, s.destAddress.district].filter(Boolean).join(', '),
    }));
  }

  private async build(q: DexExcelQuery) {
    const template = await loadDexTemplate();
    const sender = matchSender(template, q.sender?.trim() || DEFAULT_DEX_SENDER);
    if (!sender) {
      throw new BadRequestException({
        code: 'UNKNOWN_SENDER',
        message: `"${q.sender ?? DEFAULT_DEX_SENDER}" is not a sender address in the DEX template. Pick one of: ${template.senders.join(', ')}`,
      });
    }
    const numbers = q.numbers ? [...new Set(q.numbers.split(',').map((x) => x.trim()).filter(Boolean))] : null;
    const parcels = await this.parcels(numbers);
    const rows = parcels.map((p) => ({ parcel: p, row: buildDexRow(template, sender, p) }));
    return { template, sender, rows };
  }

  /** What the file would hold, row by row, with what DEX would refuse — shown before downloading. */
  @Get('manual-bookings/dex-excel/preview')
  @RequirePermission('shipment.read')
  async preview(@Query() q: DexExcelQuery) {
    const { template, sender, rows } = await this.build(q);
    return {
      sender,
      senders: template.senders,
      rows: rows.map(({ parcel, row }) => ({
        tracking_number: row.trackingNumber,
        seller: parcel.sellerName,
        recipient: parcel.recipientName,
        destination: parcel.destination,
        district: row.cells[5],
        ward: row.cells[6],
        cod: row.cells[15] === 'Y' ? row.cells[16] : null,
        problems: row.problems,
        blocking: row.blocking,
      })),
    };
  }

  /** The filled template. Rows DEX would refuse are left out and named in `X-Skipped`. */
  @Get('manual-bookings/dex-excel')
  @RequirePermission('shipment.read')
  async download(@Query() q: DexExcelQuery, @CurrentUser() p: Principal, @Res() res: Response) {
    const { template, sender, rows } = await this.build(q);
    const good = rows.filter((r) => !r.row.blocking);
    if (good.length === 0) {
      throw new BadRequestException({ code: 'NOTHING_TO_EXPORT', message: 'No DEX parcel in the queue is ready — fix the problems shown first' });
    }
    const file = fillDexTemplate(template, good.map((r) => r.row.cells));
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), entityType: 'ManualBookingTask', entityId: 'dex-excel',
        action: 'manual_booking.dex_excel_exported',
        newValue: { sender, parcels: good.map((r) => r.row.trackingNumber), skipped: rows.filter((r) => r.row.blocking).map((r) => r.row.trackingNumber) },
      },
    });
    const stamp = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Length', String(file.length));
    res.setHeader('Content-Disposition', `attachment; filename="DEX_Bulk_Orders_${stamp}.xlsx"`);
    res.setHeader('X-Skipped', rows.filter((r) => r.row.blocking).map((r) => r.row.trackingNumber).join(','));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(file);
  }
}
