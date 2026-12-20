import { describe, expect, it } from 'vitest';
import { money } from '@avc/money';
import { sellerAccount } from '../ledger/seller-account.js';
import { approvedAmount, paidOnProblem, topupReference, topupSummary } from './topups.js';

const z = money(0n, 'LKR');
const account = (over: Partial<Parameters<typeof sellerAccount>[0]> = {}) => sellerAccount({
  currency: 'LKR', creditLimit: money(500000n, 'LKR'),
  deliveryCharges: z, sellerMargin: z, serviceFees: z, codCollected: z, adjustments: z, ...over,
});

describe('topupSummary', () => {
  it('states what a seller in debt owes and nets pending slips out of what is left', () => {
    const s = topupSummary(account({ deliveryCharges: money(120000n, 'LKR') }), 50000n);
    expect(s.due_minor).toBe('120000');
    expect(s.pending_minor).toBe('50000');
    expect(s.left_to_pay_minor).toBe('70000');
  });

  it('never asks for a negative amount when the slips already cover it', () => {
    const s = topupSummary(account({ deliveryCharges: money(10000n, 'LKR') }), 50000n);
    expect(s.left_to_pay_minor).toBe('0');
  });

  it('owes nothing when the platform owes the seller', () => {
    const s = topupSummary(account({ codCollected: money(90000n, 'LKR') }), 0n);
    expect(s.due_minor).toBe('0');
    expect(s.balance_minor).toBe('90000');
  });

  it('asks only for posted charges, not parcels still on the road', () => {
    const s = topupSummary(account({ deliveryCharges: money(161500n, 'LKR'), inFlight: money(-134250n, 'LKR') }), 0n);
    expect(s.due_minor).toBe('27250');
    expect(s.left_to_pay_minor).toBe('27250');
    expect(s.on_the_way_minor).toBe('-134250');
  });

  it('nets cash already handed in out of the till figure', () => {
    const s = topupSummary(account({
      deliveryCharges: money(50000n, 'LKR'), senderPaidCharges: money(50000n, 'LKR'),
      adjustments: money(45000n, 'LKR'), paidIn: money(45000n, 'LKR'),
    }), 0n);
    expect(s.due_minor).toBe('5000');
    expect(s.in_your_till_minor).toBe('5000');
  });

  it('caps the till figure at what is actually due', () => {
    const s = topupSummary(account({
      deliveryCharges: money(30000n, 'LKR'), senderPaidCharges: money(30000n, 'LKR'),
      codCollected: money(20000n, 'LKR'),
    }), 0n);
    expect(s.due_minor).toBe('10000');
    expect(s.in_your_till_minor).toBe('10000');
  });
});

describe('paidOnProblem', () => {
  const now = new Date('2026-09-23T10:00:00Z');
  it('accepts today and recent days', () => {
    expect(paidOnProblem(new Date('2026-09-23'), now)).toBeNull();
    expect(paidOnProblem(new Date('2026-09-01'), now)).toBeNull();
  });
  it('refuses the future, the distant past and garbage', () => {
    expect(paidOnProblem(new Date('2026-09-26'), now)).toMatch(/future/);
    expect(paidOnProblem(new Date('2026-01-01'), now)).toMatch(/days old/);
    expect(paidOnProblem(new Date('nope'), now)).toMatch(/date/);
  });
});

describe('approval helpers', () => {
  it('books what arrived when the reviewer corrects the amount', () => {
    expect(approvedAmount(100000n, 95000n)).toBe(95000n);
    expect(approvedAmount(100000n, null)).toBe(100000n);
  });
  it('makes a reference the duplicate check can find', () => {
    expect(topupReference(12n, ' BOC-8812 ')).toBe('BOC-8812 (top-up #12)');
    expect(topupReference(12n, '')).toBe('top-up #12');
  });
});
