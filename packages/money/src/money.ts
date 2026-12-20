import { divideRound, type RoundingMode } from './rounding.js';

/**
 * A monetary amount held as an integer count of minor units (cents, satang,
 * paise) plus an ISO-4217 currency code.
 *
 * There is deliberately no API on this type that accepts or returns a
 * floating-point number for an amount. `toFloat()` does not exist. The only
 * float-adjacent entry point is `fromDecimalString`, which parses text and
 * throws rather than silently losing precision. This is the single most
 * important constraint in the platform: currency arithmetic that drifts by a
 * cent per shipment becomes an unreconcilable settlement within a month.
 */
export interface Money {
  readonly minor: bigint;
  readonly currency: string;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

/** Minor-unit exponent per currency. Extend as countries are enabled. */
const MINOR_UNITS: Readonly<Record<string, number>> = {
  LKR: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  INR: 2,
  AUD: 2,
  AED: 2,
  SGD: 2,
  JPY: 0,
  KWD: 3,
  BHD: 3,
};

export function minorUnitExponent(currency: string): number {
  const exp = MINOR_UNITS[normaliseCurrency(currency)];
  if (exp === undefined) {
    throw new RangeError(`Unknown currency "${currency}" — add it to MINOR_UNITS`);
  }
  return exp;
}

function normaliseCurrency(currency: string): string {
  const c = currency.toUpperCase();
  if (!CURRENCY_RE.test(c)) throw new RangeError(`Invalid currency code "${currency}"`);
  return c;
}

/** Builds a Money from an integer minor-unit amount. */
export function money(minor: bigint | number, currency: string): Money {
  const c = normaliseCurrency(currency);
  minorUnitExponent(c);
  if (typeof minor === 'number') {
    if (!Number.isInteger(minor)) {
      throw new RangeError(
        `money() received the non-integer ${minor}. Amounts are minor units; ` +
          `use fromDecimalString("${minor}", "${c}") if you have a decimal value.`,
      );
    }
    return { minor: BigInt(minor), currency: c };
  }
  return { minor, currency: c };
}

export function zero(currency: string): Money {
  return money(0n, currency);
}

/**
 * Parses a decimal string such as "475.00" into minor units.
 * Rejects anything with more decimal places than the currency supports, so a
 * bad import file fails loudly at the boundary instead of being truncated.
 */
export function fromDecimalString(value: string, currency: string): Money {
  const c = normaliseCurrency(currency);
  const exp = minorUnitExponent(c);
  const trimmed = value.trim().replace(/,/g, '');
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) throw new RangeError(`Cannot parse "${value}" as a ${c} amount`);

  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > exp) {
    throw new RangeError(
      `"${value}" has ${fraction.length} decimal places but ${c} supports ${exp}`,
    );
  }
  const padded = fraction.padEnd(exp, '0');
  const minor = BigInt(`${whole}${padded}`);
  return { minor: sign === '-' ? -minor : minor, currency: c };
}

