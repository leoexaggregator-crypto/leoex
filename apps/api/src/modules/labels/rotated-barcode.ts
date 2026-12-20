import { encode, encodeCompact } from './code128.js';

/**
 * A Code 128 turned ninety degrees, as an exact one-bit bitmap.
 *
 * The arithmetic that forces this: a nineteen-character waybill is 244
 * modules, and a 58 mm roll is 384 dots across. Printed the normal way each
 * module gets 1.5 dots, and a bar cannot be a fraction of a dot — the
 * rasteriser rounds each one up or down and the symbol stops decoding. Reading
 * the pixels back out of a rendered Daraz waybill confirms it: unreadable at
 * 384 dots, unreadable at 576, readable only from 832 up, which is a 100 mm
 * label printer.
 *
 * Turned sideways the modules run along the paper feed, which has no limit, so
 * each one can have two or three whole dots; the bar height then runs across
 * the paper, where 384 dots is generous. A scanner does not care which way the
 * bars point.
 *
 * Generated arithmetically rather than drawn, because the rounding a
 * rasteriser introduces is the entire reason the page's own bars stop
 * scanning. Every module here is exactly the width it should be.
 *
 * The value is the carrier's, unchanged. This prints the same number the
 * carrier printed, at a density a scanner can actually read.
 */

export interface RotatedBarcode {
  readonly width: number;
  readonly height: number;
  /** Rows packed MSB-first, one bit per dot, 1 = ink — the GS v 0 layout. */
  readonly data: Buffer;
  readonly value: string;
  readonly dotsPerModule: number;
  /** Dots each bar was printed thin by. */
  readonly spread: number;
  /** Millimetres of paper this costs at 203 dpi, for the caller to think about. */
  readonly paperMm: number;
}

export interface RotatedBarcodeOptions {
  /** Printable width of the paper, in dots. */
  readonly dots?: number;
  /**
   * Dots per module. Two is 0.25 mm at 203 dpi, which is inside what a
   * handheld scanner is specified to read; one is not, and three only buys
   * margin at the cost of a third more paper.
   */
  readonly dotsPerModule?: number;
  /** How far the bars run across the paper. */
  readonly barLength?: number;
  /** Modules of blank paper before and after. Scanners need it; ten is standard. */
  readonly quietModules?: number;
  /**
   * Dots taken off every bar and given to the gap after it.
   *
   * A thermal head burns wider than the dots it is sent — each bar spreads
   * about a dot into the gaps either side — so bars drawn at their exact width
   * come off the roll fat and run into each other. Printing them a dot thin is
   * the standard bar-width reduction; the bar-to-bar distance a scanner
   * measures is unchanged. A bar never goes below one dot.
   */
  readonly inkSpread?: number;
  /** Use code set C for digit runs — the same value in fewer modules. */
  readonly compact?: boolean;
}

export function rotatedCode128(value: string, options: RotatedBarcodeOptions = {}): RotatedBarcode {
  const dots = options.dots ?? 384;
  const perModule = Math.max(1, Math.min(8, Math.round(options.dotsPerModule ?? 2)));
  const quiet = (options.quietModules ?? 10) * perModule;
  const barLength = Math.max(32, Math.min(dots, options.barLength ?? Math.round(dots * 0.7)));
  const spread = Math.max(0, Math.min(perModule - 1, Math.round(options.inkSpread ?? 0)));

  const { modules } = options.compact ? encodeCompact(value) : encode(value);
  const height = modules.reduce((a, b) => a + b, 0) * perModule + quiet * 2;
  const bytesPerRow = Math.ceil(dots / 8);
  const data = Buffer.alloc(bytesPerRow * height);
  const left = Math.max(0, Math.floor((dots - barLength) / 2));

  let row = quiet;
  let ink = true; // Code 128 starts on a bar.
  for (const m of modules) {
    const span = m * perModule;
    if (ink) {
      // The dots shaved off the end of the bar simply stay paper, so the next
      // bar still starts exactly where the symbol says it does.
      for (let i = 0; i < span - spread; i++) {
        const base = (row + i) * bytesPerRow;
        for (let x = left; x < left + barLength; x++) data[base + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
    row += span;
    ink = !ink;
  }

  return { width: dots, height, data, value, dotsPerModule: perModule, spread, paperMm: Math.round(height / 8) };
}

export interface RasterPart {
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;
}

/**
 * Cuts a sideways barcode into pieces that each end in the middle of a gap.
 *
 * The app sends a bitmap to the printer in bands of 128 rows, and a cheap
 * printer stops between bands while the next one arrives. A stop leaves a
 * hairline where the head picks up again. Sideways, the bars run the same way
 * as that hairline, so a stop that lands inside a bar splits it into two thin
 * bars — the owner's "lines separating" — and the symbol no longer decodes.
 *
 * Each piece is sent as its own raster block, so the app's banding restarts at
 * every piece and every stop falls on white paper. A hairline in a gap is
 * invisible. Pieces stay under `maxRows`, so no band boundary is left inside.
 */
export function splitAtGaps(bar: RasterPart, maxRows = 120): RasterPart[] {
  const bytesPerRow = Math.ceil(bar.width / 8);
  const white = (y: number) => {
    for (let i = y * bytesPerRow; i < (y + 1) * bytesPerRow; i++) if (bar.data[i]) return false;
    return true;
  };
  const parts: RasterPart[] = [];
  let top = 0;
  while (top < bar.height) {
    if (bar.height - top <= maxRows) { parts.push(slice(bar, top, bar.height)); break; }
    // The middle of the widest white run in the last half of the allowance.
    let best = -1; let bestLen = 0;
    let y = top + Math.floor(maxRows / 2);
    const limit = top + maxRows;
    while (y < limit) {
      if (!white(y)) { y++; continue; }
      const from = y;
      while (y < bar.height && white(y)) y++;
      const len = y - from;
      const cut = Math.min(limit, from + Math.floor(len / 2));
      if (len >= 2 && len > bestLen && cut > from) { best = cut; bestLen = len; }
    }
    // No gap in reach cannot happen with Code 128 (no bar is wider than four
    // modules) at any sane allowance; cut straight if it ever does.
    const end = best > top ? best : limit;
    parts.push(slice(bar, top, end));
    top = end;
  }
  return parts;
}

function slice(bar: RasterPart, from: number, to: number): RasterPart {
  const bytesPerRow = Math.ceil(bar.width / 8);
  return { width: bar.width, height: to - from, data: Buffer.from(bar.data.subarray(from * bytesPerRow, to * bytesPerRow)) };
}
