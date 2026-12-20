import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, newTotpSecret, totpAt, verifyTotp, stepAt } from './totp.js';

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('totp', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    expect(totpAt(RFC_SECRET, stepAt(59_000))).toBe('287082');
    expect(totpAt(RFC_SECRET, stepAt(1111111109_000))).toBe('081804');
    expect(totpAt(RFC_SECRET, stepAt(1234567890_000))).toBe('005924');
    expect(totpAt(RFC_SECRET, stepAt(2000000000_000))).toBe('279037');
  });
  it('round-trips base32', () => {
    const b = Buffer.from([0, 1, 2, 250, 255, 7, 9]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
    expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });
  it('accepts one step of drift and refuses replays', () => {
    const now = 1_790_000_000_000;
    const step = stepAt(now);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), { now })).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 2), { now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), { now, lastStep: step })).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', { now })).toBeNull();
  });
});
