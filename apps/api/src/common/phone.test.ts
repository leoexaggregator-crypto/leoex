import { describe, expect, it } from 'vitest';
import { canonicalPhone, isSriLankanMobile, phoneVariants } from './phone.js';

describe('canonicalPhone', () => {
  it('folds every shape people type into 0XXXXXXXXX', () => {
    for (const input of ['0771234567', '+94 77 123 4567', '94771234567', '771234567', '0094771234567', '077-123-4567']) {
      expect(canonicalPhone(input)).toBe('0771234567');
    }
  });
  it('rejects things that are not a Sri Lankan number', () => {
    expect(canonicalPhone('')).toBeNull();
    expect(canonicalPhone('12345')).toBeNull();
    expect(canonicalPhone('+447700900123')).toBeNull();
  });
  it('knows a mobile from a landline', () => {
    expect(isSriLankanMobile('0771234567')).toBe(true);
    expect(isSriLankanMobile('0112345678')).toBe(false);
  });
});

describe('phoneVariants', () => {
  it('covers the shapes sellers have stored recipients in', () => {
    const v = phoneVariants('+94771234567');
    expect(v).toEqual(expect.arrayContaining(['0771234567', '771234567', '94771234567', '+94771234567']));
  });
  it('still returns the raw input when it is not normalisable', () => {
    expect(phoneVariants('abc')).toEqual(['abc']);
  });
});

describe('the country code typed in front of the leading zero', () => {
  // Rows in this shape exist in production: someone entered +94 0766060771.
  it('normalises 94 + 0XXXXXXXXX to the canonical local form', () => {
    expect(canonicalPhone('940766060771')).toBe('0766060771');
    expect(canonicalPhone('+94 076 606 0771')).toBe('0766060771');
  });

  it('offers it as a stored shape to match against', () => {
    const variants = phoneVariants('0766060771');
    expect(variants).toContain('940766060771');
    expect(variants).toContain('+940766060771');
    expect(variants).toContain('94766060771');
    expect(variants).toContain('0766060771');
  });

  it('still refuses a length that is not a Sri Lankan number at all', () => {
    expect(canonicalPhone('9407660607712')).toBeNull();
    expect(canonicalPhone('12345')).toBeNull();
  });
});
