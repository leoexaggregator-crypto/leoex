import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { renderReceiptHtml, receiptSmsText, type ReceiptData } from './receipt-template.js';

const TN = 'AVC-2026-000458';

const base: ReceiptData = {
  trackingNumber: TN,
  companyName: 'LEOEX',
  companyPhone: '0112 345 678',
  branchName: 'Nugegoda counter',
  branchAddress: '12 High Level Road, Nugegoda',
  sellerName: 'Silverline Traders',
  sender: { name: 'Nimal Perera', phone: '0771234567' },
  recipient: { name: 'Kamala Silva', phone: '0719876543', address: '44 Temple Road, Matara' },
  serviceName: 'Standard Delivery',
  courierName: 'DEX',
  weightGrams: 1500,
  pieces: 1,
  dimensionsCm: { l: 30, w: 20, h: 15 },
  isFragile: false,
  declaredValue: money(500000n, 'LKR'),
  charges: [{ label: 'Delivery charge', amount: money(45000n, 'LKR') }],
  dueNow: money(45000n, 'LKR'),
  collectOnDelivery: null,
  deliveryPaidByRecipient: false,
  notes: null,
  issuedAt: new Date('2026-09-05T09:02:00Z'),
  issuedBy: null,
  trackUrl: `https://leoex.lk/track/${TN}`,
};

describe('counter receipt', () => {
  it('prints the tracking number, the parties and the amount due', () => {
    const html = renderReceiptHtml(base);
    expect(html).toContain(TN);
    expect(html).toContain('Kamala Silva');
    expect(html).toContain('Nimal Perera');
    expect(html).toContain('44 Temple Road, Matara');
    expect(html).toContain('Rs. 450.00');
    expect(html).toContain('Total payable now');
  });

  it('carries a scannable barcode of the tracking number', () => {
    expect(renderReceiptHtml(base)).toContain('<svg');
  });

  it('states the dimensions and the weight the customer was charged on', () => {
    expect(renderReceiptHtml(base)).toContain('30×20×15 cm');
    expect(renderReceiptHtml(base)).toContain('1.50 kg');
  });

  it('shows the counter nothing to take when the recipient pays the delivery', () => {
    // COD inclusive: the rider collects goods and delivery together, so the
    // sender must not be handed a bill for the delivery a second time.
    const html = renderReceiptHtml({
      ...base,
      dueNow: money(0n, 'LKR'),
      collectOnDelivery: money(545000n, 'LKR'),
      deliveryPaidByRecipient: true,
    });
    expect(html).toContain('Paid at counter');
    expect(html).toContain('Rs. 0.00');
    expect(html).toContain('Rs. 5,450.00');
    expect(html).toContain('Goods and delivery charge together');
  });

  it('says the delivery is already paid when only the goods are collected', () => {
    const html = renderReceiptHtml({ ...base, collectOnDelivery: money(500000n, 'LKR') });
    expect(html).toContain('Goods only — delivery is already paid');
  });

  it('marks a reprint so two copies cannot pass as two parcels', () => {
    expect(renderReceiptHtml(base)).not.toContain('REPRINT');
    expect(renderReceiptHtml({ ...base, reprint: true })).toContain('REPRINT');
  });

  it('escapes text that would otherwise close a tag', () => {
    const html = renderReceiptHtml({ ...base, recipient: { ...base.recipient, name: '<script>alert(1)</script>' } });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders with everything optional left out', () => {
    const html = renderReceiptHtml({
      ...base,
      companyPhone: null, branchName: null, branchAddress: null,
      sender: null, dimensionsCm: null, declaredValue: null, notes: null,
    });
    expect(html).toContain(TN);
    expect(html).toContain('Silverline Traders');
  });
});

describe('the receipt survives the site CSP', () => {
  // The document is written into a blank tab, which inherits the opener's
  // Content-Security-Policy. leoex.lk serves `script-src 'self'` with no
  // 'unsafe-inline', so anything executable in here is dropped without an
  // error and the Print and Close buttons silently stop working — which is
  // exactly what happened on the web while the Android WebView, which has no
  // CSP, kept working. The opener wires the buttons instead.
  const html = renderReceiptHtml(base);

  it('carries no inline script', () => {
    expect(html).not.toMatch(/<script/i);
  });

  it('carries no inline event handler', () => {
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it('marks the buttons for the opener to wire', () => {
    expect(html).toContain('data-act="print"');
    expect(html).toContain('data-act="close"');
  });
});

describe('receipt SMS', () => {
  it('fits the tracking number, the amounts and the link into one message', () => {
    const text = receiptSmsText({
      companyName: 'LEOEX',
      trackingNumber: TN,
      recipientName: 'Kamala Silva',
      dueNow: money(45000n, 'LKR'),
      collectOnDelivery: money(500000n, 'LKR'),
      trackUrl: `https://leoex.lk/track/${TN}`,
    });
    expect(text).toContain(TN);
    expect(text).toContain('Rs. 450.00');
    expect(text).toContain('Rs. 5,000.00');
    expect(text).toContain('https://leoex.lk/track/');
    // Two GSM segments is 306 characters; anything longer costs a third SMS.
    expect(text.length).toBeLessThanOrEqual(306);
  });

  it('leaves out amounts that are zero rather than printing "Rs. 0.00"', () => {
    const text = receiptSmsText({
      companyName: 'LEOEX', trackingNumber: TN, recipientName: 'Kamala Silva',
      dueNow: money(0n, 'LKR'), collectOnDelivery: null, trackUrl: 'https://leoex.lk/t',
    });
    expect(text).not.toContain('Paid');
    expect(text).not.toContain('To collect');
  });
});
