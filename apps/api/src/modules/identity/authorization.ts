import {
  RESTRICTED_PERMISSIONS, SYSTEM_ROLES,
  type Permission, type ScopeType,
} from '@avc/shared-types';

/**
 * The authorization engine.
 *
 * Two independent axes, and both must pass:
 *   · Permission — what action, as `resource.action`.
 *   · Scope      — over which rows: GLOBAL, COUNTRY, SELLER, BRANCH, SELF.
 *
 * A permission grant without a scope is meaningless and is rejected. The client
 * never decides anything: the SPA renders navigation from the permission list
 * returned at login, but every request is re-evaluated here.
 */

export interface Grant {
  readonly permission: Permission;
  readonly scopeType: ScopeType;
  /** Null for GLOBAL. Otherwise the seller / branch / country id covered. */
  readonly scopeId: bigint | number | null;
}

export interface Principal {
  readonly userId: bigint | number;
  readonly type: 'ADMIN' | 'SELLER_USER' | 'CUSTOMER';
  readonly roleSlugs: readonly string[];
  readonly grants: readonly Grant[];
  /** Denormalised for scope checks. */
  readonly sellerId?: number | null;
  readonly branchIds?: readonly number[];
  /** The session family the access token belongs to. */
  readonly sessionFamily?: string | null;
  /** Staff second step: set up at all, and passed by this session's login. */
  readonly mfa?: { readonly enabled: boolean; readonly verified: boolean; readonly required: boolean };
}

export interface ResourceRef {
  readonly sellerId?: number | null;
  readonly branchId?: number | null;
  readonly countryId?: number | null;
  readonly ownerUserId?: bigint | number | null;
}

export type AuthzDecision =
  | { readonly allowed: true; readonly via: string }
  | { readonly allowed: false; readonly reason: string; readonly code: 'NO_PERMISSION' | 'OUT_OF_SCOPE' | 'RESTRICTED' };

/** A per-user exception to what the role gives: added (ALLOW) or taken away (DENY). */
export interface PermissionOverride {
  readonly permission: Permission;
  readonly effect: 'ALLOW' | 'DENY';
}

/**
 * The grants a user actually holds: their roles', minus what was taken away
 * from them personally, plus what was added.
 *
 * A DENY removes the permission in every scope the roles gave it, and wins over
 * an ALLOW for the same permission. An ALLOW is only meaningful on the admin
 * surface and is always GLOBAL — a staff member added "finance.view" sees the
 * whole company's books, the same as the desk that holds it. Restricted
 * permissions are never added this way; the deny list refuses them anyway.
 */
export function effectiveGrants(roleGrants: readonly Grant[], overrides: readonly PermissionOverride[]): Grant[] {
  const denied = new Set(overrides.filter((o) => o.effect === 'DENY').map((o) => o.permission));
  const kept = roleGrants.filter((g) => !denied.has(g.permission));
  const held = new Set(kept.filter((g) => g.scopeType === 'GLOBAL').map((g) => g.permission));
  const added = overrides
    .filter((o) => o.effect === 'ALLOW' && !denied.has(o.permission) && !held.has(o.permission))
    .filter((o) => !RESTRICTED_PERMISSIONS.includes(o.permission))
    .map((o): Grant => ({ permission: o.permission, scopeType: 'GLOBAL', scopeId: null }));
  return [...kept, ...added];
}

export const isSuperAdmin = (p: Principal): boolean =>
  p.roleSlugs.includes(SYSTEM_ROLES.SUPER_ADMIN);

/**
 * The hard deny list.
 *
 * Checked BEFORE the grant table, deliberately. A restricted permission held by
 * a non-super-admin is treated as a corruption of the grant data — a bad
 * migration, a mistaken UI action, a directly edited row — and is refused
 * rather than honoured. This is the control that makes "Limited Admin can never
 * reach courier credentials" a property of the code, not of the data.
 */
export function violatesDenyList(principal: Principal, permission: Permission): boolean {
  if (isSuperAdmin(principal)) return false;
  return RESTRICTED_PERMISSIONS.includes(permission);
}

/**
 * Route-level check: does this principal hold the permission *at all*, in any
 * scope?
 *
 * Distinct from `authorize()`, and the distinction matters. `authorize()`
 * answers "may they act on this specific record" and fails closed when no
 * record is supplied — correct for object access, wrong for a route guard,
 * where no record exists yet. Using `authorize()` at the route layer locks
 * every scoped principal out of every endpoint: a seller owner holding
 * `order.create` over seller 14 would be refused permission to create an order
 * at all, because at guard time there is nothing to compare against.
 *
 * Row-level enforcement is not lost — it moves to the query filter
 * (`scopeFilterFor`) and to explicit object checks in the service layer.
 */
export function holdsPermission(principal: Principal, permission: Permission): AuthzDecision {
  if (violatesDenyList(principal, permission)) {
    return {
      allowed: false,
      code: 'RESTRICTED',
      reason: `"${permission}" is reserved for Super Admin and cannot be granted to any other role`,
    };
  }
  if (isSuperAdmin(principal)) return { allowed: true, via: 'super_admin' };

  const grant = principal.grants.find((g) => g.permission === permission);
  if (!grant) {
    return { allowed: false, code: 'NO_PERMISSION', reason: `Missing permission "${permission}"` };
  }
  return { allowed: true, via: `${permission}@${grant.scopeType}` };
}

