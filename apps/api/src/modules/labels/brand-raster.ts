import { inflateSync } from 'node:zlib';
import { LEOEX_LABEL_LOGO } from './brand-logo.js';

/**
 * The LEOEX wordmark as roll-printer dots.
 *
 * The sheet label draws the same artwork through an <img>. A roll printer has
 * no image decoder, so the one-bit PNG is decoded here and resampled to the
 * width the strip gives it, then packed the way `GS v 0` wants it. Decoded by
 * hand rather than through a canvas: the file is a fixed 1-bit greyscale PNG
 * we own, and a native canvas binary is a lot to load for one logo.
 */
export interface BrandRaster {
  readonly width: number;
  readonly height: number;
  /** Rows packed MSB-first, one bit per dot, 1 = ink. */
  readonly data: Buffer;
}

interface Bitmap { width: number; height: number; ink: Uint8Array }

let source: Bitmap | null = null;

/** Reads the 1-bit greyscale PNG in brand-logo.ts. Anything else is a mistake in that file. */
function decode(): Bitmap {
  if (source) return source;
  const png = Buffer.from(LEOEX_LABEL_LOGO.slice(LEOEX_LABEL_LOGO.indexOf(',') + 1), 'base64');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png[24] !== 1 || png[25] !== 0 || png[28] !== 0) throw new Error('brand logo must be a non-interlaced 1-bit greyscale PNG');

  const idat: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const len = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = Math.ceil(width / 8);
  const rows = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      // Filter maths at one byte per pixel-group, which is what a bit depth
      // below 8 uses.
      const a = i > 0 ? out[i - 1]! : 0;
      const b = prev[i]!;
      const c = i > 0 ? prev[i - 1]! : 0;
      const x = line[i]!;
      let v: number;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`brand logo: unknown PNG filter ${filter}`);
      }
      out[i] = v & 0xff;
    }
    out.copy(rows, y * stride);
    prev = out;
  }

  // In greyscale 0 is black, so a clear bit is ink.
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) ink[y * width + x] = (rows[y * stride + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 0 : 1;
  }
  source = { width, height, ink };
  return source;
}

/**
 * The wordmark `logoDots` wide, centred on a strip `dots` wide.
 *
 * Downsampled by area: a dot is ink when enough of the source pixels under it
 * are. The threshold sits under half because thin strokes — the speed lines,
 * the letters of DELIVERY — are what a straight majority vote erases first.
 */
export function brandRaster(dots: number, logoDots = Math.round(dots * 0.72), { above = 12, below = 14 } = {}): BrandRaster {
  const src = decode();
  const width = Math.max(16, Math.min(dots, logoDots));
  const scale = src.width / width;
  const drawn = Math.max(1, Math.round(src.height / scale));
  // Clear paper above and below: the tear bar sits right over the top of a
  // strip, and the carrier's name directly under the wordmark reads as part of it.
  const height = above + drawn + below;
  const bytesPerRow = Math.ceil(dots / 8);
  const data = Buffer.alloc(bytesPerRow * height);
  const left = Math.floor((dots - width) / 2);

  for (let y = 0; y < drawn; y++) {
    const y0 = Math.floor(y * scale);
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.floor((y + 1) * scale)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * scale);
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.floor((x + 1) * scale)));
      let on = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) on += src.ink[sy * src.width + sx]!;
      if (on / ((y1 - y0) * (x1 - x0)) >= 0.35) {
        const px = left + x;
        data[(above + y) * bytesPerRow + (px >> 3)]! |= 0x80 >> (px & 7);
      }
    }
  }
  return { width: dots, height, data };
}
