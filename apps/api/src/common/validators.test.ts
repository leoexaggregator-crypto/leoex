import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { IsOptional, validate } from 'class-validator';
import { BadRequestException } from '@nestjs/common';
import { IsMinorAmount, bigIntId, intId, isMinorAmount, minor, minorOr, searchTerm } from './validators.js';

class AmountDto {
  @IsMinorAmount() amountMinor!: string;
  @IsOptional() @IsMinorAmount({ max: 1_000_000n }) feeMinor?: string;
}

async function errorsFor(input: Record<string, unknown>): Promise<string[]> {
  const dto = Object.assign(new AmountDto(), input);
  return (await validate(dto)).map((e) => e.property);
}

describe('isMinorAmount', () => {
  it('accepts digit-only strings up to twelve digits', () => {
    for (const ok of ['0', '1', '47500', '999999999999']) expect(isMinorAmount(ok)).toBe(true);
  });
  it('rejects everything BigInt() would have silently accepted', () => {
    for (const bad of ['-1', '+1', '0x10', '1e3', '1_000', '1.5', ' 1', '1 ', '', '1234567890123', 'abc']) {
      expect(isMinorAmount(bad)).toBe(false);
    }
  });
  it('rejects non-strings — a JSON number would bypass the regex otherwise', () => {
    expect(isMinorAmount(100)).toBe(false);
    expect(isMinorAmount(100n)).toBe(false);
    expect(isMinorAmount(null)).toBe(false);
    expect(isMinorAmount(undefined)).toBe(false);
  });
  it('applies an optional cap', () => {
    expect(isMinorAmount('1000000', 1_000_000n)).toBe(true);
    expect(isMinorAmount('1000001', 1_000_000n)).toBe(false);
  });
});

describe('@IsMinorAmount', () => {
  it('passes a valid DTO', async () => {
    expect(await errorsFor({ amountMinor: '47500', feeMinor: '120' })).toEqual([]);
  });
  it('fails a negative amount', async () => {
    expect(await errorsFor({ amountMinor: '-47500' })).toEqual(['amountMinor']);
  });
  it('fails a number sent as a JSON number', async () => {
    expect(await errorsFor({ amountMinor: 47500 })).toEqual(['amountMinor']);
  });
  it('lets an optional field be omitted but not malformed', async () => {
    expect(await errorsFor({ amountMinor: '1' })).toEqual([]);
    expect(await errorsFor({ amountMinor: '1', feeMinor: '' })).toEqual(['feeMinor']);
    expect(await errorsFor({ amountMinor: '1', feeMinor: '2000000' })).toEqual(['feeMinor']);
  });
  it('names the field in the message', async () => {
    const dto = Object.assign(new AmountDto(), { amountMinor: 'x' });
    const [err] = await validate(dto);
    expect(Object.values(err!.constraints ?? {})[0]).toMatch(/amountMinor must be a whole number of minor units/);
  });
});

describe('minor / minorOr', () => {
  it('parses a valid string to bigint', () => {
    expect(minor('47500')).toBe(47500n);
    expect(minorOr(undefined)).toBe(0n);
    expect(minorOr(null, 5n)).toBe(5n);
    expect(minorOr('12')).toBe(12n);
  });
  it('throws a 400 rather than a SyntaxError on bad input', () => {
    expect(() => minor('-1')).toThrow(BadRequestException);
    expect(() => minor('abc')).toThrow(BadRequestException);
    expect(() => minorOr('1e3')).toThrow(BadRequestException);
  });
});

describe('id parsing', () => {
  it('accepts plain integers', () => {
    expect(bigIntId('42')).toBe(42n);
    expect(intId('42')).toBe(42);
  });
  it('rejects anything else with a 400', () => {
    for (const bad of ['', 'abc', '-1', '1.5', '1e3', '0x1', ' 1']) {
      expect(() => bigIntId(bad)).toThrow(BadRequestException);
      expect(() => intId(bad)).toThrow(BadRequestException);
    }
    expect(() => intId('1234567890')).toThrow(BadRequestException);
  });
});

describe('searchTerm', () => {
  it('strips LIKE wildcards and caps the length', () => {
    expect(searchTerm('%abc_')).toBe('abc');
    expect(searchTerm('a'.repeat(200))).toHaveLength(80);
    expect(searchTerm('')).toBeUndefined();
    expect(searchTerm('%%')).toBeUndefined();
    expect(searchTerm('0771234567')).toBe('0771234567');
  });
});
