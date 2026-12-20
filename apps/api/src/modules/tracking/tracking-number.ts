/**
 * The tracking number engine.
 *
 * `AVC-2026-000458` is the platform's master identifier. It is issued before
 * any carrier call, is immutable for the life of the shipment, and is the only
 * reference shown to sellers, customers, labels, QR codes, SMS and support.
 *
 * This module is deliberately pure — formatting, parsing and validation with no
 * database access — so the rules can be exercised exhaustively in tests. The
 * allocator that draws sequence values transactionally lives in
 * `tracking-number.service.ts`.
 */

export interface TrackingNumberParts {
  readonly prefix: string;
  readonly year: number;
  readonly sequence: bigint;
  readonly checkDigit: string | null;
}

export interface TrackingNumberOptions {
  /** Minimum digits in the sequence segment. Longer sequences are not truncated. */
  readonly pad?: number;
  /** Append a mod-11 check digit for scanner and voice validation. */
  readonly checkDigit?: boolean;
}

const PREFIX_RE = /^[A-Z]{2,6}$/;
const DEFAULT_PAD = 6;

export class TrackingNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackingNumberError';
  }
}

/**
 * Mod-11 check digit over the digits of the year and sequence.
 *
 * Chosen over Luhn because mod-11 catches transposition of adjacent digits,
 * which is the dominant error when a number is read aloud over the phone to a
 * support agent. Remainder 10 is encoded as "X" so the digit is always one
 * character.
 */
export function computeCheckDigit(year: number, sequence: bigint): string {
  const digits = `${year}${sequence.toString()}`;
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    sum += Number(digits[i]) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const remainder = (11 - (sum % 11)) % 11;
  return remainder === 10 ? 'X' : String(remainder);
}

/** Builds the canonical display form. */
export function formatTrackingNumber(
  prefix: string,
  year: number,
  sequence: bigint,
  options: TrackingNumberOptions = {},
): string {
  const p = prefix.toUpperCase();
  if (!PREFIX_RE.test(p)) {
    throw new TrackingNumberError(
      `Invalid tracking prefix "${prefix}" — expected 2 to 6 uppercase letters`,
    );
  }
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new TrackingNumberError(`Invalid tracking year "${year}"`);
  }
  if (sequence < 0n) {
    throw new TrackingNumberError('Tracking sequence must not be negative');
  }

  const pad = options.pad ?? DEFAULT_PAD;
  const body = sequence.toString().padStart(pad, '0');
  const base = `${p}-${year}-${body}`;
  return options.checkDigit ? `${base}-${computeCheckDigit(year, sequence)}` : base;
}

/**
 * Normalised lookup form: uppercase, non-alphanumerics stripped.
 * Lets a customer paste "avc 2026 000458" or "AVC2026000458" and still match.
 */
export function normaliseTrackingNumber(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Parses either the canonical dashed form or the run-together form.
 *
 * The two forms differ in what they can express. The dashed form is
 * unambiguous: a fourth segment is a check digit. The run-together form is not
 * — in `AVC20260004587` there is no way to know whether the trailing 7 is a
 * check digit or part of the sequence. So the run-together form takes every
 * trailing digit as the sequence unless the caller states that check digits are
 * in use. Lookup never depends on this: the database stores the normalised
 * string and matches on it directly.
 */
export function parseTrackingNumber(
  input: string,
  options: { readonly checkDigit?: boolean } = {},
): TrackingNumberParts {
  const trimmed = input.trim().toUpperCase();
  if (!normaliseTrackingNumber(trimmed)) {
    throw new TrackingNumberError('Tracking number is empty');
  }

  const dashed = /^([A-Z]{2,6})[-\s]?(\d{4})[-\s]?(\d+)(?:[-\s]([0-9X]))?$/.exec(trimmed);
  if (dashed && trimmed.includes('-')) {
    const [, prefix, year, sequence, check] = dashed;
    const parts: TrackingNumberParts = {
      prefix: prefix!,
      year: Number(year),
      sequence: BigInt(sequence!),
      checkDigit: check ?? null,
    };
    assertPlausibleYear(parts.year, input);
    if (parts.checkDigit && parts.checkDigit !== computeCheckDigit(parts.year, parts.sequence)) {
      throw new TrackingNumberError(`Check digit does not match for "${input}"`);
    }
    return parts;
  }

  // Run-together form. The year gate is what stops a carrier AWB such as
  // DHL123456789 being read as prefix DHL + year 1234 and misrouted by search.
  const runTogether = /^([A-Z]{2,6})(\d{4})(\d+)$/.exec(normaliseTrackingNumber(trimmed));
  if (!runTogether) {
    throw new TrackingNumberError(
      `"${input}" is not a valid tracking number — expected the form AVC-2026-000458`,
    );
  }

  const [, prefix, year, rest] = runTogether;
  const yearNumber = Number(year);
  assertPlausibleYear(yearNumber, input);

  if (options.checkDigit) {
    if (rest!.length < 2) {
      throw new TrackingNumberError(`"${input}" is too short to carry a check digit`);
    }
    const sequence = BigInt(rest!.slice(0, -1));
    const check = rest!.slice(-1);
    if (check !== computeCheckDigit(yearNumber, sequence)) {
      throw new TrackingNumberError(`Check digit does not match for "${input}"`);
    }
    return { prefix: prefix!, year: yearNumber, sequence, checkDigit: check };
  }

  return { prefix: prefix!, year: yearNumber, sequence: BigInt(rest!), checkDigit: null };
}

function assertPlausibleYear(year: number, input: string): void {
  if (year < 2000 || year > 2099) {
    throw new TrackingNumberError(
      `"${input}" is not a valid tracking number — "${year}" is not a plausible issue year`,
    );
  }
}

/** True when `input` could be a tracking number. Used to route global search. */
export function looksLikeTrackingNumber(
  input: string,
  knownPrefixes?: readonly string[],
): boolean {
  try {
    const parts = parseTrackingNumber(input);
    if (knownPrefixes && !knownPrefixes.map((p) => p.toUpperCase()).includes(parts.prefix)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Payload encoded into the label's QR code.
 *
 * Deliberately the bare tracking number and not a URL: a QR containing a URL
 * breaks when the domain changes, ties every printed label to one hostname, and
 * carries no more information for the hub scanners that actually read it.
 */
export function qrPayload(trackingNumber: string): string {
  return normaliseTrackingNumber(trackingNumber) === ''
    ? ''
    : trackingNumber.trim().toUpperCase();
}
