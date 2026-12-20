import { describe, expect, it } from 'vitest';
import {
  add, allocate, clamp, format, fromDecimalString, fromJSON, max, money,
  multiply, percentOf, subtract, sum, toDecimalString, toJSON, zero,
} from './index.js';
import { divideRound } from './rounding.js';

describe('construction', () => {
  it('rejects a non-integer minor amount with an actionable message', () => {
    expect(() => money(475.5, 'LKR')).toThrow(/fromDecimalString/);
  });

  it('rejects an unknown currency rather than assuming two decimals', () => {
    expect(() => money(100n, 'XYZ')).toThrow(/Unknown currency/);
  });

  it('normalises currency case', () => {
    expect(money(100n, 'lkr').currency).toBe('LKR');
  });
});

describe('decimal parsing', () => {
  it('parses the worked example from the blueprint', () => {
    expect(fromDecimalString('475.00', 'LKR').minor).toBe(47_500n);
  });

  it('parses a COD amount with grouping separators', () => {
    expect(fromDecimalString('12,475.00', 'LKR').minor).toBe(1_247_500n);
  });

  it('parses negatives for adjustments', () => {
    expect(fromDecimalString('-120.50', 'LKR').minor).toBe(-12_050n);
  });

  it('refuses to silently truncate excess precision', () => {
    expect(() => fromDecimalString('475.005', 'LKR')).toThrow(/supports 2/);
  });

  it('handles zero-decimal currencies', () => {
    expect(fromDecimalString('1500', 'JPY').minor).toBe(1500n);
    expect(() => fromDecimalString('1500.5', 'JPY')).toThrow();
  });

  it('round-trips through the decimal string form', () => {
    const m = fromDecimalString('12475.00', 'LKR');
    expect(toDecimalString(m)).toBe('12475.00');
  });
});

describe('formatting', () => {
  it('groups thousands for display', () => {
    expect(format(fromDecimalString('12475.00', 'LKR'), 'Rs.')).toBe('Rs. 12,475.00');
  });

  it('keeps the sign outside the symbol', () => {
    expect(format(fromDecimalString('-350.00', 'LKR'), 'Rs.')).toBe('-Rs. 350.00');
  });

  it('falls back to the currency code when no symbol is given', () => {
    expect(format(fromDecimalString('9.90', 'USD'))).toBe('USD 9.90');
  });
});

describe('arithmetic', () => {
  it('refuses to add across currencies', () => {
    expect(() => add(money(100n, 'LKR'), money(100n, 'USD'))).toThrow(/Currency mismatch/);
  });

  it('composes the blueprint customer charge exactly', () => {
    const courierCost = fromDecimalString('350.00', 'LKR');
    const platformMargin = fromDecimalString('75.00', 'LKR');
    const sellerMargin = fromDecimalString('50.00', 'LKR');
    const total = sum([courierCost, platformMargin, sellerMargin], 'LKR');
    expect(toDecimalString(total)).toBe('475.00');
  });

  it('multiplies whole weight units', () => {
    const perUnit = fromDecimalString('50.00', 'LKR');
    expect(toDecimalString(multiply(perUnit, 3))).toBe('150.00');
  });

  it('rejects fractional multipliers', () => {
    expect(() => multiply(money(100n, 'LKR'), 1.5)).toThrow(/whole units/);
  });

  it('subtracts into a negative balance for carry-forward', () => {
    const net = subtract(fromDecimalString('100.00', 'LKR'), fromDecimalString('250.00', 'LKR'));
    expect(toDecimalString(net)).toBe('-150.00');
  });
});

describe('percentages in basis points', () => {
  it('computes a 20% platform margin', () => {
    const cost = fromDecimalString('350.00', 'LKR');
    expect(toDecimalString(percentOf(cost, 2000))).toBe('70.00');
  });

  it('computes a 1.5% COD fee on a large COD amount', () => {
    const cod = fromDecimalString('12475.00', 'LKR');
    expect(toDecimalString(percentOf(cod, 150))).toBe('187.13');
  });

  it('rounds half up by default', () => {
    // 333.33 * 1.5% = 4.99995 -> 5.00
    expect(toDecimalString(percentOf(fromDecimalString('333.33', 'LKR'), 150))).toBe('5.00');
  });

  it('supports bankers rounding where a contract requires it', () => {
    expect(divideRound(5n, 2n, 'BANKERS')).toBe(2n);
    expect(divideRound(7n, 2n, 'BANKERS')).toBe(4n);
    expect(divideRound(5n, 2n, 'HALF_UP')).toBe(3n);
  });

  it('rounds negative amounts symmetrically', () => {
    expect(divideRound(-5n, 2n, 'HALF_UP')).toBe(-3n);
  });

  it('rejects non-integer basis points', () => {
    expect(() => percentOf(money(100n, 'LKR'), 1.5)).toThrow(/basis points/);
  });
});

describe('clamping — the margin floor and cap rules', () => {
  const cost = fromDecimalString('350.00', 'LKR');

  it('applies a HYBRID margin as max(flat, percent)', () => {
    const flat = fromDecimalString('75.00', 'LKR');
    const percent = percentOf(cost, 2000); // 70.00
    expect(toDecimalString(max(flat, percent))).toBe('75.00');
  });

  it('caps a seller margin at the plan ceiling', () => {
    const requested = fromDecimalString('500.00', 'LKR');
    const cap = fromDecimalString('150.00', 'LKR');
    expect(toDecimalString(clamp(requested, null, cap))).toBe('150.00');
  });

  it('raises a fee to its configured floor', () => {
    const computed = fromDecimalString('12.00', 'LKR');
    const floor = fromDecimalString('50.00', 'LKR');
    expect(toDecimalString(clamp(computed, floor, null))).toBe('50.00');
  });
});

describe('allocate — settlement splitting', () => {
  it('distributes remainder cents so the parts sum to the original', () => {
    const shares = allocate(fromDecimalString('100.00', 'LKR'), 3);
    expect(shares.map(toDecimalString)).toEqual(['33.34', '33.33', '33.33']);
    expect(toDecimalString(sum(shares, 'LKR'))).toBe('100.00');
  });

  it('never loses a cent across many splits', () => {
    for (let parts = 1; parts <= 17; parts += 1) {
      const original = fromDecimalString('9999.99', 'LKR');
      const shares = allocate(original, parts);
      expect(sum(shares, 'LKR').minor).toBe(original.minor);
    }
  });

  it('handles negative amounts', () => {
    const shares = allocate(fromDecimalString('-100.00', 'LKR'), 3);
    expect(toDecimalString(sum(shares, 'LKR'))).toBe('-100.00');
  });
});

describe('transport encoding', () => {
  it('serialises as an integer string, never a float', () => {
    expect(toJSON(fromDecimalString('12475.00', 'LKR'))).toEqual({
      amount_minor: '1247500',
      currency: 'LKR',
    });
  });

  it('round-trips a value larger than Number.MAX_SAFE_INTEGER', () => {
    const huge = money(90_071_992_547_409_931n, 'LKR');
    expect(fromJSON(toJSON(huge)).minor).toBe(huge.minor);
  });

  it('starts from zero for an empty ledger account', () => {
    expect(toDecimalString(zero('LKR'))).toBe('0.00');
  });
});
