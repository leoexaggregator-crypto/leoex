import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { assertDocumentUpload, deleteObject, persistUpload, type UploadLike } from '../../common/file-store.js';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../common/prisma.service.js';

/**
 * Photos on a status — the proof that goes with "Delivered".
 *
 * A carrier's portal shows the photo the rider took at the door; ours showed
 * the sentence and nothing else. These are that photo, attached to the one
 * timeline event it proves, so it sits under the status it belongs to rather
 * than in a loose gallery on the parcel.
 *
 * Stored as `files` rows owned by the tracking event. They are shown to
 * operators, to the shop that owns the parcel, and on the tracking page under
 * the customer-visible status they belong to. The picture itself is reached through a link signed for its parcel, so an
 * `<img>` can load it without a bearer token and nobody can walk the file ids.
 */
const OWNER = 'TrackingEventPhoto';
const BUCKET = 'status-photos';

/** Front, parcel, signature, door — more than that on one status is a mistake. */
export const MAX_STATUS_PHOTOS = 6;

export const STATUS_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

function secret(): string {
  // The same choice the e-bill makes, for the same reason: rotating it turns
  // every link already on a screen into a 404, so it follows the slow secret.
  return process.env.EBILL_SECRET ?? process.env.OTP_PEPPER ?? process.env.JWT_ACCESS_SECRET ?? 'change-me-ebill';
}

function canonical(trackingNumber: string): string {
  return trackingNumber.trim().toUpperCase();
}

export function statusPhotoToken(trackingNumber: string): string {
  return createHmac('sha256', secret()).update(`status-photo:v1:${canonical(trackingNumber)}`).digest('base64url').slice(0, 16);
}

export function statusPhotoTokenMatches(trackingNumber: string, token: string): boolean {
  const want = Buffer.from(statusPhotoToken(trackingNumber));
  const got = Buffer.from(String(token ?? ''));
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Relative, so it follows whichever host the screen was opened on. */
export function statusPhotoPath(trackingNumber: string, fileId: bigint | string): string {
  const tn = canonical(trackingNumber);
  return `/v1/public/status-photo/${encodeURIComponent(tn)}/${statusPhotoToken(tn)}/${fileId}`;
}

export interface StatusPhotoView { id: string; url: string; taken_at: Date }

type Db = Pick<PrismaService, 'fileObject' | 'trackingEvent' | '$transaction'>;

function view(number: string, f: { id: bigint; createdAt: Date }): StatusPhotoView {
  return { id: f.id.toString(), url: statusPhotoPath(number, f.id), taken_at: f.createdAt };
}

/** The photos of a timeline, keyed by the event they were attached to. */
export async function statusPhotosByEvent(db: Pick<Db, 'fileObject'>, number: string, eventIds: readonly bigint[]): Promise<Map<string, StatusPhotoView[]>> {
  const out = new Map<string, StatusPhotoView[]>();
  if (eventIds.length === 0) return out;
  const rows = await db.fileObject.findMany({
    where: { ownerType: OWNER, ownerId: { in: [...eventIds] } },
    orderBy: { id: 'asc' },
    select: { id: true, ownerId: true, createdAt: true },
  });
  for (const f of rows) {
    const key = String(f.ownerId);
    const list = out.get(key) ?? [];
    list.push(view(number, f));
    out.set(key, list);
  }
  return out;
}

/**
 * Attaches one photo to one event of one parcel.
 *
 * There is no way to take it off again, as with the counter photos: it is
 * evidence, and evidence that can be swapped after a complaint settles nothing.
 */
export async function addStatusPhoto(
  db: Db, shipmentId: bigint, number: string, eventId: string, file: UploadLike | undefined, userId: bigint,
): Promise<StatusPhotoView & { count: number; duplicate: boolean }> {
  if (!/^\d{1,18}$/.test(String(eventId ?? ''))) {
    throw new BadRequestException({ code: 'EVENT_REQUIRED', message: 'Choose the status the photo belongs to' });
  }
  const event = await db.trackingEvent.findFirst({ where: { id: BigInt(eventId), shipmentId }, select: { id: true } });
  if (!event) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That status is not on this parcel' });

  assertDocumentUpload(file);
  if (!(STATUS_PHOTO_MIMES as readonly string[]).includes(file.mimetype)) {
    throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'A status photo must be a JPG, PNG or WEBP picture' });
  }
  const limit = () => new ConflictException({ code: 'PHOTO_LIMIT', message: `This status already has ${MAX_STATUS_PHOTOS} photos` });
  const have = await db.fileObject.findMany({
    where: { ownerType: OWNER, ownerId: event.id }, orderBy: { id: 'asc' },
    select: { id: true, checksum: true, createdAt: true },
  });
  const checksum = createHash('sha256').update(file.buffer).digest('hex');
  // The same picture again — a double tap, or a retry — is the one already there.
  const same = have.find((f) => f.checksum === checksum);
  if (same) return { ...view(number, same), count: have.length, duplicate: true };
  if (have.length >= MAX_STATUS_PHOTOS) throw limit();

  const stored = await persistUpload(BUCKET, file);
  try {
    const row = await db.$transaction(async (tx) => {
      const f = await tx.fileObject.create({
        data: {
          companyId: 1, bucket: BUCKET, objectKey: stored.objectKey, filename: stored.filename,
          mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum,
          ownerType: OWNER, ownerId: event.id, isPublic: false, uploadedBy: userId,
        },
      });
      // Two uploads racing each other both passed the count above.
      const now = await tx.fileObject.count({ where: { ownerType: OWNER, ownerId: event.id, id: { lte: f.id } } });
      if (now > MAX_STATUS_PHOTOS) throw limit();
      return f;
    });
    return { ...view(number, row), count: have.length + 1, duplicate: false };
  } catch (e) {
    await deleteObject(stored.objectKey);
    throw e;
  }
}

/** The stored file behind a signed link. The id must belong to an event of the parcel the link was signed for. */
export async function statusPhotoFile(db: Pick<Db, 'fileObject' | 'trackingEvent'>, shipmentId: bigint, fileId: string) {
  const gone = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
  if (!/^\d{1,18}$/.test(fileId)) throw gone();
  const f = await db.fileObject.findFirst({
    where: { id: BigInt(fileId), ownerType: OWNER },
    select: { objectKey: true, mime: true, sizeBytes: true, ownerId: true },
  });
  if (!f || f.ownerId == null) throw gone();
  const event = await db.trackingEvent.findFirst({ where: { id: f.ownerId, shipmentId }, select: { id: true } });
  if (!event) throw gone();
  return f;
}

/** Carries the photos of a status that was corrected over to the status that replaced it. */
export async function moveStatusPhotos(tx: Prisma.TransactionClient, fromEventId: bigint, toEventId: bigint): Promise<void> {
  await tx.fileObject.updateMany({ where: { ownerType: OWNER, ownerId: fromEventId }, data: { ownerId: toEventId } });
}
