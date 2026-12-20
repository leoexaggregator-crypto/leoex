import { format, type Money } from '@avc/money';
import type { LabelData } from './label-template.js';
import { brandRaster } from './brand-raster.js';
import { rotatedCode128, splitAtGaps } from './rotated-barcode.js';
import { DOTS_PER_MM, qrRaster } from './qr-raster.js';
import { encodeQr } from './qr.js';
import type { ReceiptData } from './receipt-template.js';

/**
 * A receipt or label expressed as printer-independent blocks.
 *
 * The HTML templates next door answer "how does this look on a sheet". A
 * roll printer answers a different question: it has one column of a fixed
 * character width, no page, no CSS, and a command set from 1990. Rendering the
 * HTML to it is not possible, and rendering it in the phone app would put the
 * layout — what a line says, what is bold, what order the totals come in — in
 * a bundle that only changes when someone installs a new APK.
 *
 * So the server decides the layout and emits blocks; the app turns blocks into
 * ESC/POS bytes. Wording, column widths and wrapping deploy with the API. The
 * byte encoder in the app is generic and should almost never need to change.
 *
 * Everything this module writes itself is ASCII. Text that came from a person
 * — a name, an address, a note — may be Sinhala or Tamil, which no thermal
 * printer has a character set for; `complexScript` tells the app to render the
 * document as a bitmap instead of as characters.
 */

export type PrintAlign = 'left' | 'center' | 'right';

export type PrintBlock =
  /** One or more already-wrapped lines. `size` 2 is double height and width. */
  | { readonly kind: 'text'; readonly lines: readonly string[]; readonly align?: PrintAlign; readonly bold?: boolean; readonly size?: 1 | 2; readonly invert?: boolean; readonly small?: boolean }
  /** A section title. Dashes to the margin in text mode, a drawn rule as a bitmap. */
  | { readonly kind: 'heading'; readonly text: string }
  /** A label on the left and an amount hard against the right margin. */
  | { readonly kind: 'row'; readonly left: string; readonly right: string; readonly bold?: boolean; readonly indent?: boolean }
  | { readonly kind: 'rule' }
  | { readonly kind: 'feed'; readonly lines: number }
  | { readonly kind: 'barcode'; readonly value: string; readonly height?: number; readonly hri?: boolean; readonly module?: number }
  | { readonly kind: 'qr'; readonly value: string; readonly scale?: number }
  /**
   * A bitmap the server built: rows packed MSB-first, one bit per dot, base64.
   *
   * This is how a carrier's own waybill reaches the paper — rendered whole and
   * never re-typeset, because a hub scans the page the carrier drew and a page
   * we rebuilt is a parcel they cannot act on.
   */
  | { readonly kind: 'raster'; readonly width: number; readonly height: number; readonly data: string }
  | { readonly kind: 'cut' };

export interface PrintDoc {
  /** Shown in the app's print toast and used as the Android print job name. */
  readonly title: string;
  readonly kind: 'receipt' | 'label' | 'waybill';
  readonly widthMm: number;
  /** Characters per line in the printer's built-in font A. */
  readonly cols: number;
  /** Printable width in dots — what the bitmap path renders to. */
  readonly dots: number;
  readonly blocks: readonly PrintBlock[];
  /** True when any line holds a character a thermal font cannot print. */
  readonly complexScript: boolean;
}

/** Paper profiles. Width in dots is the printable area, not the paper. */
const PROFILES: Readonly<Record<number, { cols: number; dots: number }>> = {
  58: { cols: 32, dots: 384 },
  80: { cols: 48, dots: 576 },
};

export type PaperWidth = 58 | 80;

export function paperProfile(widthMm: number): { cols: number; dots: number } {
  return PROFILES[widthMm] ?? PROFILES[58]!;
}

// ── text helpers ──────────────────────────────────────────────────────────

/**
 * Greedy wrap to `cols`, breaking inside a word only when the word itself is
 * longer than a line — a 34-character email address must not silently lose its
 * tail, and an address is unreadable if it does.
 */
export function wrap(text: string, cols: number): string[] {
  const out: string[] = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > cols) {
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, cols));
        w = w.slice(cols);
      }
      if (!line) line = w;
      else if (line.length + 1 + w.length <= cols) line += ` ${w}`;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  // A single empty paragraph is an empty document, not a blank line.
  return out.length === 1 && out[0] === '' ? [] : out;
}

