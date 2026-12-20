import { describe, expect, it } from 'vitest';
import { fromDecimalString } from '@avc/money';
import { Code128Error, checksum, decode, encode, toSvg, START_B, STOP } from './code128.js';
import { barcodeValueFor, renderLabelHtml, renderManifestHtml, qrPayloadFor, type LabelData } from './label-template.js';

const TN = 'AVC-2026-000458';

describe('Code 128 encoding', () => {
  it('encodes a single character exactly as the specification requires', () => {
    // Start B (104) + 'A' (33); checksum = (104 + 33*1) mod 103 = 34
    const e = encode('A');
    expect(e.symbols).toEqual([104, 33, 34, 106]);
    expect(e.checksum).toBe(34);
    // 11 modules each for start, data and check; 13 for stop.
    expect(e.totalModules).toBe(11 + 11 + 11 + 13);
  });

  it('starts with subset B and ends with stop', () => {
    const e = encode(TN);
    expect(e.symbols[0]).toBe(START_B);
    expect(e.symbols.at(-1)).toBe(STOP);
  });

  it('computes the weighted modulo-103 checksum', () => {
    // Position weights are 1,2,3… so reordering the data changes the checksum.
    expect(checksum(START_B, [33, 34])).not.toBe(checksum(START_B, [34, 33]));
    expect(checksum(START_B, [33, 34])).toBeLessThan(103);
  });

  it('round-trips our tracking number', () => {
    expect(decode(encode(TN).modules)).toBe(TN);
  });

  it('round-trips the whole printable ASCII range the subset covers', () => {
    for (let code = 32; code <= 126; code += 1) {
      const text = `X${String.fromCharCode(code)}Y`;
      expect(decode(encode(text).modules), `char ${code}`).toBe(text);
    }
  });

  it('round-trips a hundred sequential tracking numbers', () => {
    for (let i = 1; i <= 100; i += 1) {
      const tn = `AVC-2026-${String(i).padStart(6, '0')}`;
      expect(decode(encode(tn).modules)).toBe(tn);
    }
  });

  it('detects a corrupted symbol through the checksum', () => {
    const e = encode(TN);
    const corrupted = [...e.modules];
    // Modules 6-11 are the first data symbol; indices 8 and 9 differ, so
    // swapping them genuinely changes the symbol. (Swapping two equal modules
    // would corrupt nothing and quietly pass.)
    expect(corrupted[8]).not.toBe(corrupted[9]);
    [corrupted[8], corrupted[9]] = [corrupted[9]!, corrupted[8]!];
    expect(() => decode(corrupted)).toThrow(Code128Error);
  });

  it('rejects a character outside subset B rather than encoding something wrong', () => {
    expect(() => encode('AVCé')).toThrow(/outside Code 128 subset B/);
    expect(() => encode('')).toThrow(/empty/);
  });

  it('alternates bars and spaces, always starting and ending on a bar', () => {
    const e = encode(TN);
    // Every pattern has 6 elements except stop with 7, so the count is odd and
    // the run therefore begins and ends with a bar.
    expect(e.modules.length % 2).toBe(1);
  });
});

