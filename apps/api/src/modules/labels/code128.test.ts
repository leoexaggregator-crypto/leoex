import { describe, expect, it } from 'vitest';
import { CODE_B, CODE_C, START_B, START_C, decode, encode, encodeCompact } from './code128.js';

describe('Code 128 with digit runs packed into code set C', () => {
  it('reads back every carrier number shape exactly', () => {
    for (const value of ['LK-DM-DEX-031849621', 'DRZ-B-DM-00026213', 'L-GAM-D1-3', 'LEO-2026-000043', '12345678', '1234567', '99', 'A99B', 'X9999999Y']) {
      expect(decode(encodeCompact(value).modules)).toBe(value);
    }
  });

  it('is shorter than plain set B on a number that ends in digits', () => {
    expect(encodeCompact('LK-DM-DEX-031849621').totalModules).toBe(211);
    expect(encode('LK-DM-DEX-031849621').totalModules).toBe(244);
    expect(encodeCompact('DRZ-B-DM-00026213').totalModules).toBe(189);
  });

  it('spends an odd leading digit in B so the rest pairs up', () => {
    const { symbols } = encodeCompact('LK-DM-DEX-031849621');
    expect(symbols[0]).toBe(START_B);
    const switchAt = symbols.indexOf(CODE_C);
    // "0" in B, then 31 84 96 21.
    expect(symbols.slice(switchAt - 1, switchAt + 5)).toEqual([16, CODE_C, 31, 84, 96, 21]);
  });

  it('starts in C on a leading run and comes back to B for text', () => {
    const { symbols } = encodeCompact('123456AB');
    expect(symbols[0]).toBe(START_C);
    expect(symbols).toContain(CODE_B);
  });

  it('reads the digits "99" inside set C as data, not a switch', () => {
    expect(decode(encodeCompact('LEO-99999999').modules)).toBe('LEO-99999999');
  });

  it('leaves short digit runs in B, where C would cost more than it saves', () => {
    expect(encodeCompact('L-GAM-D1-3').symbols).not.toContain(CODE_C);
  });
});
