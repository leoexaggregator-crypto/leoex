import { BadRequestException } from '@nestjs/common';
import { registerDecorator, type ValidationOptions } from 'class-validator';

/**
 * Money on the wire.
 *
 * Every amount crosses the API as a string of minor units ("47500" for
 * Rs. 475.00) so no JSON parser rounds it. That string used to be accepted
 * with a bare `@IsString()` and fed straight into `BigInt()`, which happily
 * takes "-1", "0x10" or "1e3" — a negative COD or a hex fee is not a value a
 * courier platform should ever price. The rule here is deliberately narrow:
 * digits only, no sign, at most twelve of them (Rs. 9,999,999,999.99).
 * Anything that legitimately needs a sign models the direction explicitly.
 */
const MINOR_RE = /^\d{1,12}$/;

/** Upper bound implied by the twelve-digit rule. */
export const MAX_MINOR = 999_999_999_999n;

export function isMinorAmount(value: unknown, max?: bigint): value is string {
  if (typeof value !== 'string' || !MINOR_RE.test(value)) return false;
  return max == null || BigInt(value) <= max;
}

/**
 * class-validator decorator: the property must be a non-negative integer
 * string of minor units, optionally capped. Combine with `@IsOptional()` for
 * fields that may be omitted; an empty string is never accepted.
 */
export function IsMinorAmount(opts: { max?: bigint } = {}, validationOptions?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isMinorAmount',
      target: target.constructor,
      propertyName: String(propertyName),
      options: validationOptions,
      validator: {
        validate: (value: unknown) => isMinorAmount(value, opts.max),
        defaultMessage: () =>
          `${String(propertyName)} must be a whole number of minor units (digits only, up to 12 digits` +
          `${opts.max != null ? `, at most ${opts.max}` : ''})`,
      },
    });
  };
}

/**
 * Parses a validated minor-unit string. Defensive: a controller that forgot
 * the decorator still cannot turn "-500" into a bigint through this path.
 */
export function minor(value: string, field = 'amount'): bigint {
  if (!isMinorAmount(value)) {
    throw new BadRequestException({ code: 'INVALID_AMOUNT', message: `${field} must be a whole number of minor units` });
  }
  return BigInt(value);
}

/** `minor()` for optional fields: null or undefined becomes the fallback. */
export function minorOr(value: string | null | undefined, fallback = 0n, field = 'amount'): bigint {
  if (value == null) return fallback;
  return minor(value, field);
}

/**
 * Route and query identifiers arrive as strings. `BigInt("abc")` throws a
 * SyntaxError that surfaces as a 500, and `Number("1e3")` quietly becomes
 * 1000 — neither is a validation failure the caller can act on.
 */
const ID_RE = /^\d{1,18}$/;

export function isIdString(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/** A bigint primary key from a path or query parameter, or 400. */
export function bigIntId(value: string, field = 'id'): bigint {
  if (!isIdString(value)) {
    throw new BadRequestException({ code: 'INVALID_ID', message: `${field} must be a positive integer` });
  }
  return BigInt(value);
}

/** An integer primary key from a path or query parameter, or 400. */
export function intId(value: string, field = 'id'): number {
  if (!isIdString(value) || value.length > 9) {
    throw new BadRequestException({ code: 'INVALID_ID', message: `${field} must be a positive integer` });
  }
  return Number(value);
}

/**
 * Free-text search terms go into Prisma `contains` filters, which are
 * parameterised — there is no injection — but `%` and `_` are LIKE wildcards
 * and a 5 KB term is a full table scan. Cap the length and drop the wildcards.
 */
export function searchTerm(value: string | null | undefined, maxLength = 80): string | undefined {
  // `?q=a&q=b` arrives as an array on routes typed without a DTO.
  if (!value || typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[%_]/g, ' ').trim().slice(0, maxLength);
  return cleaned || undefined;
}
