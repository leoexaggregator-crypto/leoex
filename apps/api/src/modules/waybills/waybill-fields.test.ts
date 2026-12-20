import { describe, expect, it } from 'vitest';
import { parseWaybillFields, toLines, type TextItem } from './waybill-fields.js';

/**
 * Pages are written as coordinates rather than checked in as PDFs.
 *
 * A real waybill carries a real recipient's name, address and phone number,
 * and a fixture is a file copied to every machine that ever builds this. These
 * are the exact layouts four real Daraz Express waybills produced, read off
 * their text layers: same columns, same baselines, same font sizes.
 */
const item = (text: string, x: number, y: number, size = 8): TextItem => ({ text, x, y, size });

/** LEO-2026-000035: prepaid, `L-DGN-D2`. */
const PREPAID: TextItem[] = [
  item('Sales_order', 66, 30, 10), item('3PV', 222, 30, 10),
  item('Tracking Number:LK-DM-DEX-031849621', 55, 133, 10),
  item('STANDARD', 217, 155),
  item('2 KG', 228, 173),
  item('Qty', 171, 188), item('Description', 199, 188),
  item('Product 1', 200, 197, 7),
  item('1', 178, 214, 21),
  item('Non-COD', 219, 236),
  item('L-DGN-D2', 52, 258, 18),
  item('Order Number: LEO-2026-000035', 115, 273),
  item('Recipient :', 143, 288), item('Mrs Ranjani Devi', 191, 288),
  item('19 Temple Road,Ambakotte,kengalla,Kandy', 144, 300),
  item('Kandy', 143, 331),
  item('Kengalla', 143, 340, 7),
  item('0743276167', 143, 353),
  item('Leo Ex', 145, 371, 7),
  item('Shipper Address', 144, 382, 7),
  item('176/B Colombo Rd, Gampaha 11000 , Western,', 144, 389, 7),
  item('Gampaha, Gampaha Town', 144, 396, 7),
  item('Drop-off', 89, 417), item('AWB Print', 220, 417),
  item('Date:2026-09-07', 208, 425),
];

/** LEO-2026-000038: COD 1120, with the amount set beside the routing code. */
const COD: TextItem[] = [
  item('Tracking Number:LK-DM-DEX-031849787', 55, 133, 10),
  item('STANDARD', 217, 155),
  item('5 KG', 228, 173),
  item('Qty', 171, 188), item('Description', 199, 188),
  item('1', 200, 197, 7),
  item('1', 178, 214, 21),
  item('COD', 228, 236),
  item('L-ABL-D2', 54, 256, 18), item('1120', 254, 256, 10),
  item('Order Number: LEO-2026-000038', 115, 273),
  item('Recipient :', 143, 288), item('Mrs H Chandani Susanthika', 191, 288),
  item('389/A Idamthota ,Ambalangoda', 144, 300),
  item('0767142490', 143, 353),
  item('Magnum Xpress Courier gampaha', 145, 371, 7),
  item('Shipper Address', 144, 382, 7),
  item('176/B Colombo Rd, Gampaha 11000, Western,', 144, 389, 7),
  item('Drop-off', 89, 417),
];

const parse = (items: TextItem[]) => parseWaybillFields(toLines(items));

