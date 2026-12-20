import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { barcodeModule, buildLabelDoc, buildReceiptDoc, paperProfile, qrModule, wrap, type PrintBlock, type PrintDoc } from './print-doc.js';
import { encodeQr } from './qr.js';
import type { ReceiptData } from './receipt-template.js';
import type { LabelData } from './label-template.js';

const TN = 'LEO-2026-000458';

const receipt: ReceiptData = {
  trackingNumber: TN,
  companyName: 'LEOEX EXPRESS',
  companyPhone: '011 234 5678',
  branchName: 'Maharagama counter',
  branchAddress: '142 High Level Road, Maharagama',
  sellerName: 'Sunil Stores',
  sender: { name: 'Sunil Stores', phone: '0771234567' },
  recipient: { name: 'Kamala Silva', phone: '0712223344', address: '45 Temple Road, Maharagama, Colombo, 10280' },
  serviceName: 'Standard Delivery',
  courierName: 'Daraz Express',
  weightGrams: 1500,
  pieces: 2,
  dimensionsCm: { l: 30, w: 20, h: 15 },
  isFragile: true,
  declaredValue: money(500000n, 'LKR'),
  charges: [
    { label: 'Delivery charge', amount: money(35000n, 'LKR') },
    { label: 'Cash on delivery handling fee', amount: money(3500n, 'LKR'), isDetail: true },
  ],
  dueNow: money(38500n, 'LKR'),
  collectOnDelivery: money(238500n, 'LKR'),
  deliveryPaidByRecipient: true,
  notes: 'Call before the van leaves the hub',
  issuedAt: new Date('2026-09-12T09:02:00Z'),
  issuedBy: 'Nimal Perera',
  trackUrl: `https://leoex.lk/track/${TN}`,
  currencySymbol: 'Rs.',
  reprint: true,
};

const label: LabelData = {
  trackingNumber: TN,
  platformName: 'LeoEx',
  serviceName: 'Standard Delivery',
  recipient: {
    name: 'Kamala Silva', phone: '0712223344',
    line1: '45 Temple Road', line2: null, city: 'Maharagama', district: 'Colombo',
    postalCode: '10280', country: 'Sri Lanka',
  },
  sender: { name: 'Sunil Stores', phone: '0771234567', line1: '142 High Level Road', city: 'Maharagama', district: 'Colombo', postalCode: '10280' },
  customer: null,
  branchName: 'Maharagama counter',
  cod: money(238500n, 'LKR'),
  weightGrams: 1500,
  pieces: 2,
  dimensionsCm: { l: 30, w: 20, h: 15 },
  courierName: 'Daraz Express',
  externalAwb: 'DEX99887766',
  isFragile: true,
  handlingNotes: null,
  printedAt: new Date('2026-09-12T09:02:00Z'),
  currencySymbol: 'Rs.',
};

/**
 * Everything that ends up on paper, with each block's own wrapping undone.
 *
 * A sentence the builder broke across two lines is one sentence to a reader,
 * so the assertions below look for it as one.
 */
const textOf = (doc: PrintDoc): string =>
  doc.blocks.map((b: PrintBlock) => {
    if (b.kind === 'text') return b.lines.join(' ');
    if (b.kind === 'row') return `${b.left} ${b.right}`;
    if (b.kind === 'heading') return b.text;
    if (b.kind === 'barcode' || b.kind === 'qr') return b.value;
    return '';
  }).join('\n');

/**
 * The widest thing that reaches the paper, in character cells.
 *
 * A row is not measured as one string: the encoder wraps the label and keeps
 * the amount hard right, so what matters is that the amount leaves room for a
 * label at all. A double-size line costs two cells per character.
 */
const longest = (doc: PrintDoc): number =>
  Math.max(...doc.blocks.flatMap((b) => {
    if (b.kind === 'text') return b.lines.map((l) => (b.size === 2 ? l.length * 2 : l.length));
    if (b.kind === 'row') return [b.right.length + 6];
    if (b.kind === 'heading') return [b.text.length + 4];
    return [0];
  }));

