import { encodeQr, type QrErrorCorrection } from './qr.js';

/**
 * A QR code as an exact one-bit bitmap, sized in millimetres of paper.
 *
 * The carrier's own QR is printed on its waybill at about 15 mm, which is what
 * fits beside the address block on a 100 mm label. Rasterised down to a 58 mm
 * roll it still scans — but it is small, and a phone held over a counter in
 * poor light is not a warehouse scanner on a rail. Reprinting the same payload
 * larger costs a few centimetres of paper and makes it read first time.
 *
 * Built arithmetically rather than drawn, for the same reason the sideways
 * barcode is: every module lands on whole dots, so nothing depends on where a
 * rasteriser decided to round.
 */

/** A thermal head at 203 dpi puts eight dots in a millimetre. */
export const DOTS_PER_MM = 8;

export interface QrRaster {
  readonly width: number;
  readonly height: number;
  /** Rows packed MSB-first, one bit per dot, 1 = ink — the GS v 0 layout. */
  readonly data: Buffer;
  /** What the symbol actually measures, once modules were rounded to whole dots. */
  readonly sizeMm: number;
  readonly modules: number;
  readonly dotsPerModule: number;
  /** Blank margin left either side of the symbol, in modules. */
  readonly sideModules: number;
}

export interface QrRasterOptions {
  /** Printable width of the paper, in dots. The bitmap is this wide. */
  readonly dots?: number;
  /** How big the symbol should come out. Rounded to whole dots per module. */
  readonly sizeMm?: number;
  /** Blank modules above and below. Four is what the QR specification asks for. */
  readonly quietModules?: number;
  /**
   * The least margin, in modules, left either side of the symbol.
   *
   * A 58 mm roll prints 48 mm wide, and a 40 mm symbol with a full four-module
   * margin each side needs very nearly all of it. Two modules is what every
   * scanner in practice reads, and holding out for four here would cost the
   * size that was asked for. Above and below the margin is free, so it stays
   * at four.
   */
  readonly minSideModules?: number;
  readonly errorCorrection?: QrErrorCorrection;
}

export function qrRaster(text: string, options: QrRasterOptions = {}): QrRaster {
  const dots = options.dots ?? 384;
  const quietModules = options.quietModules ?? 4;
  const minSide = options.minSideModules ?? 2;
  const wanted = Math.round((options.sizeMm ?? 40) * DOTS_PER_MM);

  const qr = encodeQr(text, { errorCorrection: options.errorCorrection ?? 'M' });
  const n = qr.size;

  // Whole dots per module, and never so many that the symbol plus the margin
  // either side runs off the paper — a QR against the paper edge does not scan.
  const room = Math.floor(dots / (n + minSide * 2));
  const dotsPerModule = Math.max(1, Math.min(room || 1, Math.round(wanted / n)));

  const quiet = quietModules * dotsPerModule;
  const side = n * dotsPerModule;
  const height = side + quiet * 2;
  const bytesPerRow = Math.ceil(dots / 8);
  const data = Buffer.alloc(bytesPerRow * height);
  const left = Math.max(0, Math.floor((dots - side) / 2));

  for (let row = 0; row < n; row++) {
    const line = qr.modules[row]!;
    for (let col = 0; col < n; col++) {
      if (!line[col]) continue;
      const x0 = left + col * dotsPerModule;
      const y0 = quiet + row * dotsPerModule;
      for (let dy = 0; dy < dotsPerModule; dy++) {
        const base = (y0 + dy) * bytesPerRow;
        for (let x = x0; x < x0 + dotsPerModule; x++) data[base + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
  }

  return {
    width: dots,
    height,
    data,
    sizeMm: Math.round((side / DOTS_PER_MM) * 10) / 10,
    modules: n,
    dotsPerModule,
    sideModules: Math.round(((dots - side) / 2 / dotsPerModule) * 10) / 10,
  };
}
