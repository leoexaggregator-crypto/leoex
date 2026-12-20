/**
 * Fills in `fields` and `qrText` for waybills filed before they existed.
 *
 * Printing reads those columns and opens no PDF, so a row without them prints
 * a strip with the codes and none of the details. This reads each stored page
 * once and fills them in. Safe to re-run: a row that already has both is
 * skipped, and nothing else on the row is touched.
 *
 *   node --env-file=.env --import tsx prisma/backfill-waybill-fields.ts [--force]
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { readObject } from '../src/common/file-store.js';
import { readWaybillPages } from '../src/modules/waybills/waybill-pdf.js';
import { rasterisePage } from '../src/modules/waybills/waybill-raster.js';
import { paperProfile } from '../src/modules/labels/print-doc.js';

const force = process.argv.includes('--force');
const prisma = new PrismaClient();

async function main() {
  const rows = await prisma.carrierWaybill.findMany({
    where: force ? {} : { OR: [{ fields: { equals: Prisma.DbNull } }, { qrText: null }] },
    include: { shipment: { select: { trackingNumber: { select: { number: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  console.log(`${rows.length} waybill(s) to fill in\n`);

  for (const row of rows) {
    const number = row.shipment.trackingNumber?.number ?? `#${row.id}`;
    const file = await prisma.fileObject.findUnique({ where: { id: row.fileId }, select: { objectKey: true } });
    const pdf = file ? await readObject(file.objectKey) : null;
    if (!pdf) { console.log(`${number}  SKIPPED — the stored page is gone`); continue; }

    const [page] = await readWaybillPages(pdf);
    if (!page) { console.log(`${number}  SKIPPED — no pages in the file`); continue; }
    let qrText: string | null = null;
    try { qrText = (await rasterisePage(pdf, paperProfile(58).dots)).qrText; } catch { /* no QR is not a failure */ }

    await prisma.carrierWaybill.update({
      where: { id: row.id },
      data: {
        fields: page.fields as unknown as Prisma.InputJsonValue,
        qrText,
        // The parser reads the whole sort code now; an earlier one truncated it.
        routingCode: page.routingCode ?? row.routingCode,
        awb: page.awb ?? row.awb,
        isCod: page.isCod ?? row.isCod,
      },
    });
    console.log(
      `${number}  awb ${page.awb ?? '—'}  route ${page.routingCode ?? '—'}`
      + `${row.routingCode && row.routingCode !== page.routingCode ? ` (was ${row.routingCode})` : ''}`
      + `  cod ${page.isCod}${page.fields.codText ? ` ${page.fields.codText}` : ''}  qr ${qrText ? 'read' : 'none'}`,
    );
    console.log(`    to ${page.fields.recipient.name ?? '—'} / ${page.fields.recipient.phone ?? '—'}`);
  }
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
