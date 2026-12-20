import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import { AdminService } from '../admin/admin.service.js';
import { deleteObject, persistUpload, sniffMime, type UploadLike } from '../../common/file-store.js';
import type { Principal } from '../identity/authorization.js';
import { extractPage, readWaybillPages, type WaybillPage } from './waybill-pdf.js';
import { rasterisePage } from './waybill-raster.js';
import { paperProfile } from '../labels/print-doc.js';

/**
 * Carrier waybills: taking in the label the carrier drew, and handing it back
 * out unchanged.
 *
 * Daraz Express prints its own waybill and its hub will not act on anything
 * else — the barcode, the routing code and the layout are theirs. The parcel
 * moves because a DEX scanner reads a DEX number, so nothing here re-draws a
 * waybill: the page is stored whole and every surface that prints it
 * rasterises that page.
 *
 * What the text layer gives us is knowledge, not output. It says which of our
 * shipments the page belongs to, which is what makes a fifty-page bulk print
 * land on fifty parcels by itself, and it says the waybill number — which
 * staff used to read off a screen and type in, and which is what holds up the
 * seller's label until someone does.
 */

/** Whatever a Daraz bulk print might be. Fifty waybills is about 9 MB. */
export const MAX_WAYBILL_BYTES = 32 * 1024 * 1024;

export interface WaybillPageResult {
  readonly page: number;
  readonly tracking_number: string | null;
  readonly awb: string | null;
  readonly routing_code: string | null;
  readonly status: 'stored' | 'replaced' | 'unmatched' | 'failed';
  readonly message: string | null;
  /** Whether recording the carrier number also lifted the label's waybill gate. */
  readonly awb_recorded: boolean;
}

export interface WaybillUploadResult {
  readonly filename: string;
  readonly pages: number;
  readonly stored: number;
  readonly unmatched: number;
  readonly results: readonly WaybillPageResult[];
}

@Injectable()
export class WaybillsService {
  private readonly log = new Logger(WaybillsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
    private readonly admin: AdminService,
  ) {}

  /**
   * Reads an uploaded PDF, splits it, and files each page against its parcel.
   *
   * Every page is attempted even when an earlier one fails: a bulk print of
   * fifty waybills where one parcel was cancelled should file forty-nine, and
   * say which one it could not place. Refusing the whole upload because of one
   * page is how a shop ends up printing waybills by hand again.
   */
  async ingest(file: UploadLike, actor: Principal, opts: { trackingNumber?: string } = {}): Promise<WaybillUploadResult> {
    if (!file?.buffer?.length) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a waybill PDF' });
    if (sniffMime(file.buffer) !== 'application/pdf') {
      throw new BadRequestException({ code: 'NOT_A_PDF', message: 'A carrier waybill has to be the PDF the carrier issued' });
    }

    let pages: WaybillPage[];
    try {
      pages = await readWaybillPages(file.buffer);
    } catch (error) {
      throw new BadRequestException({
        code: 'UNREADABLE_PDF',
        message: `That file could not be opened as a PDF: ${(error as Error).message}`,
      });
    }
    if (pages.length === 0) throw new BadRequestException({ code: 'EMPTY_PDF', message: 'That PDF has no pages' });

    // The filename is the fallback matcher, and the only one that works when a
    // carrier ships a waybill with no text layer. Ours are named by our own
    // tracking number, which is exactly what is needed.
    const fromName = stemOf(file.originalname);
    const results: WaybillPageResult[] = [];
    for (const page of pages) {
      results.push(await this.filePage(file, page, actor, {
        fallback: pages.length === 1 ? (opts.trackingNumber?.trim() || fromName) : fromName,
        onlyPage: pages.length === 1,
      }));
    }

    return {
      filename: file.originalname,
      pages: pages.length,
      stored: results.filter((r) => r.status === 'stored' || r.status === 'replaced').length,
      unmatched: results.filter((r) => r.status !== 'stored' && r.status !== 'replaced').length,
      results,
    };
  }

