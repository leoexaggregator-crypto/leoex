import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SellerService } from './seller.service.js';
import { ebillToken, ebillUrl } from '../labels/ebill.js';

/**
 * The e-bill and its photos, against a database that is a handful of arrays.
 * What is being checked is the rules — whose parcel, how many photos, which
 * numbers get a text — not Prisma.
 */
const TN = 'LEO-2026-000123';
const store = mkdtempSync(path.join(tmpdir(), 'lx-photos-'));
process.env.STORAGE_DIR = store;
afterAll(() => rmSync(store, { recursive: true, force: true }));

const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, n)]);
const upload = (buffer: Buffer, mimetype = 'image/jpeg', name = 'parcel.jpg') => ({ buffer, mimetype, originalname: name, size: buffer.length });

function world(opts: { customerPhone?: string | null } = {}) {
  const files: any[] = [];
  const texts: { to: string; message: string; event: string; payload?: any }[] = [];
  const shipment = {
    id: 77n, currency: 'LKR', createdAt: new Date('2026-09-29T04:00:00Z'),
    codAmountMinor: 250000n, weightGrams: 1000, pieces: 1, lengthCm: null, widthCm: null, heightCm: null,
    isFragile: false, declaredValueMinor: 0n, handlingNotes: null,
    chargeLines: [{ type: 'FREIGHT', amountMinor: 45000n, description: null }],
    courier: { name: 'Daraz Express', discloseToCustomer: true, requireAwbForLabel: false },
    service: { name: 'Standard' },
    destAddress: { contactName: 'Kasun Silva', contactPhone: '0719876543', line1: '12 Lake Road', line2: null, cityName: 'Kandy', postalCode: '20000' },
    events: [], externalRefs: [], cancellations: [], codTransaction: null, trackingNumber: { number: TN },
    order: {
      sellerId: 5, branchId: 3, deliveryPayer: 'SENDER', notes: null,
      recipient: { name: 'Kasun Silva', phone: '0719876543' },
      customer: opts.customerPhone === null ? null : { id: 1n, name: 'Nimal Perera', phone: opts.customerPhone ?? '0771234567' },
      branch: { name: 'Kandy main', address: { line1: '1 Main St', cityName: 'Kandy' } },
      seller: { id: 5, businessName: 'Kandy Traders', phone: '0812345678' },
    },
  };
  const fileObject = {
    findMany: async ({ where }: any) => files.filter((f) => f.ownerType === where.ownerType && f.ownerId === where.ownerId).sort((a, b) => Number(a.id - b.id)),
    findFirst: async ({ where }: any) => files.find((f) => f.id === where.id && f.ownerType === where.ownerType && f.ownerId === where.ownerId) ?? null,
    create: async ({ data }: any) => { const row = { ...data, id: BigInt(files.length + 1), createdAt: new Date() }; files.push(row); return row; },
    count: async ({ where }: any) => files.filter((f) => f.ownerType === where.ownerType && f.ownerId === where.ownerId && f.id <= where.id.lte).length,
  };
  const prisma: any = {
    shipment: { findUniqueOrThrow: async () => shipment, findUnique: async () => ({ id: shipment.id, order: { sellerId: 5 } }) },
    systemSetting: { findUnique: async () => null },
    fileObject,
    // The SMS allowance counts the texts this world has already sent.
    notification: {
      count: async ({ where }: any) => texts.filter((t) => where.event.in.includes(t.event)
        && (!where.payload || t.payload?.tracking_number === where.payload.equals)
        && (!where.AND || (t.payload?.seller_id === where.AND[0].payload.equals && t.payload?.free_to === true))).length,
    },
    $transaction: async (fn: any) => {
      const before = files.length;
      try { return await fn(prisma); } catch (e) { files.length = before; throw e; }
    },
  };
  const tracking: any = { resolve: async (n: string) => (n.toUpperCase() === TN ? { shipmentId: 77n, number: TN } : null) };
  const notifications: any = { sms: async (to: string, message: string, meta: any) => { texts.push({ to, message, event: meta.event, payload: meta.payload }); return { ok: true, error: null, id: '1' }; } };
  return { service: new SellerService(prisma, tracking, notifications), files, texts };
}

const stored = () => (existsSync(path.join(store, 'parcel-photos')) ? readdirSync(path.join(store, 'parcel-photos'), { recursive: true }).filter((f) => String(f).endsWith('.jpg')).length : 0);

