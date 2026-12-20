import { describe, expect, it } from 'vitest';
import { fanOffsets } from './pin-fan.js';

/** Distance between two pin centres, which is what "do they overlap" means. */
const apart = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe('fanOffsets', () => {
  it('leaves a lone pin on its coordinate', () => {
    expect(fanOffsets(1)).toEqual([[0, 0]]);
    expect(fanOffsets(0)).toEqual([[0, 0]]);
  });

  it('gives every branch its own offset', () => {
    for (const n of [2, 3, 4, 8, 9, 14, 26]) {
      const offsets = fanOffsets(n);
      expect(offsets).toHaveLength(n);
      const seen = new Set(offsets.map(([x, y]) => `${x},${y}`));
      expect(seen.size).toBe(n);
    }
  });

  it('keeps pins clear of one another', () => {
    // 19px rather than the 22px target: the offsets are rounded to whole
    // pixels, and a 20px dot with a 2px white border still reads as two.
    for (const n of [2, 3, 4, 8, 9, 14, 26]) {
      const offsets = fanOffsets(n);
      for (let i = 0; i < offsets.length; i++) {
        for (let j = i + 1; j < offsets.length; j++) {
          expect(apart(offsets[i], offsets[j])).toBeGreaterThanOrEqual(19);
        }
      }
    }
  });

  it('stays near the shared point — a fan is not a scatter', () => {
    // Four branches in one city must still read as "this city", so the whole
    // fan sits inside a radius a glance takes in.
    for (const [x, y] of fanOffsets(4)) expect(Math.hypot(x, y)).toBeLessThanOrEqual(20);
    for (const [x, y] of fanOffsets(26)) expect(Math.hypot(x, y)).toBeLessThanOrEqual(80);
  });
});
