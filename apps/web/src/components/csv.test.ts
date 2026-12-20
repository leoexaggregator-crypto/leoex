import { describe, expect, it } from 'vitest';
import { minorToDecimal, moneyColumns } from './csv';

describe('CSV money: cents → rupees', () => {
  it('turns minor units into rupees with exactly two decimals', () => {
    expect(minorToDecimal('125000')).toBe('1250.00');
    expect(minorToDecimal('125050')).toBe('1250.50');
    expect(minorToDecimal('5')).toBe('0.05');
    expect(minorToDecimal('0')).toBe('0.00');
    expect(minorToDecimal('-250')).toBe('-2.50');
    expect(minorToDecimal('-0')).toBe('0.00');
    expect(minorToDecimal(199)).toBe('1.99');
    expect(minorToDecimal(123456789012345678901n)).toBe('1234567890123456789.01');
  });

  it('never goes through floating point', () => {
    // 0.1 + 0.2 territory: 1015 / 100 in floats is fine, but 1.005-style
    // amounts are where toFixed rounds the wrong way.
    expect(minorToDecimal('100500')).toBe('1005.00');
    expect(minorToDecimal('1005')).toBe('10.05');
  });

  it('leaves non-amounts alone', () => {
    expect(minorToDecimal(null)).toBeNull();
    expect(minorToDecimal('')).toBe('');
    expect(minorToDecimal('12.50')).toBe('12.50');
    expect(minorToDecimal(1.5)).toBe(1.5);
  });

  it('follows the row currency', () => {
    expect(minorToDecimal('1500', 'JPY')).toBe('1500');
    expect(minorToDecimal('1500', 'KWD')).toBe('1.500');
  });

  it('renames *_minor columns and converts them', () => {
    expect(moneyColumns({ tracking_number: 'LX1', cod_minor: '125000', weight_grams: 500 }))
      .toEqual({ tracking_number: 'LX1', cod_rs: '1250.00', weight_grams: 500 });
    expect(moneyColumns({ amount_minor: '2500', currency: 'USD' }))
      .toEqual({ amount_usd: '25.00', currency: 'USD' });
    expect(moneyColumns({ approved_minor: null })).toEqual({ approved_rs: null });
  });
});