describe('barcode SVG', () => {
  it('includes a quiet zone on both sides', () => {
    const svg = toSvg(TN, { moduleWidth: 2, quietZoneModules: 10 });
    const width = Number(/width="([\d.]+)"/.exec(svg)![1]);
    const encoded = encode(TN);
    expect(width).toBe((encoded.totalModules + 20) * 2);
    // First bar starts after the quiet zone, never at x=0.
    expect(svg).toContain('<rect x="20.00"');
  });

  it('is self-contained with no external references', () => {
    // The SVG xmlns is a namespace identifier, not a fetch, so it is excluded.
    const svg = toSvg(TN).replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(svg).not.toMatch(/https?:|xlink:href|<image|url\(/);
  });

  it('carries an accessible label', () => {
    expect(toSvg(TN)).toContain(`aria-label="Barcode ${TN}"`);
  });

  it('escapes text rather than emitting raw markup', () => {
    expect(toSvg('A<B>C')).toContain('A&lt;B&gt;C');
  });
});

// ─── label ─────────────────────────────────────────────────────────────────

const baseLabel: LabelData = {
  trackingNumber: TN,
  platformName: 'AVC Dispatch',
  serviceName: 'Standard Delivery',
  recipient: {
    name: 'Nimali Perera', phone: '0771234567', line1: '42 Galle Road',
    city: 'Dehiwala', district: 'Colombo', postalCode: '10350', country: 'Sri Lanka',
  },
  sender: {
    name: 'ABC Fashion', phone: '0112345678', line1: '18 Main Street',
    city: 'Gampaha', district: 'Gampaha', postalCode: '11000',
  },
  branchName: 'Gampaha Branch',
  cod: fromDecimalString('12475.00', 'LKR'),
  weightGrams: 1400,
  pieces: 1,
  dimensionsCm: { l: 30, w: 20, h: 10 },
  courierName: 'AVC Local Express',
  externalAwb: 'DHL123456789',
  zoneCode: 'Z1',
  printedAt: new Date('2026-08-27T10:22:00Z'),
};

describe('shipping label', () => {
  const html = renderLabelHtml(baseLabel);

  it('shows our tracking number in the clear, under the brand as it is written', () => {
    expect(html).toContain(`<span class="tracking">${TN}</span>`);
    expect(html).toContain('<span class="tracking-label">AVC Dispatch</span>');
    // Upper-casing in CSS would undo whatever capitalisation the caller chose.
    expect(/\.tracking-label \{[^}]*text-transform/.test(html)).toBe(false);
  });

  it('encodes the carrier AWB in the bars — that is the number their hub scans', () => {
    const svgMatch = /<svg[\s\S]*?<\/svg>/.exec(html);
    expect(svgMatch).not.toBeNull();
    expect(svgMatch![0]).toContain('aria-label="Barcode DHL123456789"');
    expect(barcodeValueFor(baseLabel)).toBe('DHL123456789');
  });

  it('prints the encoded number under the bars so eye and scanner agree', () => {
    expect(html).toContain('<div class="barcode-value">DHL123456789</div>');
    expect(html).toContain('AVC Local Express waybill');
  });

  it('falls back to our tracking number before the carrier issues an AWB', () => {
    const unbooked = { ...baseLabel, externalAwb: null };
    expect(barcodeValueFor(unbooked)).toBe(TN);
    const svg = /<svg[\s\S]*?<\/svg>/.exec(renderLabelHtml(unbooked))!;
    expect(svg[0]).toContain(`aria-label="Barcode ${TN}"`);
  });

  it('keeps our tracking number the largest number on the label', () => {
    const trackingSize = Number(/\.tracking \{[^}]*font-size: (\d+)px/.exec(html)![1]);
    const awbSize = Number(/\.with-carrier \.barcode-value \{ font-size: (\d+)px/.exec(html)![1]);
    expect(trackingSize).toBeGreaterThan(awbSize);
  });

  it('keeps the bars inside a 4x6 label even for a long carrier waybill', () => {
    // 4in at 96dpi, less 8px padding and a 1px border on each side.
    const usable = 4 * 96 - 8 * 2 - 2;
    const longAwb = renderLabelHtml({ ...baseLabel, externalAwb: 'LK-DM-DEX-031831167' });
    const width = Number(/<svg[^>]*\swidth="([\d.]+)"/.exec(longAwb)![1]);
    expect(width).toBeLessThanOrEqual(usable);
  });

  it('prints the LEOEX mark, inlined and monochrome', () => {
    expect(html).toContain('<div class="brand"><img src="data:image/png;base64,');
    expect(html).toContain('filter: grayscale(100%)');
  });

  it('gives the COD amount maximum visual weight', () => {
    expect(html).toContain('Rs. 12,475.00');
    const codSize = Number(/\.cod-amount \{ font-size: (\d+)px/.exec(html)![1]);
    expect(codSize).toBeGreaterThanOrEqual(20);
  });

  it('says DO NOT COLLECT on a prepaid parcel rather than omitting the block', () => {
    const prepaid = renderLabelHtml({ ...baseLabel, cod: null });
    expect(prepaid).toContain('DO NOT COLLECT');
    expect(prepaid).toContain('Prepaid');
  });

  it('treats a zero COD amount as prepaid', () => {
    const zero = renderLabelHtml({ ...baseLabel, cod: fromDecimalString('0.00', 'LKR') });
    expect(zero).toContain('DO NOT COLLECT');
  });

  it('carries the same number in the QR as in the bars, bare and never a URL', () => {
    expect(qrPayloadFor(baseLabel)).toBe('DHL123456789');
    expect(qrPayloadFor(baseLabel)).toBe(barcodeValueFor(baseLabel));
    expect(qrPayloadFor(baseLabel)).not.toMatch(/https?:/);
  });

  it('falls back with the bars when there is no AWB, so the two never diverge', () => {
    const unbooked = { ...baseLabel, externalAwb: null };
    expect(qrPayloadFor(unbooked)).toBe(TN);
    expect(qrPayloadFor(unbooked)).toBe(barcodeValueFor(unbooked));
  });

  it('prints a real QR, not a placeholder box', () => {
    const codes = html.match(/<svg[\s\S]*?<\/svg>/g)!;
    expect(codes).toHaveLength(2);
    expect(codes[1]).toContain('aria-label="QR code DHL123456789"');
    expect(html).not.toContain('data-qr');
  });

  it('keeps the QR inside the box the layout gives it', () => {
    const side = Number(/\.qr-box \{ width: (\d+)px/.exec(html)![1]);
    const qr = html.match(/<svg[\s\S]*?<\/svg>/g)![1];
    expect(Number(/\swidth="([\d.]+)"/.exec(qr)![1])).toBeLessThanOrEqual(side);
  });

  it('includes the return address so an RTO can be delivered', () => {
    expect(html).toContain('Return to');
    expect(html).toContain('ABC Fashion');
    expect(html).toContain('Gampaha Branch');
  });

  it('renders the carrier strip when a carrier is assigned', () => {
    expect(html).toContain('<span class="carrier-name">AVC Local Express</span>');
    // …but does not repeat the AWB down here: it is already the headline number.
    expect(html).not.toContain('class="carrier-awb"');
  });

  it('omits the carrier strip entirely before booking', () => {
    const unbooked = renderLabelHtml({ ...baseLabel, courierName: null, externalAwb: null });
    expect(unbooked).not.toContain('class="carrier"');
    // The label is still printable — the seller is not blocked on the carrier.
    expect(unbooked).toContain(TN);
  });

  it('shows handling flags only when set', () => {
    expect(html).not.toContain('FRAGILE');
    expect(renderLabelHtml({ ...baseLabel, isFragile: true })).toContain('FRAGILE');
  });

  it('formats weight in kilograms once past a kilo', () => {
    expect(html).toContain('1.40 kg');
    expect(renderLabelHtml({ ...baseLabel, weightGrams: 400 })).toContain('400 g');
  });

  it('escapes a recipient name containing markup', () => {
    const hostile = renderLabelHtml({
      ...baseLabel,
      recipient: { ...baseLabel.recipient, name: '<script>alert(1)</script>' },
    });
    expect(hostile).not.toContain('<script>');
    expect(hostile).toContain('&lt;script&gt;');
  });

  it('sets a 4x6 page for thermal printing and A4 when asked', () => {
    expect(html).toContain('size: 4in 6in');
    expect(renderLabelHtml(baseLabel, 'PDF_A4')).toContain('size: A4');
  });

  it('is fully self-contained — no external CSS, fonts or images', () => {
    const withoutNamespaces = html.replace(/xmlns="[^"]*"/g, '');
    expect(withoutNamespaces).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<link|@import|<script/);
  });
});

describe('pickup manifest', () => {
  const manifest = renderManifestHtml({
    platformName: 'AVC Dispatch',
    branchName: 'Gampaha Branch',
    courierName: 'AVC Local Express',
    windowFrom: new Date('2026-08-27T09:00:00Z'),
    windowTo: new Date('2026-08-27T12:00:00Z'),
    rows: [
      { trackingNumber: 'AVC-2026-000458', recipientName: 'Nimali Perera', city: 'Dehiwala', cod: fromDecimalString('12475.00', 'LKR'), weightGrams: 1400 },
      { trackingNumber: 'AVC-2026-000459', recipientName: 'Sunil Fernando', city: 'Kandy', cod: null, weightGrams: 600 },
      { trackingNumber: 'AVC-2026-000460', recipientName: 'Ayesha Khan', city: 'Jaffna', cod: fromDecimalString('3200.50', 'LKR'), weightGrams: 2200 },
    ],
  });

  it('lists every parcel by our tracking number', () => {
    for (const tn of ['AVC-2026-000458', 'AVC-2026-000459', 'AVC-2026-000460']) {
      expect(manifest).toContain(tn);
    }
  });

  it('totals COD across the manifest so the rider signs for a known amount', () => {
    expect(manifest).toContain('Rs. 15,675.50');
  });

  it('totals weight', () => {
    expect(manifest).toContain('4.20 kg');
  });

  it('shows a dash rather than zero for a prepaid parcel', () => {
    expect(manifest).toContain('<td class="n">—</td>');
  });

  it('carries a signature block for the handover', () => {
    expect(manifest).toContain('Collected by');
    expect(manifest).toContain('Handed over by');
  });
});