/** Anything a built-in thermal font has no glyph for. */
const NON_PRINTABLE = /[^\x20-\x7E\n]/;

function scanComplex(blocks: readonly PrintBlock[]): boolean {
  return blocks.some((b) => {
    if (b.kind === 'text') return b.lines.some((l) => NON_PRINTABLE.test(l));
    if (b.kind === 'row') return NON_PRINTABLE.test(b.left) || NON_PRINTABLE.test(b.right);
    if (b.kind === 'heading') return NON_PRINTABLE.test(b.text);
    return false;
  });
}

function doc(kind: 'receipt' | 'label' | 'waybill', title: string, widthMm: PaperWidth, blocks: readonly PrintBlock[]): PrintDoc {
  const { cols, dots } = paperProfile(widthMm);
  const clean = blocks.filter((b) => b.kind !== 'text' || b.lines.length > 0);
  return { title, kind, widthMm, cols, dots, blocks: clean, complexScript: scanComplex(clean) };
}

function weight(grams: number): string {
  return grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : `${grams} g`;
}

/** `2026-09-12 14:32` in Sri Lanka time — the only clock a counter argues from. */
function stamp(at: Date): string {
  const local = new Date(at.getTime() + 5.5 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${local.getUTCFullYear()}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())} ${p(local.getUTCHours())}:${p(local.getUTCMinutes())}`;
}

const heading = (text: string): PrintBlock => ({ kind: 'heading', text });

const money0 = (m: Money | null | undefined, symbol: string): string => (m ? format(m, symbol) : '');

/**
 * How wide one Code 128 module may be, in printer dots, on this paper.
 *
 * The symbol grows linearly with the payload — start, data, checksum and stop
 * come to `11 x len + 35` modules, and a scanner needs a 10-module quiet zone
 * on each side. A 15-character tracking number is therefore 220 modules, or
 * 440 dots at the usual two dots per module, on paper 384 dots wide.
 *
 * An ESC/POS printer does not scale a barcode to fit. It refuses to print one
 * wider than the head, so the receipt comes out with a blank gap where the
 * bars should be — the same failure `code128.ts` has a `maxWidth` to prevent
 * on the sheet label. Narrower always beats absent: this picks the widest
 * module that fits and drops to a single dot when it must, which is a 0.125 mm
 * bar at 203 dpi. That is thin for a hand scanner, which is why the caller
 * prints taller bars when it happens and why the QR code beside it carries the
 * same number.
 */
export function barcodeModule(value: string, dots: number): number {
  const needed = 11 * value.length + 35 + 20;
  return Math.max(1, Math.min(4, Math.floor(dots / needed)));
}

/** The bars, sized to the paper rather than to a hopeful constant. */
function bars(value: string, dots: number, opts: { hri?: boolean } = {}): PrintBlock {
  const module = barcodeModule(value, dots);
  // Height buys back some of what a one-dot module loses: a taller bar gives a
  // hand scanner more chances to find a clean scan line across it.
  return { kind: 'barcode', value, module, height: module === 1 ? 90 : 60, hri: opts.hri ?? false };
}

/**
 * How big a QR on a roll should come out, in millimetres.
 *
 * The tracking QR was printed at four dots a module, which is 14.5 mm for a
 * tracking URL — the size a warehouse scanner held on a rail is built for. The
 * thing that actually reads this one is a phone, handheld, in shop light, over
 * thermal paper that is already curling, and that wants roughly twice as much
 * before it locks on. Thirty millimetres is what reads first time; on a 58 mm
 * roll it costs about a centimetre and a half of paper, which is cheaper than
 * a customer who gives up and telephones the counter instead.
 */
const QR_TARGET_MM = 30;

/**
 * The least clear paper left either side of a QR, in modules.
 *
 * The specification asks for four. Two is what every scanner in practice
 * reads, and on 58 mm paper holding out for four would cost the size this is
 * all about — the same trade `qrRaster` makes for the carrier's QR.
 */
const QR_SIDE_MODULES = 2;

/**
 * The module size used when the symbol cannot be measured.
 *
 * Four dots a module is what these QRs were printed at before they were sized
 * to the paper: small, but it fits any payload a printer will accept on 58 mm,
 * which is the right answer when the alternative is a print that fails.
 */
const QR_UNMEASURED_MODULE = 4;

/**
 * Dots per module for a QR the printer draws itself.
 *
 * Measured off the real encoder rather than assumed, for the same reason
 * `barcodeModule` measures the bars: the symbol grows with the payload, an
 * ESC/POS printer does not scale one to fit the head, and a module size that
 * suits a bare tracking number runs a tracking URL off the edge of the paper.
 * `GS ( k` takes 1 to 16.
 */
export function qrModule(text: string, dots: number, sizeMm: number = QR_TARGET_MM): number {
  // Our encoder stops at version 10, which is far more than a tracking URL
  // needs; the printer's own encoder has its own limits. If the symbol cannot
  // be measured here the print still has to come out, so it falls back to the
  // module size this code shipped with rather than throwing on the way to the
  // paper.
  let modules: number;
  try {
    modules = encodeQr(text, { errorCorrection: 'M' }).size;
  } catch {
    return QR_UNMEASURED_MODULE;
  }
  const room = Math.floor(dots / (modules + QR_SIDE_MODULES * 2));
  const wanted = Math.round((sizeMm * DOTS_PER_MM) / modules);
  return Math.max(1, Math.min(16, room || 1, wanted));
}

/** The tracking QR, as large as this paper will carry it. */
const trackQr = (value: string, dots: number): PrintBlock =>
  ({ kind: 'qr', value, scale: qrModule(value, dots) });

// ── the counter receipt ───────────────────────────────────────────────────

/**
 * What the person who handed the parcel over walks away holding.
 *
 * The order is the order they read it in: who took the parcel, which parcel,
 * where it is going, what it cost, and — largest thing on the paper — what the
 * rider will ask the recipient for. The last number is the one that starts
 * arguments, so it is the one that is impossible to misread.
 */
export function buildReceiptDoc(data: ReceiptData, widthMm: PaperWidth = 58): PrintDoc {
  const { cols, dots } = paperProfile(widthMm);
  const symbol = data.currencySymbol ?? 'Rs.';
  const b: PrintBlock[] = [];

  b.push({ kind: 'text', lines: wrap(data.companyName, Math.floor(cols / 2)), align: 'center', bold: true, size: 2 });
  const head = [data.branchName, data.branchAddress, data.companyPhone].filter(Boolean) as string[];
  if (head.length) b.push({ kind: 'text', lines: head.flatMap((l) => wrap(l, cols)), align: 'center' });
  if (data.reprint) {
    b.push({ kind: 'feed', lines: 1 });
    b.push({ kind: 'text', lines: ['REPRINT - NOT A SECOND PARCEL'], align: 'center', bold: true, invert: true });
  }

  b.push({ kind: 'feed', lines: 1 });
  b.push(bars(data.trackingNumber, dots));
  b.push({ kind: 'text', lines: [data.trackingNumber], align: 'center', bold: true, size: 2 });
  b.push({ kind: 'text', lines: [stamp(data.issuedAt)], align: 'center' });
  b.push({ kind: 'text', lines: wrap(data.issuedBy ? `Issued by ${data.issuedBy}` : data.sellerName, cols), align: 'center' });

  b.push(heading('Sender'));
  b.push({ kind: 'text', lines: wrap(data.sender?.name ?? data.sellerName, cols), bold: true });
  if (data.sender?.phone) b.push({ kind: 'text', lines: [data.sender.phone] });

  b.push(heading('Deliver to'));
  b.push({ kind: 'text', lines: wrap(data.recipient.name, cols), bold: true });
  b.push({ kind: 'text', lines: [data.recipient.phone, ...wrap(data.recipient.address, cols)] });

  const parcel = [
    weight(data.weightGrams),
    data.pieces > 1 ? `${data.pieces} pieces` : null,
    data.dimensionsCm ? `${data.dimensionsCm.l}x${data.dimensionsCm.w}x${data.dimensionsCm.h} cm` : null,
    data.isFragile ? 'FRAGILE' : null,
  ].filter(Boolean).join(' / ');
  b.push(heading('Parcel'));
  b.push({ kind: 'text', lines: wrap(parcel, cols) });
  const service = [data.serviceName, data.courierName].filter(Boolean).join(' / ');
  if (service) b.push({ kind: 'text', lines: wrap(service, cols) });
  if (data.declaredValue && data.declaredValue.minor > 0n) {
    b.push({ kind: 'text', lines: wrap(`Declared value ${money0(data.declaredValue, symbol)}`, cols) });
  }

  b.push(heading('Charges'));
  for (const c of data.charges) b.push({ kind: 'row', left: c.label, right: format(c.amount, symbol), indent: c.isDetail });
  b.push({ kind: 'rule' });
  b.push({ kind: 'row', left: data.deliveryPaidByRecipient ? 'Paid at counter' : 'Total payable now', right: format(data.dueNow, symbol), bold: true });
  if (data.deliveryPaidByRecipient) {
    b.push({ kind: 'text', lines: wrap('Delivery is collected from the recipient.', cols) });
  }

  if (data.collectOnDelivery && data.collectOnDelivery.minor > 0n) {
    b.push({ kind: 'feed', lines: 1 });
    b.push({ kind: 'text', lines: ['RIDER COLLECTS AT THE DOOR'], align: 'center', bold: true, invert: true });
    b.push({ kind: 'text', lines: [format(data.collectOnDelivery, symbol)], align: 'center', bold: true, size: 2 });
    b.push({
      kind: 'text',
      lines: wrap(data.deliveryPaidByRecipient ? 'Goods and delivery charge together' : 'Goods only - delivery is already paid', cols),
      align: 'center',
    });
  }

  if (data.notes) {
    b.push({ kind: 'rule' });
    b.push({ kind: 'text', lines: wrap(`Note: ${data.notes}`, cols) });
  }

  b.push({ kind: 'rule' });
  b.push(trackQr(data.trackUrl, dots));
  b.push({ kind: 'text', lines: wrap(data.trackUrl, cols), align: 'center', small: true });
  b.push({ kind: 'text', lines: wrap(data.footerNote ?? DEFAULT_FOOTER, cols), align: 'center', small: true });
  b.push({ kind: 'feed', lines: 3 });
  b.push({ kind: 'cut' });

  return doc('receipt', `Bill ${data.trackingNumber}`, widthMm, b);
}

const DEFAULT_FOOTER = 'Keep this receipt. A claim for a lost or damaged parcel needs the tracking number on it.';

// ── the parcel label ──────────────────────────────────────────────────────

/**
 * The sticker version, for a shop whose only printer is the roll printer.
 *
 * A 58 mm strip is not a 4x6 label and pretending otherwise helps nobody: the
 * artwork, the zone block and the two-column sender/recipient split are all
 * dropped. What survives is what a rider and a hub need — the scannable
 * number, where it goes, who to call, and the amount to collect.
 *
 * The bars carry the carrier's waybill when there is one, exactly as the sheet
 * label does, because the hub scanner that reads this is the carrier's.
 */
export function buildLabelDoc(data: LabelData, widthMm: PaperWidth = 58): PrintDoc {
  const { cols, dots } = paperProfile(widthMm);
  const symbol = data.currencySymbol ?? 'Rs.';
  const scan = data.externalAwb?.trim() || data.trackingNumber;
  const b: PrintBlock[] = [];

  b.push({ kind: 'text', lines: [data.platformName.toUpperCase()], align: 'center', bold: true, size: 2 });
  const service = [data.serviceName, data.courierName].filter(Boolean).join(' / ');
  if (service) b.push({ kind: 'text', lines: wrap(service, cols), align: 'center' });
  if (data.isFragile) b.push({ kind: 'text', lines: ['FRAGILE - HANDLE WITH CARE'], align: 'center', bold: true, invert: true });

  b.push({ kind: 'feed', lines: 1 });
  b.push(bars(scan, dots, { hri: true }));
  if (scan !== data.trackingNumber) {
    b.push({ kind: 'text', lines: [`LEOEX ${data.trackingNumber}`], align: 'center', bold: true });
  }

  b.push(heading('Deliver to'));
  b.push({ kind: 'text', lines: wrap(data.recipient.name, Math.floor(cols / 2)), bold: true, size: 2 });
  b.push({ kind: 'text', lines: [data.recipient.phone], bold: true });
  const to = [
    data.recipient.line1,
    data.recipient.line2,
    [data.recipient.city, data.recipient.district].filter(Boolean).join(', '),
    [data.recipient.postalCode, data.recipient.country].filter(Boolean).join(' '),
  ].filter((l): l is string => Boolean(l && l.trim()));
  b.push({ kind: 'text', lines: to.flatMap((l) => wrap(l, cols)) });

  if (data.cod && data.cod.minor > 0n) {
    b.push({ kind: 'feed', lines: 1 });
    b.push({ kind: 'text', lines: ['COLLECT ON DELIVERY'], align: 'center', bold: true, invert: true });
    b.push({ kind: 'text', lines: [format(data.cod, symbol)], align: 'center', bold: true, size: 2 });
  } else {
    b.push({ kind: 'text', lines: ['NO CASH TO COLLECT'], align: 'center', bold: true });
  }

  b.push(heading('Return to'));
  const from = [
    data.customer?.name ?? data.sender.name,
    data.customer?.phone ?? data.sender.phone,
    [data.sender.line1, data.sender.city].filter(Boolean).join(', '),
    data.branchName ? `Branch: ${data.branchName}` : null,
  ].filter((l): l is string => Boolean(l && l.trim()));
  b.push({ kind: 'text', lines: from.flatMap((l) => wrap(l, cols)) });

  const parcel = [
    weight(data.weightGrams),
    data.pieces > 1 ? `${data.pieces} pieces` : null,
    data.dimensionsCm ? `${data.dimensionsCm.l}x${data.dimensionsCm.w}x${data.dimensionsCm.h} cm` : null,
  ].filter(Boolean).join(' / ');
  b.push({ kind: 'rule' });
  b.push({ kind: 'row', left: parcel, right: stamp(data.printedAt).slice(5) });
  if (data.handlingNotes) b.push({ kind: 'text', lines: wrap(`Note: ${data.handlingNotes}`, cols) });

  b.push(trackQr(`https://leoex.lk/track/${data.trackingNumber}`, dots));
  b.push({ kind: 'feed', lines: 3 });
  b.push({ kind: 'cut' });

  return doc('label', `Label ${data.trackingNumber}`, widthMm, b);
}

