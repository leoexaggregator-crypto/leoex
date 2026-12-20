import { describe, expect, it } from 'vitest';
import { ageDebt, byParcel, noticeCsv, noticeHtml, noticeLinkValid, noticeUrl, payToSms, reminderSms, type Receivable } from './receivables.js';

const NOW = new Date('2026-10-04T06:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const line = (ago: number, amountMinor: bigint, ref = 'LEO-1') => ({ at: daysAgo(ago), label: 'Delivery charge (prepaid parcel)', ref, amountMinor });

describe('ageing a shop’s debt', () => {
  it('ages unpaid charges from the day they were posted', () => {
    const a = ageDebt([line(20, -44750n, 'A'), line(10, -39000n, 'B'), line(2, -40250n, 'C')], NOW);
    expect(a.dueMinor).toBe(124000n);
    expect(a.buckets).toEqual({ current: 40250n, d8to14: 39000n, d15to30: 44750n, over30: 0n });
    expect(a.overdueMinor).toBe(83750n);
    expect(a.oldestDays).toBe(20);
    expect(a.items.map((i) => i.ref)).toEqual(['A', 'B', 'C']);
  });

  it('takes a payment off the oldest charge first', () => {
    const a = ageDebt([line(20, -44750n, 'A'), line(10, -39000n, 'B'), line(5, 50000n, 'paid')], NOW);
    // 447.50 cleared in full, 52.50 of the second.
    expect(a.items).toHaveLength(1);
    expect(a.items[0]).toMatchObject({ ref: 'B', chargedMinor: 39000n, openMinor: 33750n, ageDays: 10, overdue: true });
    expect(a.dueMinor).toBe(33750n);
  });

  it('holds money that came in first against the charges that follow', () => {
    const a = ageDebt([line(12, 100000n, 'cod'), line(9, -44750n, 'A'), line(3, -70000n, 'B')], NOW);
    expect(a.dueMinor).toBe(14750n);
    expect(a.items[0]).toMatchObject({ ref: 'B', openMinor: 14750n, overdue: false });
    expect(a.overdueMinor).toBe(0n);
  });

  it('shows nothing for a shop that is square or in credit', () => {
    expect(ageDebt([line(9, -44750n), line(3, 44750n)], NOW)).toMatchObject({ dueMinor: 0n, overdueMinor: 0n, oldestAt: null, items: [] });
    expect(ageDebt([line(9, 90000n), line(3, -44750n)], NOW).dueMinor).toBe(0n);
  });

  it('always adds up to the closing balance of the lines', () => {
    const lines = [line(40, -10000n), line(33, 2500n), line(21, -70050n), line(15, -1n), line(9, 30000n), line(1, -5000n)];
    const closing = lines.reduce((s, l) => s + l.amountMinor, 0n);
    const a = ageDebt(lines, NOW);
    expect(a.dueMinor).toBe(-closing);
    expect(a.buckets.current + a.buckets.d8to14 + a.buckets.d15to30 + a.buckets.over30).toBe(a.dueMinor);
  });

  it('uses the payment term it is given', () => {
    expect(ageDebt([line(10, -5000n)], NOW, 14).overdueMinor).toBe(0n);
    expect(ageDebt([line(10, -5000n)], NOW, 7).overdueMinor).toBe(5000n);
  });
});

const receivable = (over: Partial<Receivable> = {}): Receivable => ({
  sellerId: 7, sellerName: 'Amasha <Bookshop> & communication', ownerName: null, phone: '0771234567', status: 'APPROVED', currency: 'LKR',
  balanceMinor: -1119000n, inFlightMinor: -262000n, inFlightParcels: 4,
  ageing: ageDebt([line(20, -500000n, 'LEO-2026-000046'), line(3, -357000n, 'LEO-2026-000118')], NOW),
  lastPayment: null, pendingSlips: { count: 0, amountMinor: 0n }, lastReminderAt: null, ties: true, ...over,
});

describe('the notice link', () => {
  it('opens with its own signature and nothing else', () => {
    const url = noticeUrl(7, NOW);
    const [, id, exp, token] = url.match(/due\/(\d+)\/(\d+)\/([\w-]+)$/)!;
    expect(noticeLinkValid(Number(id), Number(exp), token!, NOW)).toBe(true);
    expect(noticeLinkValid(8, Number(exp), token!, NOW)).toBe(false);
    expect(noticeLinkValid(7, Number(exp) + 1, token!, NOW)).toBe(false);
    expect(noticeLinkValid(7, Number(exp), `${token!.slice(0, -1)}x`, NOW)).toBe(false);
  });

  it('stops opening after thirty days', () => {
    const url = noticeUrl(7, NOW);
    const [, , exp, token] = url.match(/due\/(\d+)\/(\d+)\/([\w-]+)$/)!;
    expect(noticeLinkValid(7, Number(exp), token!, new Date(NOW.getTime() + 29 * 86_400_000))).toBe(true);
    expect(noticeLinkValid(7, Number(exp), token!, new Date(NOW.getTime() + 32 * 86_400_000))).toBe(false);
  });
});

describe('what the shop is sent', () => {
  it('texts the amount, the overdue part and the link in two segments', () => {
    const sms = reminderSms(receivable(), 'https://leoex.lk/v1/public/due/7/20395/AbCdEfGhIjKlMnOp', '011 727 5335', NOW);
    // Sunday: the charge from 20 days ago was on last Monday's bill and is late; the newer one is next Monday's.
    expect(sms).toContain('Rs 5,000.00 was due Mon 28 Sept, 3:00 PM and is not paid'.replace('Sept', 'Sep'));
    expect(sms).toContain('https://leoex.lk/v1/public/due/7/');
    expect(sms.length).toBeLessThanOrEqual(306);
  });

  it('puts the bank account in the text when one is set', () => {
    const payTo = 'Account name: Magnum Nature\nBank: Sampath Bank\nBranch: Gampaha\nAccount number: 021210007382';
    expect(payToSms(payTo)).toBe(' Pay to: Name Magnum Nature, Sampath Bank, Gampaha branch, A/C 021210007382.');
    expect(payToSms('  \n')).toBe('');
    const sms = reminderSms(receivable(), 'https://leoex.lk/v1/public/due/7/20395/AbCdEfGhIjKlMnOp', '011 727 5335', NOW, payTo);
    expect(sms).toContain('A/C 021210007382');
    expect(sms).toContain('Upload the slip in the app.');
    expect(sms.length).toBeLessThanOrEqual(306);
  });

  it('itemises the notice, escapes the shop name and never shows a customer', () => {
    const html = noticeHtml(receivable(), { payTo: 'Commercial Bank\nAcc 1234567890 <LEOEX>', hotline: '011 727 5335', whatsapp: '078 727 5335', now: NOW });
    expect(html).toContain('Amasha &lt;Bookshop&gt; &amp; communication');
    expect(html).toContain('Overdue — was due Mon 28 Sep, 3:00 PM');
    expect(html).toContain('Rs 5,000.00');
    expect(html).toContain('Next bill · due Mon 5 Oct, 3:00 PM');
    expect(html).toContain('Rs 3,570.00');
    expect(html).toContain('Rs 8,570.00');
    expect(html).toContain('LEO-2026-000046');
    expect(html).toContain('Acc 1234567890 &lt;LEOEX&gt;');
    expect(html).toContain('Rs 2,620.00');
    expect(html).not.toMatch(/<script|onclick=/i);
  });

  it('leads with the coming Monday when the notice goes out early', () => {
    const html = noticeHtml(receivable({ ageing: ageDebt([line(3, -357000n, 'LEO-2026-000118')], NOW) }), { payTo: 'Bank: Sampath Bank\nAccount number: 021210007382', hotline: '', whatsapp: '', now: NOW });
    expect(html).toContain('Amount to pay');
    expect(html).toContain('Pay before Mon 5 Oct, 3:00 PM');
    expect(html).not.toMatch(/Nothing due|this Monday/i);
    expect(html).toContain('<div class="kv acc"><span>Account number</span><b>021210007382</b></div>');
  });

  it('says so when nothing is payable', () => {
    const html = noticeHtml(receivable({ ageing: ageDebt([], NOW), inFlightMinor: 0n }), { payTo: '', hotline: '', whatsapp: '', now: NOW });
    expect(html).toContain('Nothing to pay');
    expect(html).not.toContain('How to pay');
  });
});

describe('one line per parcel', () => {
  it('adds a parcel’s two legs together and keeps other lines apart', () => {
    const a = ageDebt([line(9, -30000n, 'LEO-1'), line(9, -6500n, 'LEO-1'), line(2, -37500n, 'LEO-2'), { at: daysAgo(1), label: 'Return fee', ref: null, amountMinor: -30000n }], NOW);
    const rows = byParcel(a.items);
    expect(rows.map((r) => [r.ref, r.openMinor, r.overdue])).toEqual([['LEO-1', 36500n, true], ['LEO-2', 37500n, false], [null, 30000n, false]]);
    expect(rows.reduce((s, r) => s + r.openMinor, 0n)).toBe(a.dueMinor);
  });
});

describe('the bill as a spreadsheet', () => {
  it('lists each parcel under the Monday it is due and guards against formulas', () => {
    const r = receivable({ ageing: ageDebt([line(20, -500000n, '=HYPERLINK("x")'), line(3, -357000n, 'LEO-2026-000118')], NOW) });
    const csv = noticeCsv(r, NOW);
    expect(csv).toContain("This Monday,\"Mon 28 Sep, 3:00 PM\",2026-09-14,\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csv).toContain('Next Monday,"Mon 5 Oct, 3:00 PM",2026-10-01,LEO-2026-000118,Delivery charge (prepaid parcel),3570.00');
    expect(csv).toContain('To pay this Monday,5000.00');
  });
});

