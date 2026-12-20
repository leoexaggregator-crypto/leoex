import { describe, expect, it } from 'vitest';
import { describeCycle, lastDuePayout, nextPayout, type SettlementCycle } from './cycle.js';

/** 10:00 Colombo on the given day. */
const at = (day: string) => new Date(`${day}T04:30:00Z`);
/** 02:00 Colombo — 20:30 UTC the day before, which is where UTC bucketing goes wrong. */
const beforeDawn = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 5.5 * 3_600_000 + 2 * 3_600_000);

const next = (c: SettlementCycle, d: number | null, day: string) => nextPayout(c, d, at(day));

describe('weekly payouts', () => {
  // 2026-09-07 is a Monday.
  it('lands on the configured weekday', () => {
    expect(next('WEEKLY', 1, '2026-09-03')?.payoutOn).toBe('2026-09-07');
  });

  it('settles the seven days ending the day before', () => {
    const s = next('WEEKLY', 1, '2026-09-03')!;
    expect([s.from, s.to]).toEqual(['2026-08-31', '2026-09-06']);
  });

  it('still says "today" on payout morning, before the run has happened', () => {
    // A seller checking at 9am on Monday is owed "today", not "next Monday".
    expect(next('WEEKLY', 1, '2026-09-07')?.payoutOn).toBe('2026-09-07');
  });

  it('moves to the following week once the day has passed', () => {
    expect(next('WEEKLY', 1, '2026-09-08')?.payoutOn).toBe('2026-09-14');
  });

  it('honours a different payout day', () => {
    // Friday.
    expect(next('WEEKLY', 5, '2026-09-03')?.payoutOn).toBe('2026-09-04');
  });

  it('defaults to Monday when no day is configured', () => {
    expect(next('WEEKLY', null, '2026-09-03')?.payoutOn).toBe('2026-09-07');
  });

  it('reads the Colombo day, not the UTC one', () => {
    // 02:00 Monday in Colombo is still Sunday in UTC. Getting this wrong tells
    // a seller their payout is a week away on the morning it is due.
    expect(nextPayout('WEEKLY', 1, beforeDawn('2026-09-07'))?.payoutOn).toBe('2026-09-07');
  });
});

describe('the other cycles', () => {
  it('settles yesterday, daily', () => {
    const s = next('DAILY', null, '2026-09-07')!;
    expect([s.payoutOn, s.from, s.to]).toEqual(['2026-09-07', '2026-09-06', '2026-09-06']);
  });

  it('covers a fortnight on the biweekly cycle', () => {
    const s = next('BIWEEKLY', 1, '2026-09-01')!;
    expect(s.to).toBe(new Date(Date.parse(`${s.payoutOn}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
    expect(Math.round((Date.parse(s.to) - Date.parse(s.from)) / 86_400_000)).toBe(13);
  });

  it('puts every biweekly seller on the same days, whenever they signed up', () => {
    // Anchored to a fixed Monday, so two shops asking on different days of the
    // same fortnight get the same answer and consecutive payouts are exactly
    // two weeks apart. A payout run is then one reviewable list, rather than
    // every shop drifting on a fortnight of its own.
    const first = next('BIWEEKLY', 1, '2026-09-01')!.payoutOn;
    expect(next('BIWEEKLY', 1, '2026-09-08')!.payoutOn).toBe(first);

    const dayAfter = new Date(Date.parse(`${first}T00:00:00Z`) + 86_400_000);
    expect(Date.parse(nextPayout('BIWEEKLY', 1, dayAfter)!.payoutOn) - Date.parse(first))
      .toBe(14 * 86_400_000);
  });

  it('settles the previous calendar month, monthly', () => {
    const s = next('MONTHLY', 1, '2026-09-15')!;
    expect([s.payoutOn, s.from, s.to]).toEqual(['2026-10-01', '2026-09-01', '2026-09-30']);
  });

  it('never asks for a day of the month that some months do not have', () => {
    // The 31st would skip February entirely.
    expect(next('MONTHLY', 31, '2026-09-15')?.payoutOn).toBe('2026-09-28');
  });

  it('has no calendar for on-demand or threshold cycles', () => {
    expect(next('ON_DEMAND', null, '2026-09-03')).toBeNull();
    expect(next('THRESHOLD', null, '2026-09-03')).toBeNull();
    expect(lastDuePayout('ON_DEMAND', null, at('2026-09-03'))).toBeNull();
  });
});

describe('the payout that is already due', () => {
  it('is the one a run should be producing now', () => {
    // Thursday: the Monday just gone is the run that should exist.
    expect(lastDuePayout('WEEKLY', 1, at('2026-09-10'))?.payoutOn).toBe('2026-09-07');
  });

  it('is today when today is the payout day', () => {
    expect(lastDuePayout('WEEKLY', 1, at('2026-09-07'))?.payoutOn).toBe('2026-09-07');
  });

  it('covers the window that ends the day before it', () => {
    const s = lastDuePayout('WEEKLY', 1, at('2026-09-10'))!;
    expect([s.from, s.to]).toEqual(['2026-08-31', '2026-09-06']);
    // The UTC window is a half-open interval, so adjacent periods cannot both
    // claim the same parcel.
    expect(s.window.lt.getTime() - s.window.gte.getTime()).toBe(7 * 86_400_000);
  });
});

describe('what a seller is told', () => {
  it('names the day rather than the enum', () => {
    expect(describeCycle('WEEKLY', 1)).toBe('Every Monday');
    expect(describeCycle('WEEKLY', 5)).toBe('Every Friday');
    expect(describeCycle('BIWEEKLY', 3)).toBe('Every other Wednesday');
    expect(describeCycle('DAILY', null)).toBe('Every day');
  });

  it('gets the ordinal right for a monthly cycle', () => {
    expect(describeCycle('MONTHLY', 1)).toBe('On the 1st of each month');
    expect(describeCycle('MONTHLY', 2)).toBe('On the 2nd of each month');
    expect(describeCycle('MONTHLY', 3)).toBe('On the 3rd of each month');
    expect(describeCycle('MONTHLY', 15)).toBe('On the 15th of each month');
  });
});
