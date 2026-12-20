import { describe, expect, it } from 'vitest';
import { eraseRegions, type Bitmap } from './raster-ops.js';

const WIDTH = 64;
const bytesPerRow = WIDTH / 8;

/** A bitmap from a picture: `#` is ink, anything else is paper. */
function bitmap(rows: readonly string[]): Bitmap {
  const data = Buffer.alloc(bytesPerRow * rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < WIDTH; x++) {
      if (row[x] === '#') data[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  });
  return { width: WIDTH, height: rows.length, data };
}

const ink = (b: Bitmap, x: number, y: number) => ((b.data[y * bytesPerRow + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;
const rowOf = (b: Bitmap, y: number) => Array.from({ length: WIDTH }, (_, x) => (ink(b, x, y) ? '#' : '.')).join('');

const FULL = '#'.repeat(WIDTH);
const RIGHT = `${'.'.repeat(48)}${'#'.repeat(16)}`;

describe('erasing a region from a rendered page', () => {
  it('clears the region and leaves everything else alone', () => {
    const page = bitmap([FULL, FULL, FULL, FULL]);
    const out = eraseRegions(page, [{ x: 0, y: 1, width: 16, height: 2 }], { gap: 999 });
    expect(rowOf(out, 0)).toBe(FULL);
    expect(rowOf(out, 1)).toBe(`${'.'.repeat(16)}${'#'.repeat(48)}`);
    expect(rowOf(out, 3)).toBe(FULL);
  });

  it('drops the rows a full-width erase leaves blank, so the strip is shorter', () => {
    // A barcode band across the middle of a page.
    const page = bitmap([FULL, ...Array(20).fill(FULL), FULL]);
    const out = eraseRegions(page, [{ x: 0, y: 1, width: WIDTH, height: 20 }], { gap: 2 });
    // One row above, two of kept gap, one below.
    expect(out.height).toBe(4);
    expect(rowOf(out, 0)).toBe(FULL);
    expect(rowOf(out, 3)).toBe(FULL);
  });

  it('keeps rows that still carry something, which is what saves the address block', () => {
    // A QR on the left with the address beside it: erasing the QR must not
    // take the address's rows with it.
    const page = bitmap([FULL, ...Array(8).fill(`${'#'.repeat(16)}${'.'.repeat(32)}${'#'.repeat(16)}`), FULL]);
    const out = eraseRegions(page, [{ x: 0, y: 1, width: 16, height: 8 }], { gap: 1 });
    expect(out.height).toBe(page.height);
    expect(rowOf(out, 4)).toBe(RIGHT);
  });

  it('does nothing at all when there is nothing to erase', () => {
    const page = bitmap([FULL, RIGHT, FULL]);
    expect(eraseRegions(page, [])).toBe(page);
    expect(eraseRegions(page, [{ x: 0, y: 0, width: 0, height: 10 }])).toBe(page);
  });

  it('clips a region that runs off the page rather than corrupting the buffer', () => {
    const page = bitmap([FULL, FULL]);
    const out = eraseRegions(page, [{ x: -20, y: -5, width: 500, height: 500 }], { gap: 0 });
    expect(out.data.length).toBe(bytesPerRow * out.height);
    expect(out.height).toBe(0);
  });

  it('never returns a buffer that disagrees with the height it claims', () => {
    const page = bitmap([FULL, FULL, FULL, RIGHT, FULL, FULL]);
    for (const rect of [{ x: 0, y: 0, width: WIDTH, height: 3 }, { x: 8, y: 2, width: 20, height: 2 }]) {
      const out = eraseRegions(page, [rect], { gap: 1 });
      expect(out.data.length).toBe(bytesPerRow * out.height);
    }
  });
});
