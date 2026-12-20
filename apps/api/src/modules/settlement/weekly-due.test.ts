import { describe, expect, it } from 'vitest';
import { ageDebt } from './receivables.js';
import { AUTO_REASON_PREFIX, deadlineText, graceReason, graceUntil, verdict, weekWindow, weeklyDue, type ShopFacts } from './weekly-due.js';

// Colombo is UTC+5:30. Monday 5 Oct 2026 00:00 Colombo = Sunday 4 Oct 18:30 UTC.
const colombo = (iso: string) => new Date(`${iso}+05:30`);
const line = (iso: string, amountMinor: bigint, ref = 'P') => ({ at: colombo(iso), label: 'Delivery charge', ref, amountMinor });

describe('the week', () => {
  it('starts Monday 00:00 and is due Monday 3 PM, Sri Lanka time', () => {
    const w = weekWindow(colombo('2026-10-07T10:00:00'));
    expect(w.cutoff.toISOString()).toBe('2026-10-04T18:30:00.000Z');
    expect(w.deadline.toISOString()).toBe('2026-10-05T09:30:00.000Z');
    expect(w.nextDeadline.toISOString()).toBe('2026-10-12T09:30:00.000Z');
    expect(deadlineText(w.deadline)).toBe('Mon 5 Oct, 3:00 PM');
  });

  it('treats Sunday night as the old week and Monday 00:00 as the new one', () => {
    expect(weekWindow(colombo('2026-10-04T23:59:00')).cutoff.toISOString()).toBe('2026-09-27T18:30:00.000Z');
    expect(weekWindow(colombo('2026-10-05T00:00:00')).cutoff.toISOString()).toBe('2026-10-04T18:30:00.000Z');
  });
});

describe('the weekly bill', () => {
  const lines = [line('2026-09-30T10:00:00', -52000n, 'A'), line('2026-10-03T10:00:00', -48000n, 'B'), line('2026-10-05T08:00:00', -52000n, 'C')];

  it('bills what was unpaid before Monday, and holds Monday’s own charges for next week', () => {
    const now = colombo('2026-10-05T10:00:00');
    const d = weeklyDue(ageDebt(lines, now), now);
    expect(d.billMinor).toBe(100000n);
    expect(d.billItems.map((i) => i.ref)).toEqual(['A', 'B']);
    expect(d.nextMinor).toBe(52000n);
    expect(d.late).toBe(false);
  });

  it('is late from 3 PM on', () => {
    expect(weeklyDue(ageDebt(lines, colombo('2026-10-05T14:59:00')), colombo('2026-10-05T14:59:00')).late).toBe(false);
    expect(weeklyDue(ageDebt(lines, colombo('2026-10-05T15:00:00')), colombo('2026-10-05T15:00:00')).late).toBe(true);
  });

  it('is cleared by paying the bill, leaving next week untouched', () => {
    const now = colombo('2026-10-05T16:00:00');
    const d = weeklyDue(ageDebt([...lines, line('2026-10-05T13:00:00', 100000n, 'paid')], now), now);
    expect(d.billMinor).toBe(0n);
    expect(d.late).toBe(false);
    expect(d.nextMinor).toBe(52000n);
  });

  it('keeps an unpaid bill on the next Monday too', () => {
    const now = colombo('2026-10-12T09:00:00');
    const d = weeklyDue(ageDebt(lines, now), now);
    expect(d.billMinor).toBe(152000n);
  });
});

