import { describe, expect, it } from 'vitest';
import { buildWaybillDoc, type PrintBlock, type PrintDoc, type WaybillDocInput } from './print-doc.js';

/** What the reader of the strip actually sees, in order. */
const textOf = (doc: PrintDoc): string =>
  doc.blocks.map((b: PrintBlock) => {
    if (b.kind === 'text') return b.lines.join(' ');
    if (b.kind === 'heading') return b.text;
    if (b.kind === 'barcode') return b.value;
    return '';
  }).join('\n');

const rastersOf = (doc: PrintDoc) => doc.blocks.filter((b) => b.kind === 'raster');
const longest = (doc: PrintDoc): number =>
  Math.max(...doc.blocks.flatMap((b) => {
    if (b.kind === 'text') return b.lines.map((l) => (b.size === 2 ? l.length * 2 : l.length));
    if (b.kind === 'heading') return [b.text.length + 4];
    return [0];
  }));

/** A Daraz Express waybill, as `waybill-fields.ts` reads one. */
const DARAZ: WaybillDocInput = {
  trackingNumber: 'LEO-2026-000038',
  awb: 'LK-DM-DEX-031849787',
  routingCode: 'L-ABL-D2',
  isCod: true,
  codText: '1120',
  service: 'STANDARD',
  weight: '5 KG',
  pieces: '1',
  description: 'Product 1',
  deliveryType: 'Drop-off',
  printedOn: '2026-09-07',
  orderType: '3PV',
  recipient: {
    name: 'Mrs H Chandani Susanthika',
    phone: '0767142490',
    lines: ['389/A Idamthota ,Ambalangoda', 'Ambalangoda, Galle', 'Sri Lanka', 'Galle', 'Ambalangoda'],
  },
  shipper: {
    name: 'Magnum Xpress Courier gampaha',
    phone: null,
    lines: ['176/B Colombo Rd, Gampaha 11000, Western,', 'Gampaha, Gampaha Town'],
  },
  qrText: 'LK-DM-DEX-031849787, L-ABL-D2, 1120, Ambalangoda, Galle',
  courierName: 'Daraz Express',
};

