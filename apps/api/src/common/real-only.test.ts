import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AdminListQuery, PageQuery, dayRange, realOnly } from './pagination.js';

/**
 * `real_only=1` is what keeps test shops out of every CSV export. The web
 * sends it on export only; if a list endpoint ever rejected it, the export
 * would fail outright (forbidNonWhitelisted), so both query classes must
 * accept it.
 */
describe('real_only list switch', () => {
  const check = async (cls: typeof PageQuery, raw: Record<string, unknown>) =>
    validate(plainToInstance(cls, raw, { enableImplicitConversion: false }), {
      whitelist: true, forbidNonWhitelisted: true,
    });

  it('is accepted by the plain and the admin list query', async () => {
    expect(await check(PageQuery, { real_only: '1' })).toHaveLength(0);
    expect(await check(AdminListQuery, { real_only: '1', per_page: 200 })).toHaveLength(0);
    expect(await check(AdminListQuery, { real_only: '0' })).toHaveLength(0);
  });

  it('rejects anything but 0 or 1', async () => {
    expect(await check(AdminListQuery, { real_only: 'yes' })).not.toHaveLength(0);
    expect(await check(AdminListQuery, { real_only: ['1', '1'] })).not.toHaveLength(0);
  });

  it('only "1" turns it on', () => {
    expect(realOnly({ real_only: '1' })).toBe(true);
    expect(realOnly({ real_only: '0' })).toBe(false);
    expect(realOnly({})).toBe(false);
  });
});

describe('from/to export days', () => {
  it('accepts a real range and turns it into Colombo day boundaries', () => {
    const r = dayRange({ from: '2026-11-01', to: '2026-11-25' })!;
    // Colombo midnight is 18:30 UTC the evening before.
    expect(r.gte!.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(r.lt!.toISOString()).toBe('2026-11-25T18:30:00.000Z');
  });

  it('allows one end only', () => {
    expect(dayRange({ from: '2026-11-25' })).toEqual({ gte: new Date('2026-11-24T18:30:00.000Z') });
    expect(dayRange({ to: '2026-11-25' })).toEqual({ lt: new Date('2026-11-25T18:30:00.000Z') });
    expect(dayRange({})).toBeNull();
  });

  it('refuses a backwards range or a day that does not exist', () => {
    expect(() => dayRange({ from: '2026-11-25', to: '2026-11-01' })).toThrow();
    expect(() => dayRange({ from: '2026-02-30' })).toThrow();
  });

  it('rejects a badly shaped date at validation', async () => {
    const errs = await validate(plainToInstance(AdminListQuery, { from: '25/11/2026' }), { whitelist: true, forbidNonWhitelisted: true });
    expect(errs).not.toHaveLength(0);
    const ok = await validate(plainToInstance(AdminListQuery, { from: '2026-11-01', to: '2026-11-25', real_only: '1' }), { whitelist: true, forbidNonWhitelisted: true });
    expect(ok).toHaveLength(0);
  });
});