/** Renders as a plain decimal string, e.g. "475.00". No grouping, no symbol. */
export function toDecimalString(m: Money): string {
  const exp = minorUnitExponent(m.currency);
  const negative = m.minor < 0n;
  const abs = (negative ? -m.minor : m.minor).toString().padStart(exp + 1, '0');
  const whole = abs.slice(0, abs.length - exp) || '0';
  const fraction = exp === 0 ? '' : `.${abs.slice(abs.length - exp)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** Human-facing format with thousands separators, e.g. "Rs. 12,475.00". */
export function format(m: Money, symbol?: string): string {
  const plain = toDecimalString(m);
  const negative = plain.startsWith('-');
  const body = negative ? plain.slice(1) : plain;
  const [whole = '0', fraction] = body.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const amount = fraction ? `${grouped}.${fraction}` : grouped;
  const prefix = symbol ? `${symbol} ` : `${m.currency} `;
  return `${negative ? '-' : ''}${prefix}${amount}`;
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new TypeError(
      `Currency mismatch: cannot combine ${a.currency} with ${b.currency}. ` +
        `Convert explicitly through the currency table first.`,
    );
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor + b.minor, currency: a.currency };
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor - b.minor, currency: a.currency };
}

export function sum(items: readonly Money[], currency: string): Money {
  const c = normaliseCurrency(currency);
  let total = 0n;
  for (const item of items) {
    assertSameCurrency({ minor: 0n, currency: c }, item);
    total += item.minor;
  }
  return { minor: total, currency: c };
}

export function negate(m: Money): Money {
  return { minor: -m.minor, currency: m.currency };
}

export function abs(m: Money): Money {
  return { minor: m.minor < 0n ? -m.minor : m.minor, currency: m.currency };
}

/** Multiplies by a whole number of units (e.g. 3 extra weight units). */
export function multiply(m: Money, factor: bigint | number): Money {
  const f = typeof factor === 'number' ? BigInt(Math.trunc(factor)) : factor;
  if (typeof factor === 'number' && !Number.isInteger(factor)) {
    throw new RangeError('multiply() takes whole units; use percentOf for fractions');
  }
  return { minor: m.minor * f, currency: m.currency };
}

/**
 * Applies a percentage expressed in basis points (1 bp = 0.01%).
 * Basis points keep percentages in the integer domain: 20% is 2000, not 0.2.
 */
export function percentOf(m: Money, basisPoints: bigint | number, mode: RoundingMode = 'HALF_UP'): Money {
  const bp = typeof basisPoints === 'number' ? BigInt(Math.trunc(basisPoints)) : basisPoints;
  if (typeof basisPoints === 'number' && !Number.isInteger(basisPoints)) {
    throw new RangeError('percentOf() takes integer basis points, e.g. 1550 for 15.5%');
  }
  return { minor: divideRound(m.minor * bp, 10_000n, mode), currency: m.currency };
}

export function compare(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a, b);
  return a.minor < b.minor ? -1 : a.minor > b.minor ? 1 : 0;
}

export const isZero = (m: Money): boolean => m.minor === 0n;
export const isNegative = (m: Money): boolean => m.minor < 0n;
export const isPositive = (m: Money): boolean => m.minor > 0n;
export const equals = (a: Money, b: Money): boolean => compare(a, b) === 0;
export const greaterThan = (a: Money, b: Money): boolean => compare(a, b) === 1;
export const lessThan = (a: Money, b: Money): boolean => compare(a, b) === -1;

export function max(a: Money, b: Money): Money {
  return compare(a, b) >= 0 ? a : b;
}

export function min(a: Money, b: Money): Money {
  return compare(a, b) <= 0 ? a : b;
}

/** Clamps to an optional floor and ceiling. Used by margin and fee rules. */
export function clamp(m: Money, floor?: Money | null, ceiling?: Money | null): Money {
  let result = m;
  if (floor) result = max(result, floor);
  if (ceiling) result = min(result, ceiling);
  return result;
}

/**
 * Splits an amount into `parts` shares that sum exactly back to the original.
 * Remainder cents are distributed to the earliest shares — the standard
 * allocation rule, and the reason settlement totals reconcile to the rupee.
 */
export function allocate(m: Money, parts: number): Money[] {
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new RangeError('allocate() requires a positive integer part count');
  }
  const n = BigInt(parts);
  const base = m.minor / n;
  let remainder = m.minor - base * n;
  const step = remainder < 0n ? -1n : 1n;
  const shares: Money[] = [];
  for (let i = 0; i < parts; i += 1) {
    let share = base;
    if (remainder !== 0n) {
      share += step;
      remainder -= step;
    }
    shares.push({ minor: share, currency: m.currency });
  }
  return shares;
}

/** Serialises for API transport: integer minor units plus currency, never a float. */
export function toJSON(m: Money): { amount_minor: string; currency: string } {
  return { amount_minor: m.minor.toString(), currency: m.currency };
}

export function fromJSON(value: { amount_minor: string | number | bigint; currency: string }): Money {
  return money(BigInt(value.amount_minor), value.currency);
}
