import { describe, expect, it } from 'vitest';
import { daysBetween, priorDays } from './PeriodPicker';

describe('report period maths', () => {
  it('counts both ends', () => {
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(30);
    expect(daysBetween('2026-11-25', '2026-11-25')).toBe(1);
  });
  it('gives the same number of days just before', () => {
    expect(priorDays('2026-11-01', '2026-11-30')).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(priorDays('2026-12-01', '2026-12-01')).toEqual({ from: '2026-11-30', to: '2026-11-30' });
  });
});
