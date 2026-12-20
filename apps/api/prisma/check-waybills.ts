/**
 * Read-only check that the waybill pipeline works on this machine.
 *
 * Reads the PDFs in a folder, extracts what the uploader would extract,
 * resolves each to a parcel, and renders one page to dots — without writing
 * anything. Proves the native canvas binary and the text layer both work in
 * the environment the API actually runs in, which is not the one the tests run
 * in.
 *
 *   node --env-file=.env --import tsx prisma/check-waybills.ts "<folder>"
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { readWaybillPages } from '../src/modules/waybills/waybill-pdf.js';
import { rasterisePage } from '../src/modules/waybills/waybill-raster.js';

const dir = process.argv[2] ?? '/www/wwwroot/leoex.lk/daraz waybilles';
const prisma = new PrismaClient();

async function main() {
  const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith('.pdf')).sort();
  console.log(`${files.length} PDF(s) in ${dir}\n`);
  let rendered = false;

  for (const name of files) {
    const buf = await readFile(path.join(dir, name));
    const pages = await readWaybillPages(buf);
    for (const p of pages) {
      const number = p.orderNumber ?? name.replace(/\.pdf$/i, '');
      const tn = await prisma.trackingNumber.findFirst({
        where: { number },
        select: { number: true, shipment: { select: { id: true, status: true, courierId: true, externalRefs: { where: { type: 'AWB', isActive: true }, select: { awb: true } } } } },
      });
      const current = tn?.shipment.externalRefs[0]?.awb ?? null;
      console.log(
        `${name} p${p.index + 1}  ${number}  ->  ${tn ? `shipment ${tn.shipment.id} (${tn.shipment.status})` : 'NO MATCH'}`,
      );
      console.log(`    waybill ${p.awb ?? '—'}   route ${p.routingCode ?? '—'}   cod ${p.isCod}   recorded now: ${current ?? 'none'}`);
      if (!rendered) {
        const t0 = Date.now();
        const r = await rasterisePage(buf, 384);
        const inked = r.data.reduce((n, b) => n + (b ? 1 : 0), 0);
        console.log(`    rendered ${r.width}x${r.height} dots in ${Date.now() - t0} ms, ${inked} non-blank bytes`);
        rendered = true;
      }
    }
  }
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
