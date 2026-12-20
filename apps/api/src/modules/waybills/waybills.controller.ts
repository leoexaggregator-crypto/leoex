import {
  BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Query, Res,
  UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { objectStream, type UploadLike } from '../../common/file-store.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import type { Principal } from '../identity/authorization.js';
import { MAX_WAYBILL_BYTES, WaybillsService, type WaybillUploadResult } from './waybills.service.js';

class ListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
}

class ClearWaybillsDto {
  /** Literally `CLEAR`. An irreversible admin action is never one click away. */
  @IsString() @MaxLength(10) confirm!: string;
  /** ISO instant. Only waybills filed before it are removed. */
  @IsOptional() @IsString() @MaxLength(40) before?: string;
}

class UploadQuery {
  /**
   * Files the carrier issued without a text layer have nothing to match on.
   * Naming the parcel here is the way out, and it only applies to a single
   * page — a bulk print has to carry its own order numbers.
   */
  @IsOptional() @IsString() @MaxLength(40) tracking_number?: string;
}

/**
 * Taking carrier waybills in.
 *
 * A Daraz waybill arrives as a PDF, either one per parcel or fifty in one
 * bulk print. Staff drop them here; each page is read, matched to the parcel
 * whose order number it carries, split out, and filed. The waybill number on
 * the page is recorded against the shipment through the same path the manual
 * "record AWB" screen uses, which is what lifts the seller's label gate — so
 * uploading the PDF replaces the job of reading a number off a screen and
 * typing it in fifty times.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminWaybillsController {
  constructor(
    private readonly waybills: WaybillsService,
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
  ) {}

  @Post('waybills')
  @RequirePermission('shipment.assign_awb')
  @UseInterceptors(FilesInterceptor('files', 40, { limits: { fileSize: MAX_WAYBILL_BYTES, files: 40 } }))
  async upload(
    @CurrentUser() actor: Principal,
    @UploadedFiles() files: UploadLike[] | undefined,
    @Query() query: UploadQuery,
  ): Promise<{ files: WaybillUploadResult[]; stored: number; unmatched: number }> {
    if (!files?.length) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach at least one waybill PDF' });
    const results: WaybillUploadResult[] = [];
    for (const file of files) {
      try {
        results.push(await this.waybills.ingest(file, actor, { trackingNumber: files.length === 1 ? query.tracking_number : undefined }));
      } catch (error) {
        // One unreadable file must not cost the other thirty-nine.
        results.push({
          filename: file.originalname, pages: 0, stored: 0, unmatched: 1,
          results: [{ page: 1, tracking_number: null, awb: null, routing_code: null, status: 'failed', message: (error as Error).message, awb_recorded: false }],
        });
      }
    }
    return {
      files: results,
      stored: results.reduce((n, r) => n + r.stored, 0),
      unmatched: results.reduce((n, r) => n + r.unmatched, 0),
    };
  }

  @Get('waybills')
  @RequirePermission('shipment.read')
  list(@Query() query: ListQuery) {
    return this.waybills.list(query.take ?? 50);
  }

  @Get('shipments/:trackingNumber/waybill')
  @RequirePermission('label.print')
  async file(@Param('trackingNumber') trackingNumber: string, @Res() res: Response) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    await streamWaybill(this.waybills, this.prisma, resolved.shipmentId, resolved.number, res);
  }

  @Delete('shipments/:trackingNumber/waybill')
  @RequirePermission('shipment.assign_awb')
  remove(@CurrentUser() actor: Principal, @Param('trackingNumber') trackingNumber: string) {
    return this.waybills.remove(trackingNumber, actor);
  }

  /**
   * Clears filed waybills in one go.
   *
   * `CLEAR` has to be typed to reach this, the way every other irreversible
   * admin action on this platform is guarded. `before` scopes it to what was
   * filed up to a moment, which is how "the old ones" is said precisely.
   */
  @Post('waybills/clear')
  @RequirePermission('shipment.assign_awb')
  clear(@CurrentUser() actor: Principal, @Body() dto: ClearWaybillsDto) {
    if (dto.confirm !== 'CLEAR') {
      throw new BadRequestException({ code: 'CONFIRM_REQUIRED', message: 'Type CLEAR to remove filed waybills' });
    }
    const before = dto.before ? new Date(dto.before) : undefined;
    if (before && Number.isNaN(before.getTime())) {
      throw new BadRequestException({ code: 'BAD_DATE', message: 'That is not a date' });
    }
    return this.waybills.removeAll(actor, { before });
  }
}

/**
 * Streams the stored page.
 *
 * `attachment` and a sandboxing CSP, exactly as seller documents are served: a
 * PDF can carry script, and this one came from outside. The app fetches the
 * bytes and rasterises them itself rather than handing them to a viewer.
 */
export async function streamWaybill(
  waybills: WaybillsService,
  prisma: PrismaService,
  shipmentId: bigint,
  trackingNumber: string,
  res: Response,
): Promise<void> {
  const row = await waybills.forShipment(shipmentId);
  if (!row) throw new NotFoundException({ code: 'NO_WAYBILL', message: 'No carrier waybill has been uploaded for this parcel yet' });
  const file = await prisma.fileObject.findUnique({ where: { id: row.fileId } });
  const stream = file ? await objectStream(file.objectKey) : null;
  if (!file || !stream) throw new NotFoundException({ code: 'FILE_MISSING', message: 'The waybill file is no longer available' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(file.sizeBytes));
  res.setHeader('Content-Disposition', `attachment; filename="${trackingNumber.replace(/[^\w.-]/g, '_')}-waybill.pdf"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; object-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  stream.pipe(res);
}
