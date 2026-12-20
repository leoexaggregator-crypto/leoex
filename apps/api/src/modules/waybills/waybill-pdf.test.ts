import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { extractPage, readWaybillPages } from './waybill-pdf.js';

/**
 * Waybills are built here rather than checked in.
 *
 * A real Daraz waybill carries a real recipient's name, address and phone
 * number, and a fixture is a file that gets copied to every machine that ever
 * builds this. These carry the same markers in the same words, which is all
 * the reader looks at. The real ones were read by hand once, and the shapes
 * below are what they contained.
 */
async function waybill(pages: readonly { order: string; awb: string; routing?: string; cod?: boolean }[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    // 325.98 x 453.54pt is what Daraz Express actually issues.
    const page = doc.addPage([325.98, 453.54]);
    const lines = [
      'Sales_order 3PV',
      `Tracking Number:${p.awb}`,
      `Order Number: ${p.order}`,
      p.cod === false ? 'Non-COD' : 'COD',
      p.routing ?? '',
      'STANDARD 2 KG',
      'Recipient : A Person',
      'Drop-off  AWB Print Date:2026-09-07',
    ].filter(Boolean);
    lines.forEach((text, i) => page.drawText(text, { x: 20, y: 420 - i * 24, size: 9, font }));
  }
  return Buffer.from(await doc.save());
}

describe('reading a carrier waybill', () => {
  it('finds our order number and the carrier number on the page', async () => {
    const [page] = await readWaybillPages(await waybill([{ order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621', routing: 'L-DGN-D2', cod: false }]));
    expect(page?.orderNumber).toBe('LEO-2026-000035');
    expect(page?.awb).toBe('LK-DM-DEX-031849621');
    expect(page?.routingCode).toBe('L-DGN-D2');
    expect(page?.isCod).toBe(false);
  });

  it('reads both waybill shapes this carrier issues', async () => {
    // Seen from Daraz Express in the same week, from the same account.
    for (const awb of ['LK-DM-DEX-031849621', 'DRZ-B-DM-00026213']) {
      const [page] = await readWaybillPages(await waybill([{ order: 'LEO-2026-000040', awb }]));
      expect(page?.awb).toBe(awb);
    }
  });

  it('does not read "Non-COD" as COD', async () => {
    const [cod] = await readWaybillPages(await waybill([{ order: 'LEO-2026-000040', awb: 'DRZ-B-DM-00026213', cod: true }]));
    const [prepaid] = await readWaybillPages(await waybill([{ order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621', cod: false }]));
    expect(cod?.isCod).toBe(true);
    expect(prepaid?.isCod).toBe(false);
  });

  it('carries the page size, so a renderer need not open the file to size it', async () => {
    const [page] = await readWaybillPages(await waybill([{ order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621' }]));
    expect(page?.widthPt).toBeCloseTo(325.98, 1);
    expect(page?.heightPt).toBeCloseTo(453.54, 1);
  });

  it('reads every page of a bulk print, in order', async () => {
    const bulk = await waybill([
      { order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621' },
      { order: 'LEO-2026-000036', awb: 'LK-DM-DEX-031849758' },
      { order: 'LEO-2026-000037', awb: 'LK-DM-DEX-031849812' },
    ]);
    const pages = await readWaybillPages(bulk);
    expect(pages.map((p) => p.orderNumber)).toEqual(['LEO-2026-000035', 'LEO-2026-000036', 'LEO-2026-000037']);
    expect(pages.map((p) => p.index)).toEqual([0, 1, 2]);
  });

  it('splits one page out, and the split page still reads the same', async () => {
    const bulk = await waybill([
      { order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621' },
      { order: 'LEO-2026-000036', awb: 'LK-DM-DEX-031849758' },
    ]);
    const second = await extractPage(bulk, 1);
    const pages = await readWaybillPages(second);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.orderNumber).toBe('LEO-2026-000036');
    expect(pages[0]?.awb).toBe('LK-DM-DEX-031849758');
    // The point of splitting: one seller downloads their own parcel's waybill
    // and nobody else's, so the other page must not be in the file at all.
    expect(pages[0]?.text).not.toContain('LEO-2026-000035');
    expect(pages[0]?.text).not.toContain('LK-DM-DEX-031849621');
  });

  it('refuses a page index that is not in the document', async () => {
    const one = await waybill([{ order: 'LEO-2026-000035', awb: 'LK-DM-DEX-031849621' }]);
    await expect(extractPage(one, 3)).rejects.toThrow(/outside/);
  });

  it('returns a page with nothing found rather than throwing, so an odd PDF is reported not swallowed', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const [page] = await readWaybillPages(Buffer.from(await doc.save()));
    expect(page?.orderNumber).toBeNull();
    expect(page?.awb).toBeNull();
    expect(page?.text).toBe('');
  });
});