describe("a carrier's waybill set again for a roll printer", () => {
  const doc = buildWaybillDoc(DARAZ, 58);

  it('fits the paper it was built for', () => {
    expect(longest(doc)).toBeLessThanOrEqual(32);
  });

  it('never sends the carrier page as an image', () => {
    // Every raster on this strip is a code, not a photograph of a page: a page
    // squeezed to 58 mm is two-millimetre type nobody can read.
    // The LEOEX logo, the QR and the sideways barcode's pieces — every one of
    // them a band of bars, none as tall as a page.
    const rasters = rastersOf(doc);
    expect(rasters.slice(2).every((r) => r.kind === 'raster' && r.height <= 128)).toBe(true);
    expect(doc.blocks.some((b) => b.kind === 'pdf' as string)).toBe(false);
  });

  it('leads with the hub sort code, because that is all a sorter reads', () => {
    const first = doc.blocks.findIndex((b) => b.kind === 'text' && b.lines.includes('L-ABL-D2'));
    const name = doc.blocks.findIndex((b) => b.kind === 'text' && b.lines.join(' ').includes('Chandani'));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(name);
    const block = doc.blocks[first];
    expect(block?.kind === 'text' && block.size).toBe(2);
  });

  it('carries the whole routing code, lane and all', () => {
    const long = buildWaybillDoc({ ...DARAZ, routingCode: 'L-GAM-D1-3' }, 58);
    expect(textOf(long)).toContain('L-GAM-D1-3');
  });

  it('sets the receiver apart: its own reversed bar, then everything at double size', () => {
    const bar = doc.blocks.findIndex((b) => b.kind === 'text' && b.invert && b.lines.join(' ').includes('RECEIVER'));
    expect(bar).toBeGreaterThan(-1);
    const after = doc.blocks.slice(bar + 1, bar + 4);
    expect(after.map((b) => b.kind === 'text' && b.size)).toEqual([2, 2, 2]);
    expect(after.map((b) => (b.kind === 'text' ? b.lines.join(' ') : ''))).toEqual([
      'Mrs H Chandani Susanthika', '0767142490', '389/A Idamthota, Ambalangoda, Galle, Sri Lanka',
    ]);
    // Closed off from the sender below.
    const close = doc.blocks[bar + 4];
    expect(close?.kind === 'text' && close.invert).toBe(true);
  });

  it('prints who it goes to, large, with the phone', () => {
    const text = textOf(doc);
    expect(text).toContain('Mrs H Chandani Susanthika');
    expect(text).toContain('0767142490');
    expect(text).toContain('389/A Idamthota');
  });

  it('says each part of an address once', () => {
    // The carrier repeats the city and the area inside the street line and
    // then again under it; six lines of a 58 mm strip to say four things.
    const repeated = buildWaybillDoc({
      ...DARAZ,
      recipient: {
        name: 'lalith Wickramage', phone: '0757933333',
        lines: ['176/B Colombo Road, Gampaha, Sri Lanka, Gampaha, Gampaha, Gampaha', 'Gampaha Town'],
      },
    }, 58);
    const address = repeated.blocks
      .filter((b): b is Extract<PrintBlock, { kind: 'text' }> => b.kind === 'text')
      .map((b) => b.lines.join(' '))
      .find((l) => l.includes('176/B'));
    expect(address).toBe('176/B Colombo Road, Gampaha, Sri Lanka, Gampaha Town');
  });

  it('keeps the order the carrier gave, and adds nothing', () => {
    const address = doc.blocks
      .filter((b): b is Extract<PrintBlock, { kind: 'text' }> => b.kind === 'text')
      .map((b) => b.lines.join(' '))
      .find((l) => l.includes('389/A'));
    // Five carrier lines naming three places, each said once, in their order.
    // The stray space before a comma goes with the re-joining.
    expect(address).toBe('389/A Idamthota, Ambalangoda, Galle, Sri Lanka');
  });

  it('states the amount to collect with a currency the carrier left off', () => {
    expect(textOf(doc)).toContain('COLLECT ON DELIVERY');
    expect(textOf(doc)).toContain('Rs. 1120');
  });

  it('says nothing about money on a parcel the carrier calls prepaid', () => {
    // Their rider acts on their instruction. An amount here is a customer
    // asked for money they do not owe.
    const prepaid = buildWaybillDoc({ ...DARAZ, isCod: false, codText: null }, 58);
    const text = textOf(prepaid);
    expect(text).toContain('PREPAID');
    expect(text).not.toContain('1120');
  });

  it('leaves the money line off entirely when the page did not say', () => {
    const unknown = buildWaybillDoc({ ...DARAZ, isCod: null, codText: null }, 58);
    const text = textOf(unknown);
    expect(text).not.toContain('COLLECT ON DELIVERY');
    expect(text).not.toContain('PREPAID');
  });

  it('prints the description exactly as the carrier did, placeholder and all', () => {
    const placeholder = buildWaybillDoc({ ...DARAZ, description: '1' }, 58);
    expect(textOf(placeholder)).toContain('5 KG / Qty 1');
    expect(textOf(placeholder)).toContain('Description: 1');
  });

  it('carries every other field the carrier page prints', () => {
    const text = textOf(doc);
    for (const want of ['Sales_order 3PV', 'STANDARD / Drop-off', 'Tracking Number', 'Order Number: LEO-2026-000038', 'AWB Print Date: 2026-09-07', 'Magnum Xpress Courier gampaha']) {
      expect(text).toContain(want);
    }
  });

  it('puts the LEOEX logo at the top, inside the paper', () => {
    const first = doc.blocks[0];
    expect(first?.kind).toBe('raster');
    if (first?.kind !== 'raster') return;
    expect(first.width).toBe(384);
    const bytes = Buffer.from(first.data, 'base64');
    expect(bytes.length).toBe(Math.ceil(first.width / 8) * first.height);
    // Real ink, and none of it in the outer margins.
    const inked = bytes.reduce((n, v) => n + (v ? 1 : 0), 0);
    expect(inked).toBeGreaterThan(bytes.length / 5);
    const row = Math.ceil(first.width / 8);
    for (let y = 0; y < first.height; y++) {
      expect(bytes[y * row]).toBe(0);
      expect(bytes[y * row + row - 1]).toBe(0);
    }
  });

  it("reprints the carrier's QR and waybill number at a size that scans", () => {
    const rasters = rastersOf(doc).slice(1);
    // The QR, then the sideways barcode in pieces cut at its gaps.
    expect(rasters.length).toBeGreaterThanOrEqual(2);
    // About 40 mm of QR, then the sideways barcode.
    expect(rasters[0]?.kind === 'raster' && rasters[0].height).toBeGreaterThan(300);
    expect(textOf(doc)).toContain('LK-DM-DEX-031849787');
  });

  it('leaves the printer to draw its own bars on paper wide enough for them', () => {
    const wide = buildWaybillDoc(DARAZ, 80);
    expect(wide.blocks.some((b) => b.kind === 'barcode' && b.value === 'LK-DM-DEX-031849787')).toBe(true);
  });

  it('prints our own tracking number too, so the strip can be traced back', () => {
    expect(textOf(doc)).toContain('LEO-2026-000038');
  });

  it('still prints when the carrier page gave up half its fields', () => {
    const sparse = buildWaybillDoc({
      trackingNumber: 'LEO-2026-000038',
      awb: 'LK-DM-DEX-031849787',
      courierName: null,
    }, 58);
    expect(textOf(sparse)).toContain('LK-DM-DEX-031849787');
    expect(longest(sparse)).toBeLessThanOrEqual(32);
  });
});