describe('what the rule does with a shop', () => {
  const ON = colombo('2026-10-01T00:00:00');
  const owing = (now: Date, over: Partial<ShopFacts> = {}): ShopFacts => ({
    status: 'APPROVED', statusReason: null, pendingSlipsMinor: 0n, ties: true, lastReminderAt: null,
    due: weeklyDue(ageDebt([line('2026-09-30T10:00:00', -52000n)], now), now), ...over,
  });

  it('does nothing while the rule is switched off', () => {
    const now = colombo('2026-10-05T16:00:00');
    expect(verdict(owing(now), now, null)).toEqual({ action: 'NONE' });
  });

  it('reminds once on Monday morning, from 9 AM', () => {
    expect(verdict(owing(colombo('2026-10-05T08:30:00')), colombo('2026-10-05T08:30:00'), ON).action).toBe('NONE');
    expect(verdict(owing(colombo('2026-10-05T09:05:00')), colombo('2026-10-05T09:05:00'), ON).action).toBe('REMIND');
    const now = colombo('2026-10-05T11:00:00');
    expect(verdict(owing(now, { lastReminderAt: colombo('2026-10-05T09:05:00') }), now, ON).action).toBe('NONE');
  });

  it('suspends at 3 PM when the bill is unpaid', () => {
    const now = colombo('2026-10-05T15:01:00');
    expect(verdict(owing(now), now, ON)).toEqual({ action: 'SUSPEND' });
  });

  it('holds off when a slip covering the bill is in our queue, or the books do not tie', () => {
    const now = colombo('2026-10-05T15:01:00');
    expect(verdict(owing(now, { pendingSlipsMinor: 52000n }), now, ON).action).toBe('HOLD');
    expect(verdict(owing(now, { pendingSlipsMinor: 51999n }), now, ON).action).toBe('SUSPEND');
    expect(verdict(owing(now, { ties: false }), now, ON).action).toBe('HOLD');
  });

  it('never suspends for a Monday that passed before the rule was switched on', () => {
    const now = colombo('2026-10-06T10:00:00');
    expect(verdict(owing(now), now, colombo('2026-10-06T09:00:00')).action).toBe('NONE');
    const next = colombo('2026-10-12T15:01:00');
    expect(verdict(owing(next), next, colombo('2026-10-06T09:00:00')).action).toBe('SUSPEND');
  });

  it('lifts its own suspension once the bill is paid, and nobody else’s', () => {
    const now = colombo('2026-10-06T10:00:00');
    const paid = weeklyDue(ageDebt([line('2026-09-30T10:00:00', -52000n), line('2026-10-06T09:00:00', 52000n)], now), now);
    expect(verdict(owing(now, { status: 'SUSPENDED', statusReason: `${AUTO_REASON_PREFIX}: Rs 520.00`, due: paid }), now, ON)).toEqual({ action: 'LIFT' });
    expect(verdict(owing(now, { status: 'SUSPENDED', statusReason: 'not answer phone', due: paid }), now, ON)).toEqual({ action: 'NONE' });
    expect(verdict(owing(now, { status: 'SUSPENDED', statusReason: `${AUTO_REASON_PREFIX}: Rs 520.00` }), now, ON)).toEqual({ action: 'NONE' });
  });

  it('lifts even after the rule is switched off again', () => {
    const now = colombo('2026-10-06T10:00:00');
    const paid = weeklyDue(ageDebt([], now), now);
    expect(verdict(owing(now, { status: 'SUSPENDED', statusReason: `${AUTO_REASON_PREFIX}`, due: paid }), now, null)).toEqual({ action: 'LIFT' });
  });

  it('leaves a shop on a day’s grace alone, and suspends it again when the day ends unpaid', () => {
    const given = colombo('2026-10-06T10:00:00');
    const until = new Date(given.getTime() + 24 * 60 * 60 * 1000);
    const reason = graceReason(until);
    expect(graceUntil(reason)?.toISOString()).toBe(until.toISOString());
    expect(reason).toContain('Wed 7 Oct, 10:00 AM');
    const during = colombo('2026-10-07T09:59:00');
    expect(verdict(owing(during, { statusReason: reason }), during, ON)).toEqual({ action: 'HOLD', why: 'given one day to pay, until Wed 7 Oct, 10:00 AM' });
    const after = colombo('2026-10-07T10:00:00');
    expect(verdict(owing(after, { statusReason: reason }), after, ON)).toEqual({ action: 'SUSPEND' });
  });

  it('reads no grace from any other reason', () => {
    expect(graceUntil(null)).toBeNull();
    expect(graceUntil('not answer phone')).toBeNull();
    expect(graceUntil(`${AUTO_REASON_PREFIX}: Rs 520.00`)).toBeNull();
    expect(graceUntil('Weekly payment grace until someday')).toBeNull();
  });
});