  private async filePage(
    file: UploadLike,
    page: WaybillPage,
    actor: Principal,
    opts: { fallback: string | null; onlyPage: boolean },
  ): Promise<WaybillPageResult> {
    const candidate = page.orderNumber ?? opts.fallback;
    const base = {
      page: page.index + 1,
      tracking_number: candidate,
      awb: page.awb,
      routing_code: page.routingCode,
      awb_recorded: false,
    };
    if (!candidate) {
      return { ...base, status: 'unmatched', message: 'No order number on the page and the filename is not one either' };
    }

    const resolved = await this.tracking.resolve(candidate);
    if (!resolved) {
      return { ...base, tracking_number: candidate, status: 'unmatched', message: `${candidate} is not a parcel on this system` };
    }

    try {
      // A one-page upload needs no splitting, and copying it would lose nothing but time.
      const single = opts.onlyPage ? file.buffer : await extractPage(file.buffer, page.index);
      const shipment = await this.prisma.shipment.findUniqueOrThrow({
        where: { id: resolved.shipmentId },
        select: { id: true, courierId: true, carrierWaybill: { select: { id: true } } },
      });

      const stored = await persistUpload('waybills', {
        buffer: single,
        originalname: `${resolved.number}.pdf`,
        mimetype: 'application/pdf',
        size: single.length,
      });

      // The carrier's QR is read once, here, by rendering the page and
      // decoding the symbol. Printing then never opens the PDF again — and
      // the payload that goes on the strip is the one the carrier encoded,
      // not a reconstruction from the fields beside it.
      const qrText = await readCarrierQr(single);

      const replaced = Boolean(shipment.carrierWaybill);
      await this.prisma.$transaction(async (tx) => {
        const stamped = await tx.fileObject.create({
          data: {
            companyId: 1, bucket: 'waybills', objectKey: stored.objectKey, filename: stored.filename,
            mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum,
            ownerType: 'Shipment', ownerId: shipment.id, isPublic: false, uploadedBy: BigInt(actor.userId),
          },
        });
        const data = {
          courierId: shipment.courierId ?? null,
          fileId: stamped.id,
          awb: page.awb,
          routingCode: page.routingCode,
          isCod: page.isCod,
          widthPt: page.widthPt,
          heightPt: page.heightPt,
          text: page.text.slice(0, 4000),
          qrText,
          fields: page.fields as unknown as Prisma.InputJsonValue,
          sourceName: file.originalname,
          sourcePage: page.index + 1,
          uploadedBy: BigInt(actor.userId),
        };
        // The superseded row is repointed rather than deleted: one waybill per
        // parcel, because two waybills for one parcel is two parcels to a hub.
        await tx.carrierWaybill.upsert({
          where: { shipmentId: shipment.id },
          update: data,
          create: { shipmentId: shipment.id, ...data },
        });
        await tx.auditLog.create({
          data: {
            companyId: 1, actorUserId: BigInt(actor.userId), actorRole: actor.roleSlugs.join(','),
            entityType: 'Shipment', entityId: shipment.id.toString(),
            action: replaced ? 'carrier_waybill.replaced' : 'carrier_waybill.uploaded',
            newValue: { file: file.originalname, page: page.index + 1, awb: page.awb, bytes: single.length },
          },
        });
      });

      // Recording the number is the part that lifts the label's waybill gate,
      // and it is the step that used to be a person reading a screen and
      // typing. It goes through the same path as the manual one, so the clash
      // check, the manual-queue close and the audit trail are the same.
      let awbRecorded = false;
      let note: string | null = null;
      if (page.awb && shipment.courierId) {
        try {
          const outcome = await this.admin.assignAwb(resolved.number, page.awb, actor);
          awbRecorded = outcome.changed !== false;
        } catch (error) {
          // The waybill is filed either way. A number that clashes with another
          // parcel is a real problem, but it is not a reason to lose the page.
          note = `Waybill stored, but the number could not be recorded: ${(error as Error).message}`;
          this.log.warn(`AWB ${page.awb} from ${file.originalname}: ${(error as Error).message}`);
        }
      } else if (page.awb && !shipment.courierId) {
        note = 'Waybill stored. The parcel has no carrier yet, so the number was not recorded against one.';
      }

      return {
        ...base,
        tracking_number: resolved.number,
        status: replaced ? 'replaced' : 'stored',
        message: note,
        awb_recorded: awbRecorded,
      };
    } catch (error) {
      return { ...base, status: 'failed', message: (error as Error).message };
    }
  }

  /** The stored waybill for one shipment, with the file row to stream. */
  async forShipment(shipmentId: bigint) {
    return this.prisma.carrierWaybill.findUnique({
      where: { shipmentId },
      include: { shipment: { select: { trackingNumber: { select: { number: true } } } } },
    });
  }

  async fileOf(waybillFileId: bigint) {
    return this.prisma.fileObject.findUnique({ where: { id: waybillFileId } });
  }