describe('parcel photos', () => {
  beforeEach(() => rmSync(path.join(store, 'parcel-photos'), { recursive: true, force: true }));

  it('takes two photos and refuses the third', async () => {
    const w = world();
    const a = await w.service.addParcelPhoto(5, TN, null, upload(jpeg(1)), 9n);
    const b = await w.service.addParcelPhoto(5, TN, null, upload(jpeg(2)), 9n);
    expect([a.count, b.count]).toEqual([1, 2]);
    expect(a.bill_url).toBe(ebillUrl(TN));
    await expect(w.service.addParcelPhoto(5, TN, null, upload(jpeg(3)), 9n)).rejects.toMatchObject({ response: { code: 'PHOTO_LIMIT' } });
    expect(w.files).toHaveLength(2);
    expect(stored()).toBe(2);
  });

  it('treats the same picture sent twice as one photo', async () => {
    const w = world();
    await w.service.addParcelPhoto(5, TN, null, upload(jpeg(1)), 9n);
    const again = await w.service.addParcelPhoto(5, TN, null, upload(jpeg(1)), 9n);
    expect(again.duplicate).toBe(true);
    expect(w.files).toHaveLength(1);
    expect(stored()).toBe(1);
  });

  it('refuses a PDF, and a page of HTML calling itself a JPG', async () => {
    const w = world();
    await expect(w.service.addParcelPhoto(5, TN, null, upload(Buffer.from('%PDF-1.4 ...'), 'application/pdf', 'x.pdf'), 9n)).rejects.toMatchObject({ response: { code: 'UNSUPPORTED_FILE' } });
    await expect(w.service.addParcelPhoto(5, TN, null, upload(Buffer.from('<html><script>1</script>'), 'image/jpeg'), 9n)).rejects.toMatchObject({ response: { code: 'UNSUPPORTED_FILE' } });
    await expect(w.service.addParcelPhoto(5, TN, null, undefined, 9n)).rejects.toMatchObject({ response: { code: 'FILE_REQUIRED' } });
    expect(w.files).toHaveLength(0);
    expect(stored()).toBe(0);
  });

  it("will not put a photo on another shop's parcel, or another branch's", async () => {
    const w = world();
    await expect(w.service.addParcelPhoto(6, TN, null, upload(jpeg(1)), 9n)).rejects.toMatchObject({ response: { code: 'OUT_OF_SCOPE' } });
    await expect(w.service.addParcelPhoto(5, TN, [4], upload(jpeg(1)), 9n)).rejects.toMatchObject({ response: { code: 'OUT_OF_SCOPE' } });
    expect(w.files).toHaveLength(0);
  });
});

describe('sending the e-bill', () => {
  it('goes to the customer on the booking, with the link to the bill', async () => {
    const w = world();
    const r = await w.service.sendEbill(5, TN, null);
    expect(r.sent).toBe(true);
    expect(w.texts).toHaveLength(1);
    expect(w.texts[0]).toMatchObject({ to: '0771234567', event: 'order.ebill' });
    expect(w.texts[0]!.message).toContain(ebillUrl(TN));
    expect(w.texts[0]!.message).toContain(TN);
  });

  it('goes to the recipient as well when asked, and to a typed number instead of the stored one', async () => {
    const w = world();
    await w.service.sendEbill(5, TN, null, { to: '071 222 3334', recipient: true });
    expect(w.texts.map((t) => t.to)).toEqual(['071 222 3334', '0719876543']);
  });

  it('texts a number once, however it was written', async () => {
    const w = world({ customerPhone: '+94719876543' });
    await w.service.sendEbill(5, TN, null, { recipient: true });
    expect(w.texts).toHaveLength(1);
  });

  it("falls back to the shop's own number when nobody was recorded as the sender", async () => {
    const w = world({ customerPhone: null });
    await w.service.sendEbill(5, TN, null);
    expect(w.texts[0]!.to).toBe('0812345678');
  });

  it("is not sent for another shop's parcel", async () => {
    const w = world();
    await expect(w.service.sendEbill(6, TN, null)).rejects.toMatchObject({ response: { code: 'OUT_OF_SCOPE' } });
    expect(w.texts).toHaveLength(0);
  });
});

describe('opening the e-bill', () => {
  it('shows the bill and its photos to whoever holds the link', async () => {
    const w = world();
    await w.service.addParcelPhoto(5, TN, null, upload(jpeg(1)), 9n);
    const html = await w.service.ebillHtml(TN, ebillToken(TN));
    expect(html).toContain('E-BILL');
    expect(html).toContain('Kasun Silva');
    expect(html).toContain(`/v1/public/bill/${TN}/${ebillToken(TN)}/photo/1`);
    const f = await w.service.ebillPhoto(TN, ebillToken(TN), '1');
    expect(f.mime).toBe('image/jpeg');
  });

  it('gives a wrong signature and a number that does not exist the same answer', async () => {
    const w = world();
    const wrong = await w.service.ebillHtml(TN, 'AAAAAAAAAAAAAAAA').catch((e) => e.response);
    const none = await w.service.ebillHtml('LEO-2026-999999', ebillToken('LEO-2026-999999')).catch((e) => e.response);
    expect(wrong).toEqual(none);
    expect(wrong.code).toBe('NOT_FOUND');
  });

  it('will not serve a file that is not a photo of that parcel', async () => {
    const w = world();
    w.files.push({ id: 50n, ownerType: 'SellerTopup', ownerId: 77n, objectKey: 'topups/x.jpg', mime: 'image/jpeg', sizeBytes: 1, filename: 'slip.jpg', createdAt: new Date() });
    await expect(w.service.ebillPhoto(TN, ebillToken(TN), '50')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(w.service.ebillPhoto(TN, ebillToken(TN), '../../etc')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });
});

describe('rationing receipt texts', () => {
  it('stops after six texts for one parcel in a day', async () => {
    const w = world();
    for (let i = 0; i < 6; i++) await w.service.sendEbill(5, TN, null);
    await expect(w.service.sendEbill(5, TN, null)).rejects.toMatchObject({ response: { code: 'SMS_LIMIT' } });
    expect(w.texts).toHaveLength(6);
  });

  it('counts a typed-in stranger number against the shop, and the booking numbers not at all', async () => {
    const w = world();
    await w.service.sendEbill(5, TN, null, { to: '071 222 3334', recipient: true });
    expect(w.texts.map((t) => t.payload.free_to)).toEqual([true, false]);
  });
});

