import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_STATUS_PHOTOS, addStatusPhoto, statusPhotoFile, statusPhotoPath, statusPhotoToken,
  statusPhotoTokenMatches, statusPhotosByEvent,
} from './status-photos.js';

/**
 * Photos on a status, against a database that is two arrays. What is checked
 * is the rules — which event, which parcel, how many — not Prisma.
 */
const TN = 'LEO-2026-000108';
const store = mkdtempSync(path.join(tmpdir(), 'lx-status-photos-'));
process.env.STORAGE_DIR = store;
afterAll(() => rmSync(store, { recursive: true, force: true }));

const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, n)]);
const upload = (buffer: Buffer, mimetype = 'image/jpeg') => ({ buffer, mimetype, originalname: 'pod.jpg', size: buffer.length });

function world() {
  const files: any[] = [];
  const events = [{ id: 346n, shipmentId: 106n }, { id: 900n, shipmentId: 999n }];
  const match = (f: any, where: any) =>
    (where.ownerType === undefined || f.ownerType === where.ownerType)
    && (where.id === undefined || (typeof where.id === 'bigint' ? f.id === where.id : f.id <= where.id.lte))
    && (where.ownerId === undefined || (typeof where.ownerId === 'bigint' ? f.ownerId === where.ownerId : where.ownerId.in.includes(f.ownerId)));
  const db: any = {
    fileObject: {
      findMany: async ({ where }: any) => files.filter((f) => match(f, where)),
      findFirst: async ({ where }: any) => files.find((f) => match(f, where)) ?? null,
      create: async ({ data }: any) => { const row = { ...data, id: BigInt(files.length + 1), createdAt: new Date() }; files.push(row); return row; },
      count: async ({ where }: any) => files.filter((f) => match(f, where)).length,
    },
    trackingEvent: { findFirst: async ({ where }: any) => events.find((e) => e.id === where.id && e.shipmentId === where.shipmentId) ?? null },
    $transaction: async (fn: any) => { const before = files.length; try { return await fn(db); } catch (e) { files.length = before; throw e; } },
  };
  return { db, files };
}

describe('status photos', () => {
  it('attaches a photo to the event and lists it under that event', async () => {
    const { db } = world();
    const p = await addStatusPhoto(db, 106n, TN, '346', upload(jpeg(1)), 7n);
    expect(p).toMatchObject({ count: 1, duplicate: false, url: statusPhotoPath(TN, p.id) });
    const byEvent = await statusPhotosByEvent(db, TN, [345n, 346n]);
    expect(byEvent.get('346')?.map((x) => x.id)).toEqual([p.id]);
    expect(byEvent.get('345')).toBeUndefined();
  });

  it('treats the same picture sent twice as one photo', async () => {
    const { db, files } = world();
    await addStatusPhoto(db, 106n, TN, '346', upload(jpeg(1)), 7n);
    const again = await addStatusPhoto(db, 106n, TN, '346', upload(jpeg(1)), 7n);
    expect(again.duplicate).toBe(true);
    expect(files).toHaveLength(1);
  });

  it('refuses an event of another parcel, a non-image, and one photo too many', async () => {
    const { db, files } = world();
    await expect(addStatusPhoto(db, 106n, TN, '900', upload(jpeg(1)), 7n)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(addStatusPhoto(db, 106n, TN, '', upload(jpeg(1)), 7n)).rejects.toMatchObject({ response: { code: 'EVENT_REQUIRED' } });
    await expect(addStatusPhoto(db, 106n, TN, '346', upload(Buffer.from('%PDF-1.4 x'), 'application/pdf'), 7n)).rejects.toMatchObject({ response: { code: 'UNSUPPORTED_FILE' } });
    for (let i = 0; i < MAX_STATUS_PHOTOS; i += 1) await addStatusPhoto(db, 106n, TN, '346', upload(jpeg(i + 1)), 7n);
    await expect(addStatusPhoto(db, 106n, TN, '346', upload(jpeg(99)), 7n)).rejects.toMatchObject({ response: { code: 'PHOTO_LIMIT' } });
    expect(files).toHaveLength(MAX_STATUS_PHOTOS);
  });

  it('opens a file only for the parcel its event belongs to', async () => {
    const { db } = world();
    const p = await addStatusPhoto(db, 106n, TN, '346', upload(jpeg(1)), 7n);
    await expect(statusPhotoFile(db, 106n, p.id)).resolves.toMatchObject({ mime: 'image/jpeg' });
    await expect(statusPhotoFile(db, 999n, p.id)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(statusPhotoFile(db, 106n, '../1')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('signs the link per parcel', () => {
    expect(statusPhotoTokenMatches(TN, statusPhotoToken(TN.toLowerCase()))).toBe(true);
    expect(statusPhotoTokenMatches('LEO-2026-000109', statusPhotoToken(TN))).toBe(false);
    expect(statusPhotoTokenMatches(TN, '')).toBe(false);
  });
});
