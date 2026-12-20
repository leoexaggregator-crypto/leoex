/**
 * Rounding modes for percentage-derived amounts.
 *
 * The platform default is HALF_UP because it matches what finance staff and
 * sellers expect when they check a statement by hand. BANKERS is available for
 * jurisdictions or carrier contracts that mandate it.
 */
export type RoundingMode = 'HALF_UP' | 'HALF_DOWN' | 'BANKERS' | 'UP' | 'DOWN';

/**
 * Divides `numerator` by `denominator` and rounds to an integer.
 * Both arguments must be integers; the result is always an integer.
 */
export function divideRound(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = 'HALF_UP',
): bigint {
  if (denominator === 0n) throw new RangeError('divideRound: denominator must not be zero');

  const negative = numerator < 0n !== denominator < 0n;
  const absN = numerator < 0n ? -numerator : numerator;
  const absD = denominator < 0n ? -denominator : denominator;

  const quotient = absN / absD;
  const remainder = absN % absD;
  if (remainder === 0n) return negative ? -quotient : quotient;

  const twice = remainder * 2n;
  let roundUp: boolean;

  switch (mode) {
    case 'UP':
      roundUp = true;
      break;
    case 'DOWN':
      roundUp = false;
      break;
    case 'HALF_UP':
      roundUp = twice >= absD;
      break;
    case 'HALF_DOWN':
      roundUp = twice > absD;
      break;
    case 'BANKERS':
      roundUp = twice > absD || (twice === absD && quotient % 2n === 1n);
      break;
  }

  const result = roundUp ? quotient + 1n : quotient;
  return negative ? -result : result;
}
