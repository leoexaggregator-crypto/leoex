import { describe, expect, it } from 'vitest';
import * as jsqr from 'jsqr';
import { DOTS_PER_MM, qrRaster } from './qr-raster.js';

const decodeQr = ((jsqr as unknown as { default?: typeof jsqr }).default ?? jsqr) as unknown as
  (data: Uint8ClampedArray, w: number, h: number) => { data?: string } | null;

/**
 * Reads the bitmap the way a scanner reads paper.
 *
 * Asserting the bytes against a golden value would only prove the generator
 * still does what it did yesterday. This proves the thing that matters — that
 * what lands on the paper decodes back to what the carrier encoded.
 */
function read(bar: ReturnType<typeof qrRaster>): string | null {
  const bytesPerRow = Math.ceil(bar.width / 8);
  const rgba = new Uint8ClampedArray(bar.width * bar.height * 4);
  for (let y = 0; y < bar.height; y++) {
    for (let x = 0; x < bar.width; x++) {
      const ink = ((bar.data[y * bytesPerRow + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;
      const o = (y * bar.width + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = ink ? 0 : 255;
      rgba[o + 3] = 255;
    }
  }
  return decodeQr(rgba, bar.width, bar.height)?.data ?? null;
}

/** What Daraz Express actually packs into the QR on its waybill. */
const DARAZ = 'LK-DM-DEX-031849621, L-DGN-D2, 0, Kengalla, Kandy, 19 Temple Road,Ambakotte,kengalla,Kandy';

describe('a QR printed at a size in millimetres', () => {
  it('decodes back to exactly what it was given', () => {
    expect(read(qrRaster(DARAZ))).toBe(DARAZ);
  });

  it('comes out at the size asked for, as near as whole dots allow', () => {
    const q = qrRaster(DARAZ, { dots: 384, sizeMm: 40 });
    // A module cannot be a fraction of a dot, so 40 mm lands on the nearest
    // whole multiple of the module count.
    expect(q.sizeMm).toBeGreaterThanOrEqual(38);
    expect(q.sizeMm).toBeLessThanOrEqual(42);
    expect(q.dotsPerModule).toBe(Math.round(q.sizeMm * DOTS_PER_MM / q.modules));
  });

  it('never runs off the paper, and always leaves a margin a scanner can use', () => {
    for (const dots of [384, 576]) {
      for (const sizeMm of [10, 25, 40, 80, 500]) {
        const q = qrRaster(DARAZ, { dots, sizeMm });
        expect(q.modules * q.dotsPerModule).toBeLessThanOrEqual(dots);
        expect(q.sideModules).toBeGreaterThanOrEqual(2);
        expect(q.data.length).toBe(Math.ceil(dots / 8) * q.height);
        expect(read(q)).toBe(DARAZ);
      }
    }
  });

  it('leaves blank rows above and below, because a QR against the edge does not scan', () => {
    const q = qrRaster(DARAZ, { dots: 384, sizeMm: 40, quietModules: 4 });
    const bytesPerRow = Math.ceil(q.width / 8);
    const blank = (y: number) => q.data.subarray(y * bytesPerRow, (y + 1) * bytesPerRow).every((b) => b === 0);
    const quiet = 4 * q.dotsPerModule;
    for (let y = 0; y < quiet; y++) expect(blank(y)).toBe(true);
    for (let y = q.height - quiet; y < q.height; y++) expect(blank(y)).toBe(true);
  });

  it('carries a payload with commas, spaces and mixed case unchanged', () => {
    for (const text of [DARAZ, 'LK-DM-DEX-031849621', 'DRZ-B-DM-00026213, C-CMB-A1, 1, Colombo']) {
      expect(read(qrRaster(text, { sizeMm: 40 }))).toBe(text);
    }
  });

  it('still reads when squeezed small, so a long payload is not a blank square', () => {
    const long = `${DARAZ} ${DARAZ}`;
    const q = qrRaster(long, { dots: 384, sizeMm: 40 });
    expect(q.modules).toBeGreaterThan(45);
    expect(read(q)).toBe(long);
  });
});