export function authorize(
  principal: Principal,
  permission: Permission,
  resource: ResourceRef = {},
): AuthzDecision {
  if (violatesDenyList(principal, permission)) {
    return {
      allowed: false,
      code: 'RESTRICTED',
      reason: `"${permission}" is reserved for Super Admin and cannot be granted to any other role`,
    };
  }

  if (isSuperAdmin(principal)) {
    return { allowed: true, via: 'super_admin' };
  }

  const matching = principal.grants.filter((g) => g.permission === permission);
  if (matching.length === 0) {
    return { allowed: false, code: 'NO_PERMISSION', reason: `Missing permission "${permission}"` };
  }

  for (const grant of matching) {
    if (satisfiesScope(principal, grant, resource)) {
      return { allowed: true, via: `${permission}@${grant.scopeType}` };
    }
  }

  return {
    allowed: false,
    code: 'OUT_OF_SCOPE',
    reason: `Holds "${permission}" but not over this record`,
  };
}

function satisfiesScope(principal: Principal, grant: Grant, resource: ResourceRef): boolean {
  switch (grant.scopeType) {
    case 'GLOBAL':
      return true;

    case 'COUNTRY':
      return resource.countryId != null && Number(grant.scopeId) === resource.countryId;

    case 'SELLER':
      // A seller-scoped grant covers every branch of that seller, so a resource
      // identified only by branch still resolves through the principal's own
      // seller binding.
      if (resource.sellerId != null) return Number(grant.scopeId) === resource.sellerId;
      if (resource.branchId != null && principal.branchIds?.includes(resource.branchId)) {
        return Number(grant.scopeId) === principal.sellerId;
      }
      return false;

    case 'BRANCH':
      return resource.branchId != null && Number(grant.scopeId) === resource.branchId;

    case 'SELF':
      return resource.ownerUserId != null && String(resource.ownerUserId) === String(principal.userId);

    default:
      return false;
  }
}

/**
 * The predicate injected into every list query for this principal.
 *
 * Returning a filter rather than post-filtering results is what makes
 * out-of-scope rows unreachable: they are never selected, so they cannot leak
 * through a pagination count, an aggregate, or a forgotten serialiser.
 */
export type ScopeFilter =
  | { readonly kind: 'ALL' }
  | { readonly kind: 'NONE' }
  | { readonly kind: 'SELLERS'; readonly sellerIds: readonly number[] }
  | { readonly kind: 'BRANCHES'; readonly branchIds: readonly number[] }
  | { readonly kind: 'SELF'; readonly userId: bigint | number }
  | { readonly kind: 'COUNTRIES'; readonly countryIds: readonly number[] };

export function scopeFilterFor(principal: Principal, permission: Permission): ScopeFilter {
  if (violatesDenyList(principal, permission)) return { kind: 'NONE' };
  if (isSuperAdmin(principal)) return { kind: 'ALL' };

  const grants = principal.grants.filter((g) => g.permission === permission);
  if (grants.length === 0) return { kind: 'NONE' };
  if (grants.some((g) => g.scopeType === 'GLOBAL')) return { kind: 'ALL' };

  const sellerIds = grants.filter((g) => g.scopeType === 'SELLER').map((g) => Number(g.scopeId));
  if (sellerIds.length > 0) return { kind: 'SELLERS', sellerIds };

  const branchIds = grants.filter((g) => g.scopeType === 'BRANCH').map((g) => Number(g.scopeId));
  if (branchIds.length > 0) return { kind: 'BRANCHES', branchIds };

  const countryIds = grants.filter((g) => g.scopeType === 'COUNTRY').map((g) => Number(g.scopeId));
  if (countryIds.length > 0) return { kind: 'COUNTRIES', countryIds };

  if (grants.some((g) => g.scopeType === 'SELF')) return { kind: 'SELF', userId: principal.userId };
  return { kind: 'NONE' };
}

/**
 * Fields stripped from a response when the caller lacks the permission that
 * governs them. Applied at the serialiser so a credential cannot leave the
 * process even if a query happens to load the row.
 */
export const FIELD_PERMISSIONS: Readonly<Record<string, Permission>> = {
  'courier.apiKeyEnc': 'courier_credential.read',
  'courier.apiSecretEnc': 'courier_credential.read',
  'courier.accountIdEnc': 'courier_credential.read',
  'courier.usernameEnc': 'courier_credential.read',
  'courier.passwordEnc': 'courier_credential.read',
  'shipment.courierCostMinor': 'pricing.view',
  'shipment.platformMarginMinor': 'pricing.view',
  'seller.bankAccountNo': 'settlement.approve',
};

export function redactForPrincipal<T extends Record<string, unknown>>(
  entity: string,
  row: T,
  principal: Principal,
): T {
  const out = { ...row };
  for (const [path, permission] of Object.entries(FIELD_PERMISSIONS)) {
    const [entityName, field] = path.split('.') as [string, string];
    if (entityName !== entity) continue;
    if (!(field in out)) continue;
    if (!authorize(principal, permission).allowed) {
      delete out[field as keyof T];
    }
  }
  return out;
}