// ── the carrier's own waybill ─────────────────────────────────────────────

/**
 * A party as the carrier's waybill names them.
 */
export interface WaybillDocParty {
  readonly name: string | null;
  readonly phone: string | null;
  readonly lines: readonly string[];
}

export interface WaybillDocInput {
  /** Our tracking number, for the strip's own footer. */
  readonly trackingNumber: string;
  /** The carrier's waybill number. */
  readonly awb: string | null;
  /** The hub sort code, printed larger than anything else on the strip. */
  readonly routingCode?: string | null;
  readonly isCod?: boolean | null;
  /** The amount to collect, exactly as the carrier printed it. */
  readonly codText?: string | null;
  readonly service?: string | null;
  readonly weight?: string | null;
  readonly pieces?: string | null;
  readonly description?: string | null;
  readonly deliveryType?: string | null;
  /** The carrier's "AWB Print Date", as printed. */
  readonly printedOn?: string | null;
  /** What the carrier prints beside "Sales_order" — `3PV`. */
  readonly orderType?: string | null;
  readonly recipient?: WaybillDocParty | null;
  readonly shipper?: WaybillDocParty | null;
  /**
   * What the carrier's own QR encodes, decoded off their page. Reprinted at
   * `qrSizeMm`; the payload is theirs and is not touched.
   */
  readonly qrText?: string | null;
  readonly courierName: string | null;
  /** How big to print that QR. The carrier prints it at about 15 mm. */
  readonly qrSizeMm?: number;
}

