import { describe, expect, it } from 'vitest';
import { matchesFilter, planSellerSms, renderSellerSms, smsSize, type SellerFacts } from './bulk-sms.js';

const now = new Date('2026-09-24T10:00:00Z');
const seller = (over: Partial<SellerFacts> = {}): SellerFacts => ({
  id: 1, businessName: 'Kalana stores', ownerName: 'Kalana', phone: '0771234567', status: 'APPROVED', isTest: false,
  createdAt: new Date('2026-09-10T08:00:00Z'), districts: ['Gampaha'], orders: 0, lastOrderAt: null, ...over,
});

describe('smsSize', () => {
  it('counts plain English as GSM: 160, then 153 per part', () => {
    expect(smsSize('a'.repeat(160))).toMatchObject({ unicode: false, segments: 1 });
    expect(smsSize('a'.repeat(161))).toMatchObject({ unicode: false, segments: 2 });
    expect(smsSize('a'.repeat(306))).toMatchObject({ segments: 2 });
    expect(smsSize('a'.repeat(307))).toMatchObject({ segments: 3 });
  });
  it('counts extension characters twice', () => {
    expect(smsSize(`${'a'.repeat(159)}€`)).toMatchObject({ units: 161, segments: 2 });
  });
  it('drops to 70 / 67 as soon as there is a Sinhala letter', () => {
    expect(smsSize('ආයුබෝවන්')).toMatchObject({ unicode: true, segments: 1 });
    expect(smsSize(`ආ${'a'.repeat(70)}`)).toMatchObject({ unicode: true, segments: 2 });
    expect(smsSize(`ආ${'a'.repeat(133)}`)).toMatchObject({ segments: 2 });
    expect(smsSize(`ආ${'a'.repeat(134)}`)).toMatchObject({ segments: 3 });
  });
  it('treats a curly quote as unicode too', () => {
    expect(smsSize('It’s here').unicode).toBe(true);
  });
  it('is zero for nothing', () => {
    expect(smsSize('').segments).toBe(0);
  });
});

describe('matchesFilter', () => {
  it('leaves test shops out unless asked', () => {
    expect(matchesFilter(seller({ isTest: true }), {}, now)).toBe(false);
    expect(matchesFilter(seller({ isTest: true }), { includeTest: true }, now)).toBe(true);
  });
  it('filters by status and district', () => {
    expect(matchesFilter(seller(), { statuses: ['SUSPENDED'] }, now)).toBe(false);
    expect(matchesFilter(seller(), { statuses: ['APPROVED', 'PENDING'] }, now)).toBe(true);
    expect(matchesFilter(seller(), { districts: ['Kandy'] }, now)).toBe(false);
    expect(matchesFilter(seller({ districts: ['Kandy', 'Gampaha'] }), { districts: ['Gampaha'] }, now)).toBe(true);
  });
  it('includes the whole of the "joined to" day', () => {
    const late = seller({ createdAt: new Date('2026-09-10T23:30:00Z') });
    expect(matchesFilter(late, { joinedTo: new Date('2026-09-10T00:00:00Z') }, now)).toBe(true);
    expect(matchesFilter(late, { joinedTo: new Date('2026-09-09T00:00:00Z') }, now)).toBe(false);
    expect(matchesFilter(late, { joinedFrom: new Date('2026-09-11T00:00:00Z') }, now)).toBe(false);
  });
  it('tells never-booked, active and idle sellers apart', () => {
    const never = seller();
    const recent = seller({ orders: 3, lastOrderAt: new Date('2026-09-20T00:00:00Z') });
    const idle = seller({ orders: 5, lastOrderAt: new Date('2026-08-01T00:00:00Z') });
    const pick = (activity: 'NEVER' | 'BOOKED' | 'ACTIVE' | 'IDLE') => [never, recent, idle].map((s) => matchesFilter(s, { activity, days: 30 }, now));
    expect(pick('NEVER')).toEqual([true, false, false]);
    expect(pick('BOOKED')).toEqual([false, true, true]);
    expect(pick('ACTIVE')).toEqual([false, true, false]);
    expect(pick('IDLE')).toEqual([false, false, true]);
  });
  it('searches name, owner, phone and #id', () => {
    expect(matchesFilter(seller(), { q: 'kalana' }, now)).toBe(true);
    expect(matchesFilter(seller(), { q: '1234' }, now)).toBe(true);
    expect(matchesFilter(seller(), { q: '#1' }, now)).toBe(true);
    expect(matchesFilter(seller(), { q: 'zzz' }, now)).toBe(false);
  });
});

describe('renderSellerSms / planSellerSms', () => {
  it('fills in the names', () => {
    expect(renderSellerSms('Hi {Owner}, {business} is live', seller())).toBe('Hi Kalana, Kalana stores is live');
  });
  it('skips bad numbers and exact repeats, but keeps two shops on one phone', () => {
    const plan = planSellerSms([
      seller({ id: 1 }),
      seller({ id: 2, businessName: 'Kalana stores 2' }),
      seller({ id: 3 }),
      seller({ id: 4, phone: '0112345678' }),
      seller({ id: 5, phone: '12' }),
    ], 'Hello {business}');
    expect(plan.send.map((p) => p.sellerId)).toEqual([1, 2]);
    expect(plan.send[0]).toMatchObject({ phone: '0771234567', body: 'Hello Kalana stores', segments: 1 });
    expect(plan.duplicates).toBe(1);
    expect(plan.invalid.map((i) => i.sellerId)).toEqual([4, 5]);
  });
  it('drops a repeat to the same number however it was typed', () => {
    const plan = planSellerSms([seller({ id: 1 }), seller({ id: 2, phone: '+94 77 123 4567' })], 'Same words');
    expect(plan.send).toHaveLength(1);
    expect(plan.duplicates).toBe(1);
  });
});
