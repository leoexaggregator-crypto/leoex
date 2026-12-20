/**
 * Reading a carrier's waybill as fields rather than as a picture.
 *
 * The page itself is A6 and does not survive being squeezed onto a 58 mm roll:
 * the type comes out at two millimetres and the barcode stops scanning
 * entirely. So for a roll printer the details are lifted off the page and set
 * again, large. What the carrier's hub acts on — the waybill number, the
 * routing code, the QR payload — is carried through unchanged; what a person
 * reads is simply made legible.
 *
 * Fields are found by position, not by cutting up a flat string. The page puts
 * each one on its own line at a known column, so a name and the address under
 * it are two lines rather than one run of words with no boundary in it. Every
 * field is optional: a carrier that changes its layout should cost one missing
 * line on a label, not a parcel nobody can print.
 */

/** One text item, in a coordinate system with y growing downwards. */
export interface TextItem {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  /** Font height in points. The routing code is set far larger than anything else. */
  readonly size: number;
}

/** Items sharing a baseline, left to right. */
export interface TextLine {
  readonly y: number;
  readonly size: number;
  readonly items: readonly TextItem[];
  /** The whole line, single-spaced. */
  readonly text: string;
}

export interface WaybillParty {
  readonly name: string | null;
  readonly phone: string | null;
  readonly lines: readonly string[];
}

export interface WaybillFields {
  /** The carrier's waybill number. */
  readonly awb: string | null;
  /** Our tracking number, which the carrier prints as the order number. */
  readonly orderNumber: string | null;
  /** The hub sort code. Printed larger than anything else on the page, and why. */
  readonly routingCode: string | null;
  readonly isCod: boolean | null;
  /** What the carrier calls the amount to collect, when it prints one. */
  readonly codText: string | null;
  readonly service: string | null;
  /** As printed — "2 KG" — rather than reduced to a number we might round. */
  readonly weight: string | null;
  readonly pieces: string | null;
  readonly description: string | null;
  readonly deliveryType: string | null;
  readonly printedOn: string | null;
  readonly orderType: string | null;
  readonly recipient: WaybillParty;
  readonly shipper: WaybillParty;
}

/** Baselines within this many points are the same line. */
const LINE_TOLERANCE = 3;

