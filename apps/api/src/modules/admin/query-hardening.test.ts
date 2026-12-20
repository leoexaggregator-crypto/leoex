import { describe, expect, it } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AdminListQuery } from '../../common/pagination.js';
import { searchTerm } from '../../common/validators.js';

/**
 * These endpoints were typed `PageQuery & { status?: string }`. TypeScript
 * erases an intersection to `Object`, which Nest's ValidationPipe skips — so
 * every guard on them was inert. The class below is what restores them; if
 * anyone reverts to an intersection type, these tests still pass but the
 * pipe stops running, so the searchTerm tests are the real backstop.
 */
describe('AdminListQuery validation', () => {
  const check = async (raw: Record<string, unknown>) =>
    validate(plainToInstance(AdminListQuery, raw, { enableImplicitConversion: false }), {
      whitelist: true, forbidNonWhitelisted: true,
    });

  it('caps per_page so one request cannot pull a whole table', async () => {
    expect(await check({ per_page: 99999 })).not.toHaveLength(0);
    expect(await check({ per_page: 200 })).toHaveLength(0);
  });

  it('caps the search term length', async () => {
    expect(await check({ q: 'x'.repeat(121) })).not.toHaveLength(0);
  });

  it('rejects a repeated query param arriving as an array', async () => {
    expect(await check({ status: ['a', 'b'] })).not.toHaveLength(0);
  });

  it('rejects an unknown filter rather than ignoring it', async () => {
    expect(await check({ nope: 'x' })).not.toHaveLength(0);
  });

  it('rejects an object where a string filter is expected', async () => {
    expect(await check({ seller_id: { not: null } })).not.toHaveLength(0);
  });
});

describe('searchTerm strips LIKE wildcards', () => {
  it('neutralises a bare % that would match every row', () => {
    expect(searchTerm('%')).toBeUndefined();
    expect(searchTerm('%%%')).toBeUndefined();
  });

  it('neutralises wildcards embedded in a real term', () => {
    expect(searchTerm('a%b_c')).toBe('a b c');
  });

  it('caps length even when the pipe did not', () => {
    expect(searchTerm('x'.repeat(500))!.length).toBe(80);
    expect(searchTerm('x'.repeat(500), 60)!.length).toBe(60);
  });

  it('keeps an ordinary search working', () => {
    expect(searchTerm('  Ceylon Threads  ')).toBe('Ceylon Threads');
  });
});
