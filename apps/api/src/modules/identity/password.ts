import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer, salt: string | Buffer, keylen: number, options: object,
) => Promise<Buffer>;

/**
 * Password hashing behind a versioned, self-describing format.
 *
 * The stored string carries its own algorithm and parameters, so the cost can
 * be raised later and old hashes still verify — and `needsRehash` tells the
 * login path when to transparently upgrade one. Without that, raising the cost
 * factor means either locking everyone out or never raising it.
 *
 * scrypt is used here because it is built into Node with no native build step.
 * Argon2id is the preferred choice in production; swapping it in means adding
 * one branch to `verifyPassword` and changing `ALGORITHM` — existing hashes
 * keep working because the format names its own algorithm.
 */
const ALGORITHM = 'scrypt';
const PARAMS = { N: 2 ** 15, r: 8, p: 1, keylen: 64 } as const;

/**
 * Node's default scrypt `maxmem` is 32 MiB, and N=2^15 with r=8 needs
 * 128 * N * r = exactly 32 MiB plus overhead — so the default rejects these
 * parameters outright. Passing maxmem explicitly is required, not optional:
 * without it every hash and every verification throws.
 */
const MAXMEM = 128 * PARAMS.N * PARAMS.r * 2;
const SALT_BYTES = 16;

export interface PasswordPolicy {
  readonly minLength: number;
  readonly requireMixedCase: boolean;
  readonly requireDigit: boolean;
  readonly requireSymbol: boolean;
  readonly blockCommon: boolean;
}

export const DEFAULT_POLICY: PasswordPolicy = {
  minLength: 10,
  requireMixedCase: false,
  requireDigit: false,
  requireSymbol: false,
  blockCommon: true,
};

/**
 * Customers sign up on a phone with one thumb to see where a parcel is; the
 * account protects little beyond that, so a shorter password is accepted.
 */
export const CUSTOMER_POLICY: PasswordPolicy = { ...DEFAULT_POLICY, minLength: 6 };

/**
 * Passwords seen constantly in credential-stuffing lists. In production this is
 * a breach-corpus lookup; the shape of the check is the same.
 */
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwertyuiop', 'admin123', 'letmein123', 'welcome123', 'abc12345', 'iloveyou',
  'sunshine1', 'princess1', 'football1', 'srilanka123', 'colombo123',
]);

export interface PolicyResult {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Checks a password against the policy.
 *
 * Length is weighted far above composition rules deliberately: mandatory
 * symbol-and-digit rules push people toward `Password1!` and add little real
 * entropy, while length adds a lot.
 */
export function checkPolicy(password: string, policy: PasswordPolicy = DEFAULT_POLICY): PolicyResult {
  const problems: string[] = [];
  if (password.length < policy.minLength) {
    problems.push(`Use at least ${policy.minLength} characters`);
  }
  if (policy.requireMixedCase && !(/[a-z]/.test(password) && /[A-Z]/.test(password))) {
    problems.push('Use both uppercase and lowercase letters');
  }
  if (policy.requireDigit && !/\d/.test(password)) {
    problems.push('Include at least one number');
  }
  if (policy.requireSymbol && !/[^\w\s]/.test(password)) {
    problems.push('Include at least one symbol');
  }
  if (policy.blockCommon && COMMON_PASSWORDS.has(password.toLowerCase())) {
    problems.push('This password appears in known breach lists — choose another');
  }
  return { ok: problems.length === 0, problems };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(password.normalize('NFKC'), salt, PARAMS.keylen, { ...PARAMS, maxmem: MAXMEM });
  return [
    ALGORITHM,
    `N=${PARAMS.N},r=${PARAMS.r},p=${PARAMS.p}`,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4) return false;

  const [algorithm, paramString, saltB64, hashB64] = parts as [string, string, string, string];
  if (algorithm !== ALGORITHM) return false;

  const params = Object.fromEntries(
    paramString.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k, Number(v)];
    }),
  ) as { N?: number; r?: number; p?: number };
  if (!params.N || !params.r || !params.p) return false;

  let expected: Buffer;
  let derived: Buffer;
  try {
    expected = Buffer.from(hashB64, 'base64');
    derived = await scrypt(
      password.normalize('NFKC'),
      Buffer.from(saltB64, 'base64'),
      expected.length,
      { N: params.N, r: params.r, p: params.p, maxmem: 128 * params.N * params.r * 2 },
    );
  } catch {
    return false;
  }

  // Constant-time: a length-dependent early return would leak hash length.
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/** True when the stored hash uses weaker parameters than we now require. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 4) return true;
  const [algorithm, paramString] = parts as [string, string];
  if (algorithm !== ALGORITHM) return true;
  const params = Object.fromEntries(
    paramString.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k, Number(v)];
    }),
  ) as { N?: number; r?: number; p?: number };
  return (params.N ?? 0) < PARAMS.N || (params.r ?? 0) < PARAMS.r || (params.p ?? 0) < PARAMS.p;
}

// ─── OTP ───────────────────────────────────────────────────────────────────

export interface OtpState {
  readonly codeHash: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
}

export type OtpVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'EXPIRED' | 'CONSUMED' | 'LOCKED' | 'MISMATCH'; readonly message: string };

/** Cryptographically random numeric OTP. `Math.random` is not acceptable here. */
export function generateOtp(digits = 6): string {
  const max = 10 ** digits;
  // Rejection sampling keeps the distribution uniform; modulo alone would bias
  // the low codes, which is exactly what a guessing attack exploits.
  const limit = Math.floor(0xffffffff / max) * max;
  let value: number;
  do {
    value = randomBytes(4).readUInt32BE(0);
  } while (value >= limit);
  return String(value % max).padStart(digits, '0');
}

export function hashOtp(code: string, pepper: string): string {
  return createHmac('sha256', pepper).update(code).digest('hex');
}

/**
 * Verifies an OTP against its stored state.
 *
 * Order matters: expiry and lockout are checked before the code comparison, so
 * a locked account gives nothing away about whether a guess was right.
 */
export function verifyOtp(state: OtpState, submitted: string, pepper: string, now: Date): OtpVerdict {
  if (state.consumedAt) {
    return { ok: false, reason: 'CONSUMED', message: 'This code has already been used' };
  }
  if (state.expiresAt <= now) {
    return { ok: false, reason: 'EXPIRED', message: 'This code has expired — request a new one' };
  }
  if (state.attempts >= state.maxAttempts) {
    return { ok: false, reason: 'LOCKED', message: 'Too many attempts — request a new code' };
  }

  const submittedHash = Buffer.from(hashOtp(submitted, pepper), 'hex');
  const storedHash = Buffer.from(state.codeHash, 'hex');
  if (submittedHash.length !== storedHash.length || !timingSafeEqual(submittedHash, storedHash)) {
    return { ok: false, reason: 'MISMATCH', message: 'That code is not correct' };
  }
  return { ok: true };
}
