import { describe, expect, it } from 'vitest';
import { applyDays, colomboToday, daysFileName, describeDays, presetDays } from './ExportRange';

describe('export day presets', () => {
  const today = '2026-11-25';
  it('builds each range in Colombo days, both ends inclusive', () => {
    expect(presetDays('today', today)).toEqual({ from: today, to: today });
    expect(presetDays('yesterday', today)).toEqual({ from: '2026-11-24', to: '2026-11-24' });
    expect(presetDays('7d', today)).toEqual({ from: '2026-11-19', to: today });
    expect(presetDays('30d', today)).toEqual({ from: '2026-10-27', to: today });
    expect(presetDays('month', today)).toEqual({ from: '2026-11-01', to: today });
    expect(presetDays('lastMonth', today)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(presetDays('all', today)).toEqual({});
  });

  it('gets last month right across a year end', () => {
    expect(presetDays('lastMonth', '2027-01-10')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('uses the Colombo date, not UTC, late in the evening UTC', () => {
    // 20:00 UTC on the 25th is 01:30 on the 26th in Colombo.
    expect(colomboToday(Date.parse('2026-11-25T20:00:00Z'))).toBe('2026-11-26');
  });

  it('names and describes the file by its days', () => {
    expect(daysFileName('cod', { from: '2026-11-01', to: '2026-11-25' })).toBe('cod_2026-11-01_to_2026-11-25');
    expect(daysFileName('cod', { from: today, to: today })).toBe('cod_2026-11-25');
    expect(daysFileName('cod', {})).toBe('cod_all-dates');
    expect(describeDays({ from: '2026-11-01', to: '2026-11-25' })).toBe('1 Nov 2026 – 25 Nov 2026');
    expect(describeDays({})).toBe('All dates');
  });

  it('sets and clears from/to on the query', () => {
    const q = new URLSearchParams('status=X&from=2020-01-01');
    applyDays(q, { from: '2026-11-01', to: '2026-11-25' });
    expect(q.toString()).toBe('status=X&from=2026-11-01&to=2026-11-25');
    applyDays(q, {});
    expect(q.toString()).toBe('status=X');
  });
});