/**
 * The narrowest module a printed barcode may have and still be read.
 *
 * Two dots is a quarter of a millimetre at 203 dpi, which is what a handheld
 * scanner is specified for. One dot is half that and reads only sometimes, so
 * below two the number goes on sideways instead, where the paper feed gives it
 * all the room it needs.
 */
const SCANNABLE_MODULE_DOTS = 2;

/**
 * How the carrier's waybill number goes on a roll when it cannot lie across.
 *
 * Sideways, the bar widths run along the paper feed, the axis a cheap thermal
 * printer is worst at. What actually broke it on the owner's MP58 was the
 * printer stopping between bands of data mid-bar and splitting bars in two;
 * that is handled by `splitAtGaps`, not by size. With it handled the owner
 * wanted it smaller: three dots a module (0.375 mm), each bar a dot thin
 * against heat spread (narrowest bar 2 dots, gap 4), bars 40 % of the paper
 * wide so the head burns less per line. About 8.5 cm along the roll for a
 * `LK-DM-DEX-…` number, down from 11.5.
 */
const SIDEWAYS_MODULE_DOTS = 3;
const SIDEWAYS_INK_SPREAD = 1;
const SIDEWAYS_BAR_SHARE = 0.4;

/**
 * The carrier's waybill, set again for a roll printer.
 *
 * The carrier's page is A6 and does not survive being squeezed onto 58 mm, so
 * for a roll printer the details are lifted off it and printed again, large
 * and in the order someone handling the parcel reads them: the hub sort code
 * first, because a sorter reads nothing else; then who it goes to; then what
 * the rider collects; then the codes a scanner needs.
 *
 * What the carrier's systems act on is carried through untouched — the waybill
 * number in the bars, their QR payload in the QR, their routing code in the
 * clear. What a person reads is only made legible.
 *
 * The original page stays available as the PDF it arrived as, which is what a
 * 100 mm label printer should be given.
 */
