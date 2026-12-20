import { ForbiddenException } from '@nestjs/common';
import { SYSTEM_ROLES } from '@avc/shared-types';
import type { Principal } from '../modules/identity/authorization.js';

/**
 * Which branches a seller login may act on. The owner (SELLER-scoped role)
 * sees the whole business; a branch manager or staff member is confined to
 * the branches they are attached to. Null means "no restriction".
 */
export function branchScopeOf(p: Principal): number[] | null {
  if (p.roleSlugs.includes(SYSTEM_ROLES.SELLER_OWNER)) return null;
  return [...(p.branchIds ?? [])];
}

/** Prisma predicate fragment for an order's branch. */
export function branchWhere(p: Principal): { branchId?: { in: number[] } } {
  const scope = branchScopeOf(p);
  return scope ? { branchId: { in: scope } } : {};
}

export function assertBranchAllowed(p: Principal, branchId: number | null | undefined): void {
  const scope = branchScopeOf(p);
  if (scope && (branchId == null || !scope.includes(branchId))) {
    throw new ForbiddenException({ code: 'BRANCH_NOT_ALLOWED', message: 'Your login is limited to your own branch' });
  }
}
