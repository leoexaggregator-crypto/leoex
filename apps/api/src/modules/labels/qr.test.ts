import { describe, expect, it } from 'vitest';
import { QrError, bestMode, encodeQr, formatInformation, penalty, qrToSvg } from './qr.js';

/**
 * The golden vector.
 *
 * This is the QR lifted module-for-module out of a real waybill printed by a
 * live carrier system — `LK-DM-DEX-031800756`, scanned and delivered in the
 * field. Reproducing it exactly proves the whole chain at once: byte-mode
 * segmentation, the terminator and pad bytes, Reed–Solomon over GF(256), block
 * interleaving, the zigzag placement, mask 6 and the format information. A
 * hand-written encoder that gets any one of those subtly wrong still produces a
 * plausible-looking square, which is exactly why a self-consistent round trip
 * is not enough evidence here.
 */
const FIELD_AWB_PAYLOAD = 'LK-DM-DEX-031800756, L-GAM-D1-3, 350, Gampaha Town, Gampaha, No 126';

const FIELD_AWB_MATRIX = [
  '#######.#..##.#.#.#..###..#######',
  '#.....#..##..#..#.##..#...#.....#',
  '#.###.#...#.##.##.##.##...#.###.#',
  '#.###.#.....###.##..#####.#.###.#',
  '#.###.#..#.#..#.####.##.#.#.###.#',
  '#.....#...#.#...###...##..#.....#',
  '#######.#.#.#.#.#.#.#.#.#.#######',
  '........#.##.##....##.#..........',
  '##.##.#..###.##.#####.###.#.....#',
  '#..##...##..####..##.##..#..##..#',
  '###.###...##.#.####..###..##..###',
  '##..#....####...###.#..##...###..',
  '.#.#..####.##..###..#.#####..#..#',
  '####.#..#.....###.....#......#.##',
  '#..#####...##.###..##.#....####..',
  '.#.....###.#....#.#.#..#.#...####',
  '#...####.##..####...#..##.#.####.',
  '.##..#.#.#.##..#..######.##.#.#.#',
  '#..#.##....#.###...#.#.#..#.#####',
  '#...##.###..###.#.........#..##..',
  '.#...##.....#...##.#..####....###',
  '###.#...#.#....#......####..###.#',
  '#.#..####...#.###...##.####.#.###',
  '#...#..#.##...#.##....##..#.#.#..',
  '#####.##..#...###..##.#.#####.#..',
  '........#...##.####.#.#.#...#..##',
  '#######..#.....#.#.#..#.#.#.#.#..',
  '#.....#...#.#.##..#....##...#.##.',
  '#.###.#.#..#####..###..#######..#',
  '#.###.#.##.#..#...##...##..#.....',
  '#.###.#..#..#..###.###.###.##.#.#',
  '#.....#.####.##...###.#.......###',
  '#######.#.####.######.#.##.###...',
] as const;

const render = (qr: { modules: readonly (readonly boolean[])[] }) =>
  qr.modules.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));

describe('QR encoder — field waybill golden vector', () => {
  it('reproduces a real carrier waybill QR module for module', () => {
    const qr = encodeQr(FIELD_AWB_PAYLOAD, { errorCorrection: 'L', mode: 'byte', mask: 6 });
    expect(qr.version).toBe(4);
    expect(qr.size).toBe(33);
    expect(render(qr)).toEqual([...FIELD_AWB_MATRIX]);
  });

  it('chooses the same mask the carrier system chose, unprompted', () => {
    // The penalty rules are the only thing selecting the mask here, so agreeing
    // with an independent implementation on a non-trivial payload is evidence
    // the scoring is right and not merely self-consistent.
    expect(encodeQr(FIELD_AWB_PAYLOAD, { errorCorrection: 'L' }).mask).toBe(6);
  });
});

describe('QR encoder', () => {
  const TN = 'AVC-2026-000458';

  it('encodes a tracking number in alphanumeric mode at version 1', () => {
    const qr = encodeQr(TN);
    expect(qr.mode).toBe('alphanumeric');
    expect(qr.errorCorrection).toBe('M');
    expect(qr.version).toBe(1);
    expect(qr.size).toBe(21);
  });

  it('picks the tightest mode a payload fits in', () => {
    expect(bestMode('0031800756')).toBe('numeric');
    expect(bestMode('AVC-2026-000458')).toBe('alphanumeric');
    expect(bestMode('Gampaha Town')).toBe('byte');
  });

  it('refuses a mode the payload does not fit in', () => {
    expect(() => encodeQr('Gampaha', { mode: 'alphanumeric' })).toThrow(QrError);
    expect(() => encodeQr('AVC-1', { mode: 'numeric' })).toThrow(QrError);
    expect(() => encodeQr('')).toThrow(QrError);
  });

  it('grows the version with the payload and refuses what a label cannot carry', () => {
    expect(encodeQr('A'.repeat(20), { errorCorrection: 'M' }).version).toBeLessThan(
      encodeQr('A'.repeat(200), { errorCorrection: 'M' }).version,
    );
    expect(() => encodeQr('A'.repeat(5000))).toThrow(QrError);
  });

  it('places the three finder patterns and the dark module', () => {
    const rows = render(encodeQr(TN));
    const size = rows.length;
    for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
      expect(rows[top]!.slice(left, left + 7)).toBe('#######');
      expect(rows[top + 3]!.slice(left, left + 7)).toBe('#.###.#');
    }
    // Absent, most scanners still read the code and a few reject it outright.
    expect(rows[size - 8]![8]).toBe('#');
    // Timing patterns alternate, starting and ending dark.
    expect(rows[6]!.slice(8, size - 8)).toMatch(/^(#\.)*#$/);
  });

  it('computes format information matching the published BCH values', () => {
    // The first is the standard's published value; the second is the one read
    // straight off the field waybill above. Together they pin the BCH remainder
    // and the 0x5412 mask constant.
    expect(formatInformation('L', 0)).toBe(0b111011111000100);
    expect(formatInformation('L', 6)).toBe(0b110110001000001);
    expect(formatInformation('H', 7)).toBe(0b000100000111011);
  });

  it('scores a blank field as heavily penalised', () => {
    const blank = Array.from({ length: 21 }, () => new Array<boolean>(21).fill(false));
    expect(penalty(blank)).toBeGreaterThan(penalty(encodeQr(TN).modules));
  });
});

describe('QR SVG', () => {
  const TN = 'AVC-2026-000458';

  it('sizes the canvas to the modules plus a four-module quiet zone', () => {
    const svg = qrToSvg(TN, { moduleSize: 4, quietZoneModules: 4 });
    const side = Number(/width="([\d.]+)"/.exec(svg)![1]);
    expect(side).toBe((21 + 8) * 4);
    expect(svg).toContain(`viewBox="0 0 ${side} ${side}"`);
  });

  it('merges adjacent dark modules into runs rather than one rect each', () => {
    const rects = qrToSvg(TN).match(/<rect/g)!.length;
    // One background rect plus the runs. A per-module render of a version 1
    // code is well over 200; runs cut that by more than half, and abutting
    // rects are what leave hairlines in Chromium's PDF output.
    expect(rects).toBeLessThan(120);
  });

  it('references nothing off the page — a label renders with no network', () => {
    const svg = qrToSvg(TN).replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(svg).not.toMatch(/https?:|xlink:href|<image|url\(/);
  });

  it('escapes the aria label', () => {
    expect(qrToSvg('A<B>C', { mode: 'byte' })).toContain('A&lt;B&gt;C');
  });
});
