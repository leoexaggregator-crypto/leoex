import { PDFDocument } from 'pdf-lib';
import { parseWaybillFields, toLines, type TextItem, type WaybillFields } from './waybill-fields.js';

/**
 * Reading a carrier's waybill without changing it.
 *
 * Daraz Express issues its own waybill and its hub will not act on anything
 * else — the barcode, the routing code and the layout are theirs. So nothing
 * here re-draws a waybill. It reads the text layer to learn two things the
 * platform needs and cannot otherwise get: which of our shipments the page
 * belongs to, and what waybill number the carrier assigned it. That number was
 * previously typed in by hand, and typing it is what used to hold up the
 * seller's label.
 *
 * Rendering happens elsewhere and always by rasterising the page. A page the
 * carrier drew is the only page their hub accepts.
 */

export interface WaybillPage {
  /** 0-based, as it sat in the uploaded file. */
  readonly index: number;
  /** The carrier's waybill number — Daraz prints it as "Tracking Number". */
  readonly awb: string | null;
  /** Our tracking number — Daraz prints it as "Order Number", because to them we are the shipper. */
  readonly orderNumber: string | null;
  /** The hub sort code, printed large. Meaningless to us, essential to them. */
  readonly routingCode: string | null;
  readonly isCod: boolean | null;
  readonly widthPt: number;
  readonly heightPt: number;
  /** Everything the page says, whitespace collapsed. */
  readonly text: string;
  /**
   * The page read as fields rather than as a run of words.
   *
   * This is what a roll printer gets set from: an A6 page squeezed onto 58 mm
   * is two-millimetre type, so the details are lifted off and printed again,
   * large. See `waybill-fields.ts`.
   */
  readonly fields: WaybillFields;
}

/** pdf.js is ESM-only and heavy; loaded once, on the first upload rather than at boot. */
let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null = null;
async function loadPdfjs(): Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> {
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

/**
 * Reads every page's text layer.
 *
 * `isEvalSupported: false` matters: pdf.js will otherwise compile pieces of a
 * PDF's font programs with `Function`, and this file is fed whatever an admin
 * drops on the upload screen.
 */
export async function readWaybillPages(pdf: Buffer): Promise<WaybillPage[]> {
  const { getDocument } = await loadPdfjs();
  const doc = await getDocument({
    data: new Uint8Array(pdf),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  }).promise;

  const pages: WaybillPage[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const view = page.getViewport({ scale: 1 });
      // PDF y grows upwards; everything downstream thinks in reading order.
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const t = (item as { transform: number[] }).transform;
        items.push({ text: item.str, x: t[4] ?? 0, y: view.height - (t[5] ?? 0), size: Math.abs(t[3] ?? 0) });
      }
      const lines = toLines(items);
      const fields = parseWaybillFields(lines);
      const text = lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
      pages.push({
        index: i - 1,
        awb: fields.awb,
        orderNumber: fields.orderNumber,
        routingCode: fields.routingCode,
        isCod: fields.isCod,
        widthPt: Math.round(view.width * 100) / 100,
        heightPt: Math.round(view.height * 100) / 100,
        text,
        fields,
      });
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return pages;
}

/**
 * Lifts one page out into a PDF of its own.
 *
 * A Daraz bulk print is one file of fifty parcels, and fifty sellers must not
 * each download all fifty waybills to print one. Splitting on upload also
 * means "this parcel's waybill" is a single file everywhere downstream, with
 * no page index to carry around and get wrong.
 */
export async function extractPage(pdf: Buffer, index: number): Promise<Buffer> {
  const source = await PDFDocument.load(pdf, { ignoreEncryption: true });
  if (index < 0 || index >= source.getPageCount()) {
    throw new RangeError(`Page ${index} is outside a ${source.getPageCount()}-page document`);
  }
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(source, [index]);
  out.addPage(page);
  return Buffer.from(await out.save({ useObjectStreams: false }));
}