export function buildWaybillDoc(input: WaybillDocInput, widthMm: PaperWidth = 58): PrintDoc {
  const { cols, dots } = paperProfile(widthMm);
  const b: PrintBlock[] = [];

  // Ours on top — the parcel left a LEOEX counter — and the carrier's name
  // under it, because the carrier's hub is who acts on everything below.
  const logo = brandRaster(dots);
  b.push({ kind: 'raster', width: logo.width, height: logo.height, data: logo.data.toString('base64') });
  const courier = input.courierName?.trim() || 'CARRIER';
  b.push({ kind: 'text', lines: wrap(courier.toUpperCase(), cols), align: 'center', bold: true });
  if (input.orderType) b.push({ kind: 'text', lines: wrap(`Sales_order ${input.orderType}`, cols), align: 'center' });
  const strap = [input.service, input.deliveryType].filter(Boolean).join(' / ');
  if (strap) b.push({ kind: 'text', lines: wrap(strap, cols), align: 'center' });

  // The sort code, as large as the paper allows. On a hub belt this is the
  // only thing anyone reads, and the carrier prints it bigger than their own
  // name for that reason.
  if (input.routingCode) {
    b.push({ kind: 'feed', lines: 1 });
    b.push({ kind: 'text', lines: [input.routingCode], align: 'center', bold: true, size: 2, invert: true });
  }

  const to = input.recipient;
  if (to && (to.name || to.lines.length)) {
    // The part a rider reads at the door, so it is the loudest thing on the
    // strip after the sort code: its own reversed bar, then name, phone and
    // address all at double size, fenced off from the sender below.
    b.push({ kind: 'feed', lines: 1 });
    b.push({ kind: 'text', lines: ['RECEIVER / DELIVER TO'], align: 'center', bold: true, invert: true });
    if (to.name) b.push({ kind: 'text', lines: wrap(to.name, Math.floor(cols / 2)), bold: true, size: 2 });
    if (to.phone) b.push({ kind: 'text', lines: [to.phone], bold: true, size: 2 });
    const address = tighten(to.lines);
    if (address.length) b.push({ kind: 'text', lines: address.flatMap((l) => wrap(l, Math.floor(cols / 2))), bold: true, size: 2 });
    b.push({ kind: 'text', lines: [' '], invert: true });
  }

  // Said the way the carrier said it, description included even when it is
  // their placeholder "1": the owner's rule for this strip is that nothing on
  // the carrier's page is dropped or reworded, only set larger.
  const parcel = [input.weight, input.pieces ? `Qty ${input.pieces}` : null].filter(Boolean).join(' / ');
  if (parcel || input.description) {
    b.push(heading('Parcel'));
    if (parcel) b.push({ kind: 'text', lines: wrap(parcel, cols) });
    if (input.description) b.push({ kind: 'text', lines: wrap(`Description: ${input.description}`, cols) });
  }

  // What the rider does about money, stated the way the carrier stated it. A
  // parcel their system calls prepaid must not carry an amount, whatever our
  // own booking says: their rider acts on their instruction, and a number here
  // is a customer asked for money they do not owe.
  b.push({ kind: 'feed', lines: 1 });
  if (input.isCod === true) {
    b.push({ kind: 'text', lines: ['COLLECT ON DELIVERY'], align: 'center', bold: true, invert: true });
    if (input.codText) b.push({ kind: 'text', lines: [money(input.codText)], align: 'center', bold: true, size: 2 });
  } else if (input.isCod === false) {
    b.push({ kind: 'text', lines: ['PREPAID - COLLECT NOTHING'], align: 'center', bold: true });
  }

  const from = input.shipper;
  if (from && (from.name || from.lines.length)) {
    b.push(heading('Return to'));
    const lines = [from.name, from.phone, ...tighten(from.lines)].filter((l): l is string => Boolean(l && l.trim()));
    b.push({ kind: 'text', lines: lines.flatMap((l) => wrap(l, cols)), small: true });
  }

  // The carrier's two payloads, at sizes that read. Whether the waybill number
  // fits across the paper depends on how long it is, so it is measured rather
  // than assumed: a nineteen-character number gets one dot a module at 58 mm
  // and two at 80 mm.
  const bigQr = input.qrText ? qrRaster(input.qrText, { dots, sizeMm: input.qrSizeMm ?? 40 }) : null;
  // Wide paper: the printer's own bars. Narrow paper: sideways, with the
  // digits packed (set C) so four-dot modules cost as little roll as possible.
  // Across at two dots was tried for the numbers short enough to fit, and lost:
  // decoded through ZXing with a simulated thermal head and phone camera it read
  // 0-67 % of the time against 94-100 % sideways.
  const acrossFits = input.awb ? barcodeModule(input.awb, dots) >= SCANNABLE_MODULE_DOTS : false;
  const sideways = input.awb && !acrossFits
    ? rotatedCode128(input.awb, { dots, compact: true, dotsPerModule: SIDEWAYS_MODULE_DOTS, inkSpread: SIDEWAYS_INK_SPREAD, barLength: Math.round(dots * SIDEWAYS_BAR_SHARE) })
    : null;

  b.push({ kind: 'rule' });
  if (bigQr) b.push({ kind: 'raster', width: bigQr.width, height: bigQr.height, data: bigQr.data.toString('base64') });
  if (sideways) {
    for (const part of splitAtGaps(sideways)) b.push({ kind: 'raster', width: part.width, height: part.height, data: part.data.toString('base64') });
  }
  // Wide enough for the bars to run across: the printer draws them itself,
  // which is sharper than a bitmap and a fraction of the bytes.
  if (input.awb && acrossFits) b.push(bars(input.awb, dots, { hri: false }));
  if (input.awb) {
    b.push({ kind: 'text', lines: ['Tracking Number'], align: 'center', small: true });
    b.push({ kind: 'text', lines: wrap(input.awb, cols), align: 'center', bold: true });
  }
  b.push({ kind: 'text', lines: wrap(`Order Number: ${input.trackingNumber}`, cols), align: 'center' });
  if (input.printedOn) b.push({ kind: 'text', lines: wrap(`AWB Print Date: ${input.printedOn}`, cols), align: 'center', small: true });

  b.push({ kind: 'feed', lines: 3 });
  b.push({ kind: 'cut' });
  return doc('waybill', `Waybill ${input.trackingNumber}`, widthMm, b);
}

/**
 * An address with the repetition taken out.
 *
 * The carrier stacks the street address, then the city, then the area, and the
 * street line usually names both of them again — sometimes three times in one
 * line. Left alone a real one prints as "176/B Colombo Road, Gampaha, Sri
 * Lanka, Gampaha, Gampaha, Gampaha / Gampaha Town": six lines of a 58 mm strip
 * to say four things.
 *
 * So the whole address is treated as a list of comma-separated parts in the
 * order the carrier gave them, and a part that has already been said is
 * dropped. Nothing is reordered and nothing is added, so what remains is still
 * the carrier's address, only once.
 */
function tighten(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const line of lines) {
    for (const raw of String(line ?? '').split(',')) {
      const part = raw.trim();
      if (!part) continue;
      const key = part.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(part);
    }
  }
  return parts.length ? [parts.join(', ')] : [];
}

/**
 * An amount as the carrier printed it, given a currency if it had none.
 *
 * Daraz prints a bare `1120` beside the COD mark. On a strip that a rider
 * reads at a doorstep, a number with no unit is a number waiting to be
 * misread.
 */
function money(text: string): string {
  const value = text.trim();
  return /^[\d,]+(?:\.\d{1,2})?$/.test(value) ? `Rs. ${value}` : value;
}
