import { describe, expect, it } from 'vitest';
import { decode } from './code128.js';
import { rotatedCode128, splitAtGaps } from './rotated-barcode.js';

/**
 * Reads the bitmap the way a scanner reads paper: down a column through the
 * middle of the bars, measuring runs of ink and gap.
 *
 * Asserting the bytes against a golden value would only prove the generator
 * still does what it did yesterday. This proves the thing that matters — that
 * what lands on the paper decodes back to the number the carrier issued.
 */
function readDown(bar: ReturnType<typeof rotatedCode128>): string {
  const bytesPerRow = Math.ceil(bar.width / 8);
  const x = Math.floor(bar.width / 2);
  const ink = (y: number) => ((bar.data[y * bytesPerRow + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;

  let y = 0;
  while (y < bar.height && !ink(y)) y++;
  const runs: number[] = [];
  let on = true;
  let n = 0;
  for (; y < bar.height; y++) {
    if (ink(y) === on) n++;
    else { runs.push(n); on = !on; n = 1; }
  }
  runs.push(n);
  // Code 128 ends on a bar; whatever follows is quiet zone.
  while (runs.length && runs.length % 2 === 0) runs.pop();
  // A scanner measures edge to edge, so a bar printed thin reads as its full
  // module count once the shaved dots are handed back from the gap after it.
  const spread = bar.spread ?? 0;
  return decode(runs.map((r, i) => Math.round((i % 2 === 0 ? r + spread : r - spread) / bar.dotsPerModule)));
}

const AWB = 'LK-DM-DEX-031849621';

describe('a Code 128 printed sideways', () => {
  it('decodes back to the carrier number it was given', () => {
    expect(readDown(rotatedCode128(AWB))).toBe(AWB);
  });

  it('decodes at every density a printer would be asked for', () => {
    for (const dotsPerModule of [1, 2, 3, 4]) {
      expect(readDown(rotatedCode128(AWB, { dotsPerModule }))).toBe(AWB);
    }
  });

  it('prints every bar a dot thin for a thermal head, and still decodes', () => {
    const exact = rotatedCode128(AWB, { dotsPerModule: 3 });
    const thin = rotatedCode128(AWB, { dotsPerModule: 3, inkSpread: 1 });
    expect(thin.height).toBe(exact.height);
    const inked = (b: typeof thin) => b.data.reduce((n, v) => n + [...v.toString(2)].filter((c) => c === '1').length, 0);
    expect(inked(thin)).toBeLessThan(inked(exact));
    expect(readDown(thin)).toBe(AWB);
    // The narrowest bar is two dots, the narrowest gap four.
    const bytesPerRow = Math.ceil(thin.width / 8);
    const x = Math.floor(thin.width / 2);
    const runs: number[] = [];
    let prev = -1; let n = 0;
    for (let y = 0; y < thin.height; y++) {
      const on = (thin.data[y * bytesPerRow + (x >> 3)]! >> (7 - (x & 7))) & 1;
      if (on === prev) n++; else { if (prev === 1) runs.push(n); else if (prev === 0 && runs.length) runs.push(-n); prev = on; n = 1; }
    }
    expect(Math.min(...runs.filter((r) => r > 0))).toBe(2);
    expect(Math.min(...runs.filter((r) => r < 0).map((r) => -r))).toBe(4);
  });

  it('decodes the way waybills now print: digits packed, four dots, bars a dot thin', () => {
    for (const value of [AWB, 'DRZ-B-DM-00026213']) {
      const bar = rotatedCode128(value, { compact: true, dotsPerModule: 4, inkSpread: 1, barLength: 192 });
      expect(readDown(bar)).toBe(value);
    }
  });

  it('cuts into pieces that each start and end on white paper', () => {
    for (const value of [AWB, 'DRZ-B-DM-00026213']) {
      const bar = rotatedCode128(value, { compact: true, dotsPerModule: 3, inkSpread: 1, barLength: 154 });
      const parts = splitAtGaps(bar);
      expect(parts.length).toBeGreaterThan(1);
      const bytesPerRow = Math.ceil(bar.width / 8);
      const white = (p: (typeof parts)[number], y: number) => p.data.subarray(y * bytesPerRow, (y + 1) * bytesPerRow).every((v) => v === 0);
      for (const p of parts) {
        // Under one app band, so no stop can fall inside a piece.
        expect(p.height).toBeLessThanOrEqual(128);
        expect(white(p, 0)).toBe(true);
        expect(white(p, p.height - 1)).toBe(true);
      }
      // Nothing lost or added: the pieces stack back into the same bitmap.
      expect(Buffer.concat(parts.map((p) => p.data)).equals(bar.data)).toBe(true);
      expect(parts.reduce((n, p) => n + p.height, 0)).toBe(bar.height);
    }
  });

  it('never shaves a bar away entirely', () => {
    expect(readDown(rotatedCode128(AWB, { dotsPerModule: 1, inkSpread: 3 }))).toBe(AWB);
  });

  it('reads the same on 80 mm paper', () => {
    const wide = rotatedCode128(AWB, { dots: 576 });
    expect(wide.width).toBe(576);
    expect(readDown(wide)).toBe(AWB);
  });

  it('carries both waybill shapes this carrier issues', () => {
    for (const value of [AWB, 'DRZ-B-DM-00026213', 'LK-DM-DEX-031849758']) {
      expect(readDown(rotatedCode128(value))).toBe(value);
    }
  });

  it('never spills past the paper, whatever bar length is asked for', () => {
    for (const barLength of [10, 200, 384, 9999]) {
      const bar = rotatedCode128(AWB, { dots: 384, barLength });
      expect(bar.data.length).toBe(Math.ceil(384 / 8) * bar.height);
      expect(readDown(bar)).toBe(AWB);
    }
  });

  it('costs the paper it says it costs', () => {
    // 244 modules at 2 dots plus two 10-module quiet zones, over 8 dots/mm.
    const bar = rotatedCode128(AWB, { dotsPerModule: 2 });
    expect(bar.height).toBe(244 * 2 + 2 * 20);
    expect(bar.paperMm).toBe(66);
  });

  it('leaves a quiet zone at both ends', () => {
    const bar = rotatedCode128(AWB, { dotsPerModule: 2, quietModules: 10 });
    const bytesPerRow = Math.ceil(bar.width / 8);
    const blank = (y: number) => bar.data.subarray(y * bytesPerRow, (y + 1) * bytesPerRow).every((b) => b === 0);
    for (let y = 0; y < 20; y++) expect(blank(y)).toBe(true);
    for (let y = bar.height - 20; y < bar.height; y++) expect(blank(y)).toBe(true);
  });
});