  /**
   * Removes a stored waybill, page and all.
   *
   * The PDF goes with it. Keeping the bytes of a waybill nobody can reach from
   * anywhere would be filling the disk to no end, and the page is not the
   * record — it can be downloaded from the carrier again. What stays is the
   * audit line saying which waybill was removed and by whom.
   *
   * The carrier's number stays recorded against the shipment. It is a separate
   * fact, a label may already be printed carrying it, and forgetting it here
   * would silently close the parcel's route back to the carrier.
   */
  async remove(trackingNumber: string, actor: Principal) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const row = await this.prisma.carrierWaybill.findUnique({ where: { shipmentId: resolved.shipmentId } });
    if (!row) throw new NotFoundException({ code: 'NO_WAYBILL', message: 'No carrier waybill is stored for this parcel' });

    const file = await this.prisma.fileObject.findUnique({ where: { id: row.fileId }, select: { id: true, objectKey: true } });
    await this.prisma.$transaction(async (tx) => {
      await tx.carrierWaybill.delete({ where: { shipmentId: resolved.shipmentId } });
      if (file) await tx.fileObject.delete({ where: { id: file.id } });
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(actor.userId), actorRole: actor.roleSlugs.join(','),
          entityType: 'Shipment', entityId: resolved.shipmentId.toString(),
          action: 'carrier_waybill.removed', oldValue: { awb: row.awb, file: row.sourceName, page: row.sourcePage },
        },
      });
    });
    // After the rows are gone, so a failed unlink leaves an unreachable file
    // rather than a row pointing at nothing.
    if (file) await deleteObject(file.objectKey);
    return { tracking_number: resolved.number, removed: true };
  }

  /**
   * Removes every stored waybill, oldest first.
   *
   * For clearing out a batch that was uploaded against the wrong parcels or
   * belongs to a week that has shipped. `before` limits it to waybills filed
   * up to that moment, which is how "the old ones" is said precisely.
   */
  async removeAll(actor: Principal, opts: { before?: Date } = {}) {
    const rows = await this.prisma.carrierWaybill.findMany({
      where: opts.before ? { createdAt: { lt: opts.before } } : {},
      orderBy: { createdAt: 'asc' },
      include: { shipment: { select: { trackingNumber: { select: { number: true } } } } },
    });
    const removed: string[] = [];
    for (const row of rows) {
      const number = row.shipment.trackingNumber?.number;
      if (!number) continue;
      try { await this.remove(number, actor); removed.push(number); }
      catch (error) { this.log.warn(`Could not remove the waybill on ${number}: ${(error as Error).message}`); }
    }
    return { removed: removed.length, tracking_numbers: removed };
  }

  /** Recently uploaded waybills, newest first — the admin screen's list. */
  async list(take = 50) {
    const rows = await this.prisma.carrierWaybill.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, take)),
      include: {
        courier: { select: { name: true } },
        shipment: {
          select: {
            status: true,
            trackingNumber: { select: { number: true } },
            order: { select: { seller: { select: { businessName: true } }, recipient: { select: { name: true } } } },
          },
        },
      },
    });
    return rows.map((r) => ({
      tracking_number: r.shipment.trackingNumber?.number ?? null,
      awb: r.awb,
      routing_code: r.routingCode,
      is_cod: r.isCod,
      courier: r.courier?.name ?? null,
      seller: r.shipment.order.seller.businessName,
      recipient: r.shipment.order.recipient.name,
      status: r.shipment.status,
      source: r.sourceName,
      page: r.sourcePage,
      uploaded_at: r.createdAt,
    }));
  }
}

/** `LEO-2026-000035.pdf` → `LEO-2026-000035`, and anything else → null. */
function stemOf(name: string): string | null {
  const stem = String(name ?? '').replace(/\.[a-z0-9]+$/i, '').trim();
  return /^[A-Z]{2,6}-\d{4}-\d{4,10}$/i.test(stem) ? stem.toUpperCase() : null;
}

/**
 * What the carrier's own QR says.
 *
 * Rendering a page just to read one symbol looks like a lot of work for one
 * string, and it is the only way to get it: the payload packs the waybill
 * number, the routing code, the COD flag and the address in an order that is
 * the carrier's, and rebuilding it from the fields would put our arrangement
 * of their data on their label. Null when the page has no QR or it will not
 * read — a waybill still files, it just prints without an enlarged copy.
 */
async function readCarrierQr(pdf: Buffer): Promise<string | null> {
  try {
    const page = await rasterisePage(pdf, paperProfile(58).dots);
    return page.qrText;
  } catch {
    return null;
  }
}