describe('reading a waybill as fields', () => {
  it('reads the carrier number, ours, and the sort code', () => {
    const f = parse(PREPAID);
    expect(f.awb).toBe('LK-DM-DEX-031849621');
    expect(f.orderNumber).toBe('LEO-2026-000035');
    expect(f.routingCode).toBe('L-DGN-D2');
  });

  it('reads every shape of sort code this carrier has issued', () => {
    // Four real waybills, four shapes — one of them mixed case with a
    // partner's name in it. The size, not the pattern, is what picks it out.
    for (const code of ['L-DGN-D2', 'L-ABL-D2', 'L-GAM-D1-3', 'L-JetexB-F1']) {
      const items = PREPAID.map((i) => (i.text === 'L-DGN-D2' ? { ...i, text: code } : i));
      expect(parse(items).routingCode).toBe(code);
    }
  });

  it('keeps the lane on the end of a sort code', () => {
    // `L-GAM-D1` where the page says `L-GAM-D1-3` is the right hub and the
    // wrong lane, and nothing downstream would notice.
    const items = PREPAID.map((i) => (i.text === 'L-DGN-D2' ? { ...i, text: 'L-GAM-D1-3' } : i));
    expect(parse(items).routingCode).toBe('L-GAM-D1-3');
  });

  it('does not mistake the waybill or order number for the sort code', () => {
    const f = parse(PREPAID);
    expect(f.routingCode).not.toBe(f.awb);
    expect(f.routingCode).not.toBe(f.orderNumber);
  });

  it('reads "Non-COD" as prepaid and prints no amount for it', () => {
    const f = parse(PREPAID);
    expect(f.isCod).toBe(false);
    expect(f.codText).toBeNull();
  });

  it('finds the amount to collect, which the page prints bare beside the sort code', () => {
    const f = parse(COD);
    expect(f.isCod).toBe(true);
    expect(f.codText).toBe('1120');
  });

  it('separates the recipient from the shipper, who share a column', () => {
    const f = parse(PREPAID);
    expect(f.recipient.name).toBe('Mrs Ranjani Devi');
    expect(f.recipient.phone).toBe('0743276167');
    expect(f.recipient.lines).toContain('19 Temple Road,Ambakotte,kengalla,Kandy');
    // The shipper's name sits one line above "Shipper Address", in the same
    // column — without that boundary it reads as part of the delivery address.
    expect(f.recipient.lines).not.toContain('Leo Ex');
    expect(f.shipper.name).toBe('Leo Ex');
    expect(f.shipper.lines[0]).toContain('176/B Colombo Rd');
  });

  it('reads the fields that share a baseline with something else', () => {
    // "Drop-off" sits beside "AWB Print"; a line-wide match finds neither.
    expect(parse(PREPAID).deliveryType).toBe('Drop-off');
    expect(parse(PREPAID).orderType).toBe('3PV');
  });

  it('reads the service, weight and quantity from their own columns', () => {
    const f = parse(PREPAID);
    expect(f.service).toBe('STANDARD');
    expect(f.weight).toBe('2 KG');
    expect(f.pieces).toBe('1');
    expect(f.description).toBe('Product 1');
    expect(f.printedOn).toBe('2026-09-07');
  });

  // LEO-2026-000040: the name is too long for its box and wraps under itself,
  // four points above the first address line.
  it('keeps the second line of a recipient name that wraps', () => {
    const f = parse([
      item('Recipient :', 143.2, 287.7), item('Mrs M H Nanda Sunil', 190.9, 288.5),
      item('Padmalatha', 190.9, 296.5),
      item('Mahaiyawa waththa ,Morathiha,Kurunagaka', 144, 300.5),
      item('Morathiha, Kurunegala', 144, 308.5),
      item('Sri Lanka', 144, 316.5),
      item('Kurunegala', 143.1, 331), item('Kurunegala Town', 143.1, 339.9, 7),
      item('0773737001', 143.4, 353.2),
      item('Magnum Xpress Courier gampaha', 145, 371, 7),
      item('Shipper Address', 144, 382, 7),
    ]);
    expect(f.recipient.name).toBe('Mrs M H Nanda Sunil Padmalatha');
    expect(f.recipient.phone).toBe('0773737001');
    expect(f.recipient.lines).toEqual([
      'Mahaiyawa waththa ,Morathiha,Kurunagaka', 'Morathiha, Kurunegala', 'Sri Lanka', 'Kurunegala', 'Kurunegala Town',
    ]);
  });

  it('does not pull the address into a name that fits on one line', () => {
    const f = parse(COD);
    expect(f.recipient.name).toBe('Mrs H Chandani Susanthika');
    expect(f.recipient.lines[0]).toBe('389/A Idamthota ,Ambalangoda');
  });

  it('keeps a wrapped name out of an address line it shares a baseline with', () => {
    const f = parse([
      item('Recipient :', 143, 288), item('Mrs M H Nanda Sunil', 191, 288),
      item('Mahaiyawa waththa', 144, 300), item('Padmalatha', 191, 299),
      item('0773737001', 143, 353),
    ]);
    expect(f.recipient.name).toBe('Mrs M H Nanda Sunil Padmalatha');
    expect(f.recipient.lines).toEqual(['Mahaiyawa waththa']);
  });

  it('returns nulls rather than throwing on a page it has never seen', () => {
    const f = parse([item('Some other carrier', 10, 10)]);
    expect(f.awb).toBeNull();
    expect(f.routingCode).toBeNull();
    expect(f.recipient.name).toBeNull();
    expect(f.recipient.lines).toEqual([]);
  });

  it('groups items into lines by baseline, left to right', () => {
    const lines = toLines([item('second', 100, 20), item('first', 10, 20), item('below', 10, 40)]);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.text).toBe('first second');
    expect(lines[1]?.text).toBe('below');
  });
});