export function toLines(items: readonly TextItem[]): TextLine[] {
  const sorted = [...items].filter((i) => i.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextLine[] = [];
  let current: TextItem[] = [];
  for (const item of sorted) {
    if (current.length && Math.abs(item.y - current[0]!.y) > LINE_TOLERANCE) {
      lines.push(makeLine(current));
      current = [];
    }
    current.push(item);
  }
  if (current.length) lines.push(makeLine(current));
  return lines;
}

function makeLine(items: TextItem[]): TextLine {
  const ordered = [...items].sort((a, b) => a.x - b.x);
  return {
    y: ordered[0]!.y,
    size: Math.max(...ordered.map((i) => i.size)),
    items: ordered,
    text: ordered.map((i) => i.text.trim()).join(' ').replace(/\s+/g, ' ').trim(),
  };
}

/** `LK-DM-DEX-031849621`, `DRZ-B-DM-00026213`, and whatever they issue next. */
const AWB_RE = /Tracking\s*Number\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{5,39})/i;
const ORDER_RE = /Order\s*Number\s*[:#]?\s*([A-Z]{2,6}-\d{4}-\d{4,10})/i;
/**
 * The hub sort code: `L-DGN-D2`, `L-ABL-D2`, `L-GAM-D1-3`, `L-JetexB-F1`.
 *
 * Deliberately loose. Four real waybills produced four shapes, one of them
 * mixed case with a partner's name inside it, and a pattern tight enough to
 * describe today's codes is a pattern that silently drops tomorrow's. The
 * shape only has to rule out ordinary text; which candidate is the code is
 * settled by font size, because the carrier sets it huge for the sorter and
 * sets nothing else on the page anywhere near as large.
 *
 * Both halves matter. A page read as `L-GAM-D1` when it says `L-GAM-D1-3`
 * sends the parcel to the right hub and the wrong lane, and nothing downstream
 * would ever notice.
 */
const ROUTING_RE = /^[A-Za-z]{1,4}-[A-Za-z0-9]{2,12}(?:-[A-Za-z0-9]{1,5}){1,3}$/;
const PHONE_RE = /^\+?\d[\d\s-]{7,14}$/;
const WEIGHT_RE = /^\d+(?:\.\d+)?\s*(?:KG|G|GRAMS?|KGS?)$/i;
const MONEY_RE = /(?:rs\.?|lkr)\s*[\d,]+(?:\.\d{2})?/i;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Everything below a label, in the same column, until the column ends.
 *
 * The carrier stacks a party's details in one column: name, street, city,
 * area, phone. Following the column is what keeps them apart — a flat string
 * gives no way to tell where the name stops and the street begins.
 */
function column(lines: readonly TextLine[], fromIndex: number, x: number, stop: (line: TextLine) => boolean): TextLine[] {
  const out: TextLine[] = [];
  for (let i = fromIndex; i < lines.length; i++) {
    const line = lines[i]!;
    if (Math.abs(line.items[0]!.x - x) > 6) continue;
    if (stop(line)) break;
    out.push(line);
  }
  return out;
}

export function parseWaybillFields(lines: readonly TextLine[]): WaybillFields {
  const all = lines.map((l) => l.text).join(' \n ');
  const find = (re: RegExp): string | null => re.exec(all)?.[1]?.trim() || null;
  // Fields are matched against individual items, not whole lines. Two unrelated
  // fields often share a baseline — the routing code sits beside the amount to
  // collect, and "Drop-off" beside "AWB Print" — and a line-wide test finds
  // neither of them.
  const items = lines.flatMap((l) => l.items.map((i) => ({ ...i, text: clean(i.text) })));
  const item = (test: (text: string) => boolean) => items.filter((i) => test(i.text));

  const awb = find(AWB_RE);
  const orderNumber = find(ORDER_RE)?.toUpperCase() ?? null;

  // The routing code is the largest token on the page with its shape. Size is
  // the tie-breaker because the carrier sets it big for the sorter, and because
  // our own tracking number looks similar at a glance.
  const routingCode = item((t) => ROUTING_RE.test(t) && t !== awb && t !== orderNumber)
    .sort((a, b) => b.size - a.size)[0]?.text ?? null;

  // "Non-COD" contains "COD", so the negative is tested first.
  const codItem = item((t) => /^(non[-\s]?cod|cod)$/i.test(t))[0];
  const isCod = codItem ? !/^non/i.test(codItem.text) : null;
  const codText = codAmount(items, codItem, isCod);

  const weight = item((t) => WEIGHT_RE.test(t))[0]?.text ?? null;
  const deliveryType = item((t) => /^(drop[-\s]?off|pick[-\s]?up|collection)$/i.test(t))[0]?.text ?? null;
  const printedOn = find(/Print\s*Date\s*[:#]?\s*([\d/-]{8,10})/i);
  const orderTypeAt = items.find((i) => /^sales_order$/i.test(i.text));
  const orderType = orderTypeAt
    ? items.filter((i) => Math.abs(i.y - orderTypeAt.y) <= LINE_TOLERANCE && i.x > orderTypeAt.x)[0]?.text ?? null
    : null;

  // The service is the word above the weight in the same column. Matching a
  // list of service names would break on the first one the carrier adds.
  const weightAt = item((t) => WEIGHT_RE.test(t))[0];
  const service = weightAt
    ? items
      .filter((i) => i.y < weightAt.y && weightAt.y - i.y < 30 && /^[A-Z][A-Z ]{2,20}$/.test(i.text))
      .sort((a, b) => b.y - a.y)[0]?.text ?? null
    : null;

  const qtyAt = items.find((i) => /^qty$/i.test(i.text));
  const descriptionAt = items.find((i) => /^description$/i.test(i.text));
  const below = (at: { x: number; y: number } | undefined, test: (t: string) => boolean, slack = 8) =>
    at ? items.filter((i) => i.y > at.y && i.y - at.y < 60 && Math.abs(i.x - at.x) <= slack && test(i.text))
      .sort((a, b) => a.y - b.y)[0]?.text ?? null : null;
  const description = below(descriptionAt, () => true);
  // The quantity is set large under its heading, so it is read by column rather
  // than by being "the next number", of which there are several.
  const pieces = below(qtyAt, (t) => /^\d{1,4}$/.test(t), 12);

  // The recipient's block runs down one column and ends where the shipper's
  // name begins — which is in the same column, one line above "Shipper
  // Address". Without that boundary the shipper's name reads as part of the
  // delivery address.
  const shipperIndex = lines.findIndex((l) => /shipper\s*address/i.test(l.text));
  return {
    awb,
    orderNumber,
    routingCode,
    isCod,
    codText,
    service,
    weight,
    pieces,
    description,
    deliveryType,
    printedOn,
    orderType,
    recipient: party(lines, /recipient/i, { endBefore: shipperIndex >= 0 ? shipperIndex - 1 : undefined }),
    shipper: party(lines, /shipper\s*address/i, { nameAbove: true }),
  };
}

/**
 * What the rider collects, when the page says anything about it.
 *
 * On a COD waybill the amount is a bare number set beside the routing code,
 * with no currency and no label — so it is found by being a number in the
 * right-hand column just under the COD mark, and only on a page that says COD
 * in the first place. A prepaid parcel has no such number, and inventing one
 * would have a rider asking a customer for money they do not owe.
 */
function codAmount(
  items: readonly TextItem[],
  codItem: TextItem | undefined,
  isCod: boolean | null,
): string | null {
  const labelled = items.map((i) => MONEY_RE.exec(i.text)?.[0]).find(Boolean);
  if (labelled) return labelled;
  if (!codItem || isCod !== true) return null;
  return items
    .filter((i) => i.y >= codItem.y && i.y - codItem.y < 40 && i.x > codItem.x - 40 && /^[\d,]+(?:\.\d{1,2})?$/.test(i.text))
    .sort((a, b) => a.y - b.y)[0]?.text ?? null;
}

/**
 * A party's block: the name beside or above its label, then the column under it.
 *
 * The recipient's name sits to the right of "Recipient :"; the shipper's sits
 * on the line above "Shipper Address". Both then stack their address down one
 * column, ending at the phone number where there is one.
 */
function party(
  lines: readonly TextLine[],
  label: RegExp,
  opts: { nameAbove?: boolean; endBefore?: number } = {},
): WaybillParty {
  const index = lines.findIndex((l) => label.test(l.text));
  if (index < 0) return { name: null, phone: null, lines: [] };
  const anchor = lines[index]!;
  const x = anchor.items[0]!.x;

  const end = opts.endBefore !== undefined && opts.endBefore > index ? opts.endBefore : lines.length;

  let name: string | null = null;
  // Items that belong to a name wrapped under itself, kept out of the address.
  const wrapped = new Set<TextItem>();
  if (opts.nameAbove) {
    const above = lines[index - 1];
    if (above && Math.abs(above.items[0]!.x - x) <= 6) name = clean(above.text);
  } else {
    const beside = anchor.items.slice(1).map((i) => i.text).join(' ');
    name = clean(beside.replace(label, '').replace(/^[:\s]+/, '')) || null;
    // A long name wraps in its own column, to the right of the label, and the
    // second half lands a few points above the first address line — close
    // enough to the address that the column walk below skips it. Dropping it
    // printed "Mrs M H Nanda Sunil" for "Mrs M H Nanda Sunil Padmalatha": the
    // wrong name on a parcel. So the name's column is followed down too.
    const nameAt = anchor.items[1];
    if (name && nameAt) {
      let lastY = nameAt.y;
      const below = lines.slice(index + 1, end).flatMap((l) => l.items).sort((a, b) => a.y - b.y);
      for (const it of below) {
        if (it.y - lastY > nameAt.size * 1.6) break;
        if (Math.abs(it.x - nameAt.x) > 3 || Math.abs(it.x - x) <= 20) continue;
        wrapped.add(it);
        lastY = it.y;
      }
      if (wrapped.size) name = clean([name, ...[...wrapped].map((i) => i.text)].join(' '));
    }
  }

  const unwrapped = wrapped.size
    ? lines.map((l) => {
      const items = l.items.filter((i) => !wrapped.has(i));
      return items.length === l.items.length || !items.length ? l : makeLine(items);
    }).filter((l) => l.items.some((i) => !wrapped.has(i)))
    : lines;
  const at = unwrapped.indexOf(anchor);
  const stopAt = end - (lines.length - unwrapped.length);
  const body = column(unwrapped.slice(0, stopAt), at + 1, x, (line) => /^(shipper\s*address|recipient|qty|description)/i.test(line.text));
  const phone = body.find((l) => PHONE_RE.test(l.text))?.text.replace(/[\s-]/g, '') ?? null;
  const address = body
    .filter((l) => !PHONE_RE.test(l.text))
    .map((l) => clean(l.text))
    .filter(Boolean);

  return { name, phone, lines: address };
}
