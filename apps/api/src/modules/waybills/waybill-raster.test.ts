import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { rasterisePage, standardFontsDir } from './waybill-raster.js';

/** A page the size Daraz Express issues, with something on it to find. */
async function page(opts: { bars?: boolean } = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([325.98, 453.54]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  p.drawText('Tracking Number:LK-DM-DEX-031849621', { x: 20, y: 400, size: 10, font });
  if (opts.bars) {
    // A block of ink in a known place, to prove the geometry survives.
    p.drawRectangle({ x: 0, y: 0, width: 325.98 / 2, height: 40, color: rgb(0, 0, 0) });
  }
  return Buffer.from(await doc.save());
}

const bytesPerRow = (w: number) => Math.ceil(w / 8);
const ink = (r: { width: number; data: Buffer }, x: number, y: number) =>
  ((r.data[y * bytesPerRow(r.width) + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;

describe('rendering a carrier waybill to dots', () => {
  it('fills the paper width exactly and keeps the page proportions', async () => {
    const r = await rasterisePage(await page(), 384);
    expect(r.width).toBe(384);
    // 453.54 / 325.98 * 384, to the nearest dot.
    expect(r.height).toBe(Math.round((453.54 / 325.98) * 384));
    expect(r.data.length).toBe(bytesPerRow(384) * r.height);
  });

  it('renders at the other paper width too', async () => {
    const r = await rasterisePage(await page(), 576);
    expect(r.width).toBe(576);
    expect(r.data.length).toBe(bytesPerRow(576) * r.height);
  });

  it('puts ink where the page has ink and leaves the rest as paper', async () => {
    const r = await rasterisePage(await page({ bars: true }), 384);
    // The black bar sits across the bottom-left quarter of the page.
    expect(ink(r, 20, r.height - 10)).toBe(true);
    expect(ink(r, 370, r.height - 10)).toBe(false);
  });

  it('finds the Base-14 fonts, so a page that does not embed its font still prints', async () => {
    // A PDF may name Helvetica without embedding it, on the assumption every
    // reader has it. A server has none, and the failure is a blank address
    // block that reads as a rendering bug.
    expect(existsSync(standardFontsDir())).toBe(true);
    const r = await rasterisePage(await page(), 384);
    expect(r.data.some((b) => b !== 0)).toBe(true);
  });

  it('treats an untouched page as paper, not as ink', async () => {
    // A PDF page is transparent where nothing was drawn, and transparent
    // thresholds to black unless the renderer lays down paper first.
    const blank = await PDFDocument.create();
    blank.addPage([325.98, 453.54]);
    const r = await rasterisePage(Buffer.from(await blank.save()), 384);
    expect(r.data.every((b) => b === 0)).toBe(true);
  });
});
