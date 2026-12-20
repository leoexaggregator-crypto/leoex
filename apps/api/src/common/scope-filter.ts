import type { ScopeFilter } from '../modules/identity/authorization.js';

/**
 * Translates an authorization scope into a query predicate.
 *
 * This is the layer that makes out-of-scope rows *unreachable* rather than
 * merely hidden. Post-filtering a result set still leaks through pagination
 * counts, aggregates and any serialiser that forgets to redact; a WHERE clause
 * does not.
 *
 * `NONE` deliberately produces an impossible predicate rather than an empty
 * object — the failure mode of returning `{}` is returning the whole table.
 */

export type PrismaWhere = Record<string, unknown>;

/** Field names on the target model that carry each scope dimension. */
export interface ScopeColumns {
  readonly sellerId?: string;
  readonly branchId?: string;
  readonly countryId?: string;
  readonly ownerUserId?: string;
}

export function scopeToWhere(filter: ScopeFilter, columns: ScopeColumns): PrismaWhere {
  switch (filter.kind) {
    case 'ALL':
      return {};

    case 'NONE':
      // An impossible predicate. Never `{}` — that would return everything.
      return { id: { in: [] } };

    case 'SELLERS':
      if (!columns.sellerId) return { id: { in: [] } };
      return { [columns.sellerId]: { in: [...filter.sellerIds] } };

    case 'BRANCHES':
      if (!columns.branchId) return { id: { in: [] } };
      return { [columns.branchId]: { in: [...filter.branchIds] } };

    case 'COUNTRIES':
      if (!columns.countryId) return { id: { in: [] } };
      return { [columns.countryId]: { in: [...filter.countryIds] } };

    case 'SELF':
      if (!columns.ownerUserId) return { id: { in: [] } };
      return { [columns.ownerUserId]: filter.userId };

    default:
      return { id: { in: [] } };
  }
}

/**
 * Combines the scope predicate with the caller's own filters.
 *
 * AND, always. A caller-supplied filter can narrow what they see but can never
 * widen it past their scope, even if the query string contains a `sellerId`
 * they do not own.
 */
export function withScope(
  userWhere: PrismaWhere,
  filter: ScopeFilter,
  columns: ScopeColumns,
): PrismaWhere {
  const scopeWhere = scopeToWhere(filter, columns);
  if (Object.keys(scopeWhere).length === 0) return userWhere;
  if (Object.keys(userWhere).length === 0) return scopeWhere;
  return { AND: [scopeWhere, userWhere] };
}

/** Scope columns per model, so a route declares its model rather than its columns. */
export const MODEL_SCOPE_COLUMNS: Readonly<Record<string, ScopeColumns>> = {
  order: { sellerId: 'sellerId', branchId: 'branchId' },
  shipment: { sellerId: 'order.sellerId', branchId: 'order.branchId' },
  branch: { sellerId: 'sellerId', branchId: 'id' },
  seller: { sellerId: 'id' },
  settlement: { sellerId: 'sellerId' },
  codTransaction: { sellerId: 'sellerId' },
  returnRequest: { sellerId: 'shipment.order.sellerId' },
  pickupRequest: { branchId: 'branchId' },
  recipient: { ownerUserId: 'userId' },
  customer: { sellerId: 'sellerId' },
};
