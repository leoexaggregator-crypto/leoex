import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY, checkPolicy, generateOtp, hashOtp, hashPassword,
  needsRehash, verifyOtp, verifyPassword, type OtpState,
} from './password.js';

const NOW = new Date('2026-08-27T10:00:00Z');
const PEPPER = 'otp-pepper-secret';

describe('password hashing', () => {
  it('verifies a correct password', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse batteri', stored)).toBe(false);
  });

  it('produces a different hash each time — the salt is doing its job', async () => {
    const a = await hashPassword('same password');
    const b = await hashPassword('same password');
    expect(a).not.toBe(b);
    expect(await verifyPassword('same password', a)).toBe(true);
    expect(await verifyPassword('same password', b)).toBe(true);
  });

  it('stores its own algorithm and parameters so the cost can be raised later', async () => {
    const stored = await hashPassword('x'.repeat(12));
    expect(stored.startsWith('scrypt$N=')).toBe(true);
    expect(stored.split('$')).toHaveLength(4);
  });

  it('flags a hash created with weaker parameters for transparent upgrade', async () => {
    const current = await hashPassword('x'.repeat(12));
    expect(needsRehash(current)).toBe(false);
    expect(needsRehash('scrypt$N=1024,r=8,p=1$c2FsdA==$aGFzaA==')).toBe(true);
    expect(needsRehash('bcrypt$rounds=12$salt$hash')).toBe(true);
  });

  it('rejects a malformed stored hash rather than throwing', async () => {
    for (const bad of ['', 'garbage', 'scrypt$bad', 'scrypt$N=x,r=y,p=z$a$b']) {
      expect(await verifyPassword('anything', bad), bad).toBe(false);
    }
  });

  it('normalises unicode so the same typed password verifies across devices', async () => {
    // Composed vs decomposed é — different bytes, same password to the user.
    const stored = await hashPassword('cafépassword');
    expect(await verifyPassword('cafépassword', stored)).toBe(true);
  });
});

describe('password policy', () => {
  it('weights length above composition rules', () => {
    expect(checkPolicy('short').ok).toBe(false);
    expect(checkPolicy('a-perfectly-long-passphrase').ok).toBe(true);
  });

  it('blocks passwords from known breach lists', () => {
    const result = checkPolicy('password123');
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toMatch(/breach lists/);
  });

  it('is case-insensitive about breached passwords', () => {
    expect(checkPolicy('PassWord123').ok).toBe(false);
  });

  it('applies composition rules only when configured', () => {
    const strict = { ...DEFAULT_POLICY, requireDigit: true, requireSymbol: true, requireMixedCase: true };
    expect(checkPolicy('alllowercase', strict).problems).toHaveLength(3);
    expect(checkPolicy('HasDigit1!', strict).ok).toBe(true);
  });

  it('returns actionable problems, not a bare boolean', () => {
    expect(checkPolicy('abc').problems[0]).toMatch(/at least 10 characters/);
  });
});

describe('OTP generation', () => {
  it('produces the requested number of digits', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(generateOtp(6)).toMatch(/^\d{6}$/);
    }
  });

  it('preserves leading zeros', () => {
    const codes = Array.from({ length: 3000 }, () => generateOtp(4));
    expect(codes.every((c) => c.length === 4)).toBe(true);
    expect(codes.some((c) => c.startsWith('0'))).toBe(true);
  });

  it('is not obviously biased across the range', () => {
    // Rejection sampling should keep the leading digit roughly uniform; modulo
    // alone would over-represent the low digits, which is what a guessing
    // attack exploits.
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 5000; i += 1) buckets[Number(generateOtp(6)[0])] += 1;
    for (const count of buckets) {
      expect(count).toBeGreaterThan(300);
      expect(count).toBeLessThan(700);
    }
  });

  it('does not repeat trivially', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateOtp(6)));
    expect(codes.size).toBeGreaterThan(190);
  });
});

describe('OTP verification', () => {
  const code = '482913';
  const state = (o: Partial<OtpState> = {}): OtpState => ({
    codeHash: hashOtp(code, PEPPER),
    attempts: 0,
    maxAttempts: 5,
    expiresAt: new Date(NOW.getTime() + 300_000),
    consumedAt: null,
    ...o,
  });

  it('accepts the correct code', () => {
    expect(verifyOtp(state(), code, PEPPER, NOW).ok).toBe(true);
  });

  it('rejects a wrong code', () => {
    const result = verifyOtp(state(), '000000', PEPPER, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('MISMATCH');
  });

  it('rejects an expired code', () => {
    const result = verifyOtp(state(), code, PEPPER, new Date(NOW.getTime() + 400_000));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('EXPIRED');
  });

  it('rejects a code that was already used', () => {
    const result = verifyOtp(state({ consumedAt: NOW }), code, PEPPER, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('CONSUMED');
  });

  it('locks out after the attempt limit — even for the right code', () => {
    // Checking lockout before the code comparison means a locked account gives
    // nothing away about whether a guess was correct.
    const result = verifyOtp(state({ attempts: 5 }), code, PEPPER, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('LOCKED');
  });

  it('checks expiry before lockout, so a stale locked code reads as expired', () => {
    const result = verifyOtp(
      state({ attempts: 5 }), code, PEPPER, new Date(NOW.getTime() + 400_000),
    );
    if (!result.ok) expect(result.reason).toBe('EXPIRED');
  });

  it('stores only a hash — the plaintext code never sits in the database', () => {
    expect(state().codeHash).not.toContain(code);
    expect(state().codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('peppers the hash so a database leak alone does not yield codes', () => {
    expect(hashOtp(code, PEPPER)).not.toBe(hashOtp(code, 'different-pepper'));
    expect(verifyOtp(state(), code, 'different-pepper', NOW).ok).toBe(false);
  });
});
