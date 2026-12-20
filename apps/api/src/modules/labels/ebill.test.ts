import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { EBILL_CSP, ebillPhotoPath, ebillToken, ebillTokenMatches, ebillUrl } from './ebill.js';
import { renderReceiptHtml, receiptSmsText, type ReceiptData } from './receipt-template.js';

const base: ReceiptData = {
  trackingNumber: 'LEO-2026-000123',
  companyName: 'LEOEX',
  sellerName: 'Kandy Traders',
  sender: { name: 'Nimal Perera', phone: '0771234567' },
  recipient: { name: 'Kasun Silva', phone: '0719876543', address: '12 Lake Road, Kandy' },
  serviceName: 'Standard',
  weightGrams: 1000,
  pieces: 1,
  charges: [{ label: 'Delivery charge', amount: money(45000n, 'LKR') }],
  dueNow: money(45000n, 'LKR'),
  collectOnDelivery: money(250000n, 'LKR'),
  deliveryPaidByRecipient: false,
  issuedAt: new Date('2026-09-29T04:00:00Z'),
  trackUrl: 'https://leoex.lk/track/LEO-2026-000123',
};

describe('e-bill link', () => {
  it('signs the same number to the same link, whatever its case', () => {
    expect(ebillToken('LEO-2026-000123')).toBe(ebillToken(' leo-2026-000123 '));
    expect(ebillToken('LEO-2026-000123')).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });

  it('gives the next parcel a different signature', () => {
    expect(ebillToken('LEO-2026-000124')).not.toBe(ebillToken('LEO-2026-000123'));
  });

  it('refuses a signature made for another parcel, a cut one and an empty one', () => {
    const t = ebillToken('LEO-2026-000123');
    expect(ebillTokenMatches('LEO-2026-000123', t)).toBe(true);
    expect(ebillTokenMatches('LEO-2026-000124', t)).toBe(false);
    expect(ebillTokenMatches('LEO-2026-000123', t.slice(0, 15))).toBe(false);
    expect(ebillTokenMatches('LEO-2026-000123', '')).toBe(false);
    expect(ebillTokenMatches('LEO-2026-000123', undefined as unknown as string)).toBe(false);
  });

  it('is a link on our own host, and the photos hang off it', () => {
    const url = ebillUrl('LEO-2026-000123');
    expect(url).toBe(`https://leoex.lk/v1/public/bill/LEO-2026-000123/${ebillToken('LEO-2026-000123')}`);
    expect(`https://leoex.lk${ebillPhotoPath('LEO-2026-000123', 42n)}`).toBe(`${url}/photo/42`);
  });
});

describe('e-bill page', () => {
  const html = renderReceiptHtml({
    ...base,
    ebill: true,
    photos: [
      { src: ebillPhotoPath(base.trackingNumber, 7n), takenAt: new Date('2026-09-29T04:01:00Z') },
      { src: ebillPhotoPath(base.trackingNumber, 8n) },
    ],
  });

  it('shows both photos and says what they are', () => {
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain('/photo/7"');
    expect(html).toContain('Parcel photos');
    expect(html).toContain('E-BILL');
  });

  it('runs under its own policy: no script, no buttons that need one', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<button/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(EBILL_CSP).toContain("default-src 'none'");
    expect(EBILL_CSP).not.toContain('script-src');
  });

  it('asks not to be indexed', () => {
    expect(html).toContain('noindex');
  });

  it('leaves the counter receipt as it was', () => {
    const paper = renderReceiptHtml(base);
    expect(paper).toContain('data-act="print"');
    expect(paper).not.toContain('<img ');
    expect(paper).not.toContain('E-BILL');
    expect(paper).toContain('<title>Receipt LEO-2026-000123</title>');
  });

  it('escapes what it is given', () => {
    const bad = renderReceiptHtml({ ...base, ebill: true, photos: [{ src: '"><script>alert(1)</script>' }] });
    expect(bad).not.toContain('<script>');
  });
});

describe('e-bill text message', () => {
  it('links to the bill instead of the tracking page, in two segments or fewer', () => {
    const text = receiptSmsText({
      companyName: 'LEOEX', trackingNumber: base.trackingNumber, recipientName: 'Kasun Silva Bandara',
      dueNow: base.dueNow, collectOnDelivery: base.collectOnDelivery, trackUrl: base.trackUrl,
      billUrl: ebillUrl(base.trackingNumber),
    });
    expect(text).toContain(`Bill: ${ebillUrl(base.trackingNumber)}`);
    expect(text).not.toContain('/track/');
    expect(text.length).toBeLessThanOrEqual(306);
  });
});
