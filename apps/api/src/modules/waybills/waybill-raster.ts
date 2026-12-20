import { existsSync } from 'node:fs';
import path from 'node:path';
import * as jsqr from 'jsqr';
import { createCanvas, DOMMatrix, ImageData as NodeImageData, Path2D } from '@napi-rs/canvas';

/**
 * A carrier's waybill page, turned into dots.
 *
 * A thermal printer takes a bitmap, not a PDF, and the page must not be
 * re-typeset on the way — Daraz's hub scans the page Daraz drew, and anything
 * rebuilt from its text is a parcel they cannot act on. So the page is
 * rendered exactly as it is and thresholded to one bit.
 *
 * Rendering happens here rather than on the phone for three reasons: it runs
 * once per waybill instead of once per print, the app stays free of a 1.8 MB
 * PDF engine, and the result can be looked at from a screenshot harness before
 * anyone spends a roll of paper on it.
 *
 * Nothing about what the page *says* is read here. That is `waybill-pdf.ts`,
 * and it is knowledge, not output.
 */

/** Below this threshold a pixel is ink. Generous, because thin strokes fade first. */
const INK = 186;

export interface PageRaster {
  readonly width: number;
  readonly height: number;
  /** Rows packed MSB-first, one bit per dot, 1 = ink — the GS v 0 layout. */
  readonly data: Buffer;
  /**
   * Whatever the carrier's own QR code on the page says, read back off the
   * rendered pixels.
   *
   * Read rather than reconstructed. Daraz packs the waybill number, the hub
   * routing code, the COD flag, the city and the address into one string in an
   * order that is theirs; guessing at that format and printing the guess would
   * be putting our data on their label. Decoding the symbol we just drew gives
   * the exact payload, and reprinting it larger changes nothing but its size.
   */
  readonly qrText: string | null;
}

/**
 * pdf.js asks for canvases of its own for patterns and transparency groups,
 * and by default looks for the browser's. It is handed this instead, which is
 * the whole reason a headless Chromium is not in the dependency list.
 */
class NodeCanvasFactory {
  create(width: number, height: number) {
    const canvas = createCanvas(Math.max(1, width | 0), Math.max(1, height | 0));
    return { canvas, context: canvas.getContext('2d') };
  }

  reset(wrapper: { canvas: { width: number; height: number } }, width: number, height: number) {
    wrapper.canvas.width = Math.max(1, width | 0);
    wrapper.canvas.height = Math.max(1, height | 0);
  }

  destroy(wrapper: { canvas: { width: number; height: number } | null; context: unknown }) {
    if (wrapper.canvas) { wrapper.canvas.width = 0; wrapper.canvas.height = 0; }
    wrapper.canvas = null;
    wrapper.context = null;
  }
}

let ready = false;
/** pdf.js reaches for these as globals; Node has none of them. */
function installGlobals(): void {
  if (ready) return;
  const g = globalThis as Record<string, unknown>;
  g.Path2D ??= Path2D;
  g.DOMMatrix ??= DOMMatrix;
  g.ImageData ??= NodeImageData;
  ready = true;
}

let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null = null;

/**
 * Where pdf.js finds the Base-14 fonts.
 *
 * A PDF may name Helvetica or Times without embedding it, on the assumption
 * that every reader has them. A server has none, and without this the text
 * simply does not appear — a waybill with a blank address block that looks
 * like a rendering bug and is really a missing font file. The carrier's own
 * waybills embed their fonts, so this is the case nobody would have found
 * until a second carrier was added.
 */
export function standardFontsDir(): string {
  // Resolved from the working directory rather than from this module's own
  // URL: the API runs from apps/api under systemd, from the repository root
  // in tests, and `import.meta.url` is not the same thing under both.
  // npm hoists pdfjs-dist to the workspace root, hence the climb.
  const candidates = [
    'node_modules/pdfjs-dist/standard_fonts/',
    '../../node_modules/pdfjs-dist/standard_fonts/',
    '../../../node_modules/pdfjs-dist/standard_fonts/',
  ].map((rel) => path.resolve(process.cwd(), rel));
  return `${candidates.find((dir) => existsSync(dir)) ?? candidates[0]}${path.sep}`;
}

/**
 * Renders one page to a one-bit bitmap `dots` wide.
 *
 * `disableFontFace` makes pdf.js draw embedded fonts as paths rather than
 * handing them to a font engine, so the output does not depend on what fonts
 * happen to be installed on the server — and a waybill rendered today matches
 * one rendered after the next apt upgrade.
 */
export async function rasterisePage(pdf: Buffer, dots: number, pageNumber = 1): Promise<PageRaster> {
  installGlobals();
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');

  const factory = new NodeCanvasFactory();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdf),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    standardFontDataUrl: standardFontsDir(),
    CanvasFactory: NodeCanvasFactory as never,
  }).promise;

  try {
    const page = await doc.getPage(pageNumber);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: dots / natural.width });
    const width = Math.round(viewport.width);
    const height = Math.round(viewport.height);

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    // Paper first. A PDF page is transparent where nothing was drawn, and
    // transparent thresholds to ink.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    await page.render({ canvasContext: ctx as never, viewport }).promise;
    page.cleanup();

    const px = ctx.getImageData(0, 0, width, height).data;
    const bytesPerRow = Math.ceil(width / 8);
    const data = Buffer.alloc(bytesPerRow * height);
    for (let y = 0; y < height; y++) {
      const row = y * bytesPerRow;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const alpha = px[i + 3]! / 255;
        const lum = (0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]!) * alpha + 255 * (1 - alpha);
        if (lum < INK) data[row + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
    return { width, height, data, qrText: readQr(px, width, height) };
  } finally {
    await doc.destroy();
  }
}

/**
 * The carrier's QR, read off the page we just rendered.
 *
 * Reads the greyscale pixels rather than the thresholded ones: a decoder does
 * its own binarisation and does it better, having the whole image to judge
 * from. Returns null rather than throwing — a waybill whose QR cannot be read
 * still prints, it just does not get a larger copy of it.
 */
function readQr(px: Uint8ClampedArray, width: number, height: number): string | null {
  try {
    type Point = { x: number; y: number };
    // jsqr ships a CommonJS default export; under NodeNext that arrives as
    // the namespace, so the callable has to be reached through it.
    const decode = ((jsqr as unknown as { default?: typeof jsqr }).default ?? jsqr) as unknown as
      (data: Uint8ClampedArray, w: number, h: number) => { data?: string; location?: Record<string, Point> } | null;
    const found = decode(new Uint8ClampedArray(px.buffer, px.byteOffset, px.length), width, height);
    return found?.data?.trim() || null;
  } catch {
    return null;
  }
}