describe('wrap', () => {
  it('breaks on spaces and never exceeds the column count', () => {
    for (const line of wrap('Keep this receipt. A claim for a lost parcel needs the tracking number.', 32)) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it('splits a word longer than the line rather than losing its tail', () => {
    const lines = wrap('https://leoex.lk/track/LEO-2026-000458', 20);
    expect(lines.every((l) => l.length <= 20)).toBe(true);
    expect(lines.join('')).toBe('https://leoex.lk/track/LEO-2026-000458');
  });

  it('returns nothing for empty text, so a blank block is dropped', () => {
    expect(wrap('   ', 32)).toEqual([]);
  });
});

describe('receipt print document', () => {
  const doc = buildReceiptDoc(receipt, 58);

  it('fits the paper it was built for', () => {
    expect(doc.cols).toBe(32);
    expect(doc.dots).toBe(384);
    expect(longest(doc)).toBeLessThanOrEqual(32);
  });

  it('carries the tracking number as bars, as text and in the QR', () => {
    expect(doc.blocks.some((b) => b.kind === 'barcode' && b.value === TN)).toBe(true);
    expect(doc.blocks.some((b) => b.kind === 'qr' && b.value.endsWith(TN))).toBe(true);
    expect(textOf(doc)).toContain(TN);
  });

  it('states both amounts and which of them the rider collects', () => {
    const text = textOf(doc);
    expect(text).toContain('Rs. 385.00');
    expect(text).toContain('Rs. 2,385.00');
    expect(text).toContain('RIDER COLLECTS AT THE DOOR');
    expect(text).toContain('Goods and delivery charge together');
  });

  it('stamps a reprint so two copies cannot pass as two parcels', () => {
    expect(textOf(doc)).toContain('REPRINT');
    expect(textOf(buildReceiptDoc({ ...receipt, reprint: false }, 58))).not.toContain('REPRINT');
  });

  it('prints only ASCII when the data is ASCII, so the printer font can be used', () => {
    expect(doc.complexScript).toBe(false);
  });

  it('asks for the bitmap path as soon as a name is not Latin', () => {
    const si = buildReceiptDoc({ ...receipt, recipient: { ...receipt.recipient, name: 'කමල් ජයසිංහ' } }, 58);
    expect(si.complexScript).toBe(true);
  });

  it('re-lays out for 80 mm paper rather than overflowing it', () => {
    const wide = buildReceiptDoc(receipt, 80);
    expect(wide.cols).toBe(48);
    expect(longest(wide)).toBeLessThanOrEqual(48);
  });

  it('says a delivery already paid is not owed at the door', () => {
    const prepaid = buildReceiptDoc({ ...receipt, deliveryPaidByRecipient: false }, 58);
    expect(textOf(prepaid)).toContain('Goods only');
    expect(textOf(prepaid)).toContain('Total payable now');
  });
});

describe('label print document', () => {
  const doc = buildLabelDoc(label, 58);

  it('fits the paper it was built for', () => {
    expect(longest(doc)).toBeLessThanOrEqual(32);
  });

  it("scans the carrier's waybill and prints ours in the clear", () => {
    expect(doc.blocks.some((b) => b.kind === 'barcode' && b.value === 'DEX99887766')).toBe(true);
    expect(textOf(doc)).toContain(TN);
  });

  it('falls back to our own number when no waybill has been issued', () => {
    const ours = buildLabelDoc({ ...label, externalAwb: null }, 58);
    expect(ours.blocks.some((b) => b.kind === 'barcode' && b.value === TN)).toBe(true);
  });

  it('shows the amount to collect, and says so when there is none', () => {
    expect(textOf(doc)).toContain('Rs. 2,385.00');
    expect(textOf(buildLabelDoc({ ...label, cod: null }, 58))).toContain('NO CASH TO COLLECT');
  });

  it('keeps the recipient and the return address apart', () => {
    const text = textOf(doc);
    expect(text).toContain('Deliver to');
    expect(text).toContain('Return to');
    expect(text).toContain('Kamala Silva');
    expect(text).toContain('Sunil Stores');
  });
});

/** Start + data + checksum + stop, plus the quiet zone a scanner needs. */
const barcodeDots = (value: string, module: number) => module * (11 * value.length + 35 + 20);

describe('barcode width', () => {
  it('keeps every barcode inside the paper it is printed on', () => {
    for (const doc of [buildReceiptDoc(receipt, 58), buildLabelDoc(label, 58), buildReceiptDoc(receipt, 80), buildLabelDoc(label, 80)]) {
      for (const b of doc.blocks) {
        if (b.kind !== 'barcode') continue;
        expect(barcodeDots(b.value, b.module ?? 2)).toBeLessThanOrEqual(doc.dots);
      }
    }
  });

  it('spends the width it has rather than always narrowing', () => {
    // An 11-character waybill fits at two dots per module on 58 mm; the
    // 15-character tracking number does not, and must come down to one.
    expect(barcodeModule('DEX99887766', 384)).toBe(2);
    expect(barcodeModule('LEO-2026-000458', 384)).toBe(1);
    expect(barcodeModule('LEO-2026-000458', 576)).toBe(2);
  });

  it('never returns a module width a printer would reject', () => {
    for (const len of [1, 5, 14, 15, 30, 120]) {
      for (const dots of [384, 576]) {
        const m = barcodeModule('X'.repeat(len), dots);
        expect(m).toBeGreaterThanOrEqual(1);
        expect(m).toBeLessThanOrEqual(4);
      }
    }
  });

  it('prints taller bars when the module had to come down to one dot', () => {
    const narrow = buildReceiptDoc(receipt, 58).blocks.find((b) => b.kind === 'barcode');
    const wide = buildReceiptDoc(receipt, 80).blocks.find((b) => b.kind === 'barcode');
    expect(narrow?.kind === 'barcode' && narrow.height).toBeGreaterThan(wide?.kind === 'barcode' ? wide.height ?? 0 : 0);
  });
});

/** What a QR actually measures on paper, at 203 dpi. */
const qrMm = (value: string, module: number) => (encodeQr(value, { errorCorrection: 'M' }).size * module) / 8;

describe('QR size', () => {
  it('prints the tracking QR big enough for a phone to lock on to', () => {
    // Four dots a module was 14.5 mm, which a phone camera over curling
    // thermal paper misses. Anything from 25 mm up reads first time.
    for (const doc of [buildReceiptDoc(receipt, 58), buildLabelDoc(label, 58), buildReceiptDoc(receipt, 80), buildLabelDoc(label, 80)]) {
      const qrs = doc.blocks.filter((b) => b.kind === 'qr');
      expect(qrs.length).toBeGreaterThan(0);
      for (const q of qrs) expect(qrMm(q.value, q.scale ?? 1)).toBeGreaterThanOrEqual(25);
    }
  });

  it('keeps every QR inside the paper, with clear space either side', () => {
    for (const doc of [buildReceiptDoc(receipt, 58), buildLabelDoc(label, 58), buildReceiptDoc(receipt, 80), buildLabelDoc(label, 80)]) {
      for (const q of doc.blocks) {
        if (q.kind !== 'qr') continue;
        const side = encodeQr(q.value, { errorCorrection: 'M' }).size * (q.scale ?? 1);
        expect(side + 4 * (q.scale ?? 1)).toBeLessThanOrEqual(doc.dots);
      }
    }
  });

  it('measures the module against the paper, not against a hopeful constant', () => {
    // A printer refuses a symbol wider than its head exactly as it refuses an
    // over-wide barcode, so the module is measured rather than assumed.
    for (const text of ['LEO-2026-000458', 'https://leoex.lk/track/LEO-2026-000458']) {
      for (const dots of [384, 576]) {
        const m = qrModule(text, dots);
        expect(m).toBeGreaterThanOrEqual(1);
        expect(m).toBeLessThanOrEqual(16);
        expect(encodeQr(text, { errorCorrection: 'M' }).size * m).toBeLessThanOrEqual(dots);
      }
    }
  });

  it('still prints, at the old size, for a payload it cannot measure', () => {
    // Our encoder stops at version 10. A payload past it must not take the
    // whole receipt down on its way to the printer.
    expect(() => qrModule('x'.repeat(600), 384)).not.toThrow();
    expect(qrModule('x'.repeat(600), 384)).toBe(4);
  });
});

describe('paper profiles', () => {
  it('falls back to 58 mm for a width nobody sells', () => {
    expect(paperProfile(57)).toEqual(paperProfile(58));
  });
});
