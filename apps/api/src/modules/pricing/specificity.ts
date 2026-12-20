/**
 * Rule specificity scoring.
 *
 * Pricing rules live in one table with nullable dimensions acting as wildcards.
 * The rule that pins down the most (and the most specific) dimensions wins.
 * Weights are powers of two so that no combination of lower dimensions can ever
 * outrank a higher one — a seller-specific rule always beats any stack of
 * zone/weight/country rules, which is what "negotiated rate" has to mean.
 *
 * The score is denormalised onto the row at write time so resolution is an
 * indexed ORDER BY rather than a computation over every candidate.
 */
export const SPECIFICITY_WEIGHTS = {
  sellerId: 64,
  branchId: 32,
  courierServiceId: 16,
  zoneId: 8,
  countryId: 4,
  weightSlabId: 2,
  planId: 1,
} as const;

export type SpecificityDimension = keyof typeof SPECIFICITY_WEIGHTS;

export interface SpecificityInput {
  readonly sellerId?: number | null;
  readonly branchId?: number | null;
  readonly courierServiceId?: number | null;
  readonly zoneId?: number | null;
  readonly countryId?: number | null;
  readonly weightSlabId?: number | null;
  readonly planId?: number | null;
}

export function computeSpecificity(rule: SpecificityInput): number {
  let score = 0;
  for (const [dimension, weight] of Object.entries(SPECIFICITY_WEIGHTS)) {
    if (rule[dimension as SpecificityDimension] != null) score += weight;
  }
  return score;
}

/** Human-readable breakdown for the rate simulator's resolution trace. */
export function explainSpecificity(rule: SpecificityInput): string[] {
  return (Object.keys(SPECIFICITY_WEIGHTS) as SpecificityDimension[])
    .filter((d) => rule[d] != null)
    .map((d) => `${d}=${rule[d]} (+${SPECIFICITY_WEIGHTS[d]})`);
}
