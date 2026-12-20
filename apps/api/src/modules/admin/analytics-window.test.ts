import { describe, expect, it } from 'vitest';
import { analyticsWindow, MAX_REPORT_DAYS } from './admin-analytics.controller.js';

describe('analytics report period', () => {
  const now = new Date('2026-12-08T10:00:00Z'); // 15:30 in Colombo

  it('keeps the rolling presets as before', () => {
    const w = analyticsWindow('7d', undefined, undefined, now);
    expect(w.custom).toBe(false);
    expect(w.days).toBe(7);
    expect(w.gte.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(w.lt).toBeUndefined();
    expect(w.lastDay).toBe('2026-12-08');
    expect(analyticsWindow(undefined, undefined, undefined, now).days).toBe(30);
  });

  it('turns picked days into Colombo midnights, both ends included', () => {
    const w = analyticsWindow('30d', '2026-11-01', '2026-11-30', now);
    expect(w.custom).toBe(true);
    expect(w.days).toBe(30);
    expect(w.gte.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(w.lt!.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect([w.firstDay, w.lastDay]).toEqual(['2026-11-01', '2026-11-30']);
  });

  it('allows a single day', () => {
    const w = analyticsWindow(undefined, '2026-11-25', '2026-11-25', now);
    expect(w.days).toBe(1);
    expect(w.lt!.getTime() - w.gte.getTime()).toBe(86_400_000);
  });

  it('refuses half a period, unreal dates, backwards and too-long periods', () => {
    expect(() => analyticsWindow(undefined, '2026-11-01', undefined, now)).toThrow();
    expect(() => analyticsWindow(undefined, undefined, '2026-11-01', now)).toThrow();
    expect(() => analyticsWindow(undefined, '2026-02-30', '2026-03-01', now)).toThrow();
    expect(() => analyticsWindow(undefined, '2026-11-30', '2026-11-01', now)).toThrow();
    expect(() => analyticsWindow(undefined, 'x', '2026-11-01', now)).toThrow();
    expect(() => analyticsWindow(undefined, '2024-01-01', '2026-11-30', now)).toThrow();
    expect(analyticsWindow(undefined, '2024-12-08', '2026-12-08', now).days).toBe(MAX_REPORT_DAYS);
  });
});

describe('parcels month by month', async () => {
  const { monthlyOutcomes } = await import('./admin-analytics.controller.js');
  it('buckets on the Colombo month, splits outcomes and fills empty months', () => {
    const months = monthlyOutcomes([
      { at: new Date('2026-09-30T19:00:00Z'), status: 'DELIVERED' },  // 1 Oct 00:30 in Colombo
      { at: new Date('2026-10-15T05:00:00Z'), status: 'RETURNED' },
      { at: new Date('2026-12-02T05:00:00Z'), status: 'IN_TRANSIT' },
      { at: new Date('2026-12-03T05:00:00Z'), status: 'DELIVERED' },
    ], '2027-01');
    expect(months).toEqual([
      { month: '2026-10', total: 2, delivered: 1, returned: 1, moving: 0 },
      { month: '2026-11', total: 0, delivered: 0, returned: 0, moving: 0 },
      { month: '2026-12', total: 2, delivered: 1, returned: 0, moving: 1 },
      { month: '2027-01', total: 0, delivered: 0, returned: 0, moving: 0 },
    ]);
    expect(monthlyOutcomes([], '2026-12')).toEqual([]);
  });
});
