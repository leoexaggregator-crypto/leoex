import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, RESTRICTED_PERMISSIONS, SYSTEM_ROLES, type Permission } from '@avc/shared-types';
import {
  authorize, effectiveGrants, holdsPermission, isSuperAdmin, redactForPrincipal, scopeFilterFor, violatesDenyList,
  type Grant, type Principal,
} from './authorization.js';

const grant = (permission: Permission, scopeType: Grant['scopeType'], scopeId: number | null = null): Grant =>
  ({ permission, scopeType, scopeId });

const superAdmin: Principal = {
  userId: 1n, type: 'ADMIN', roleSlugs: [SYSTEM_ROLES.SUPER_ADMIN], grants: [],
};

const limitedAdmin: Principal = {
  userId: 2n, type: 'ADMIN', roleSlugs: [SYSTEM_ROLES.LIMITED_ADMIN],
  grants: DEFAULT_ROLE_PERMISSIONS.limited_admin.map((p) => grant(p, 'GLOBAL')),
};

const sellerOwner: Principal = {
  userId: 3n, type: 'SELLER_USER', roleSlugs: [SYSTEM_ROLES.SELLER_OWNER],
  sellerId: 14, branchIds: [3, 4, 5],
  grants: DEFAULT_ROLE_PERMISSIONS.seller_owner.map((p) => grant(p, 'SELLER', 14)),
};

const branchManager: Principal = {
  userId: 4n, type: 'SELLER_USER', roleSlugs: [SYSTEM_ROLES.BRANCH_MANAGER],
  sellerId: 14, branchIds: [3],
  grants: DEFAULT_ROLE_PERMISSIONS.branch_manager.map((p) => grant(p, 'BRANCH', 3)),
};

const customer: Principal = {
  userId: 5n, type: 'CUSTOMER', roleSlugs: [SYSTEM_ROLES.CUSTOMER], grants: [],
};

describe('super admin', () => {
  it('is allowed everything', () => {
    for (const p of ['courier_credential.write', 'system_setting.manage', 'settlement.approve'] as Permission[]) {
      expect(authorize(superAdmin, p).allowed).toBe(true);
    }
  });

  it('is identified by role slug, not by a flag that could drift', () => {
    expect(isSuperAdmin(superAdmin)).toBe(true);
    expect(isSuperAdmin(limitedAdmin)).toBe(false);
  });
});

describe('the hard deny list', () => {
  it('refuses every restricted permission for a limited admin', () => {
    for (const permission of RESTRICTED_PERMISSIONS) {
      const decision = authorize(limitedAdmin, permission);
      expect(decision.allowed, permission).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe('RESTRICTED');
    }
  });

  it('refuses even when the grant table has been corrupted to include it', () => {
    // Simulates a bad migration or a directly edited database row.
    const escalated: Principal = {
      ...limitedAdmin,
      grants: [...limitedAdmin.grants, grant('courier_credential.read', 'GLOBAL')],
    };
    const decision = authorize(escalated, 'courier_credential.read');
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe('RESTRICTED');
  });

  it('refuses a forged super-admin-like role slug that is not the real one', () => {
    const impostor: Principal = { ...limitedAdmin, roleSlugs: ['super_admin_readonly'] };
    expect(authorize(impostor, 'system_setting.manage').allowed).toBe(false);
  });

  it('covers exactly the permissions the specification lists as never grantable', () => {
    expect([...RESTRICTED_PERMISSIONS].sort()).toEqual([
      'admin.manage', 'courier_credential.read', 'courier_credential.write',
      'permission.grant', 'pricing_plan.manage', 'security_setting.manage',
      'seller.impersonate', 'settlement.approve',
      // Moving many parcels at once: forty forced to delivered releases COD
      // into settlement in one click, and is near-impossible to unpick.
      'shipment.status.bulk_update',
      'system_setting.manage',
    ]);
  });

  it('does not restrict the limited admin from its ordinary operational work', () => {
    for (const p of ['order.read', 'shipment.status.update', 'return.manage', 'settlement.run'] as Permission[]) {
      expect(authorize(limitedAdmin, p).allowed, p).toBe(true);
    }
  });

  it('reports the deny-list violation without leaking whether a grant exists', () => {
    expect(violatesDenyList(limitedAdmin, 'pricing_plan.manage')).toBe(true);
    expect(violatesDenyList(superAdmin, 'pricing_plan.manage')).toBe(false);
  });
});

describe('missing permissions', () => {
  it('refuses a permission the role does not hold at all', () => {
    const decision = authorize(limitedAdmin, 'courier.manage');
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe('NO_PERMISSION');
  });

  it('gives a customer nothing by default', () => {
    expect(authorize(customer, 'order.read').allowed).toBe(false);
  });
});

describe('route-level possession vs row-level scope', () => {
  it('lets a seller-scoped principal through a route guard with no record yet', () => {
    // The bug this exists to prevent: using the row-level check at the route
    // layer refused every scoped principal on every endpoint, because at guard
    // time there is no record to compare the scope against.
    expect(holdsPermission(sellerOwner, 'order.create').allowed).toBe(true);
    expect(authorize(sellerOwner, 'order.create').allowed).toBe(false);
  });

  it('still refuses a permission the principal does not hold at all', () => {
    expect(holdsPermission(sellerOwner, 'courier.manage').allowed).toBe(false);
  });

  it('still enforces the deny list at the route layer', () => {
    const escalated: Principal = {
      ...limitedAdmin,
      grants: [...limitedAdmin.grants, grant('courier_credential.read', 'GLOBAL')],
    };
    const decision = holdsPermission(escalated, 'courier_credential.read');
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe('RESTRICTED');
  });

  it('leaves row-level checks unchanged — possession is not access', () => {
    expect(holdsPermission(sellerOwner, 'order.read').allowed).toBe(true);
    expect(authorize(sellerOwner, 'order.read', { sellerId: 99 }).allowed).toBe(false);
    expect(authorize(sellerOwner, 'order.read', { sellerId: 14 }).allowed).toBe(true);
  });
});

describe('scope enforcement', () => {
  it('lets a seller owner read their own seller record', () => {
    expect(authorize(sellerOwner, 'order.read', { sellerId: 14 }).allowed).toBe(true);
  });

  it('refuses a seller owner another seller record', () => {
    const decision = authorize(sellerOwner, 'order.read', { sellerId: 99 });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe('OUT_OF_SCOPE');
  });

  it('lets a seller-scoped grant cover any branch of that seller', () => {
    expect(authorize(sellerOwner, 'order.read', { branchId: 4 }).allowed).toBe(true);
  });

  it('refuses a seller owner a branch belonging to someone else', () => {
    expect(authorize(sellerOwner, 'order.read', { branchId: 77 }).allowed).toBe(false);
  });

  it('confines a branch manager to their own branch', () => {
    expect(authorize(branchManager, 'order.read', { branchId: 3 }).allowed).toBe(true);
    expect(authorize(branchManager, 'order.read', { branchId: 4 }).allowed).toBe(false);
  });

  it('refuses a branch manager the seller-wide view their owner has', () => {
    expect(authorize(branchManager, 'order.read', { sellerId: 14 }).allowed).toBe(false);
  });

  it('resolves SELF scope against the principal', () => {
    const self: Principal = { ...customer, grants: [grant('order.read', 'SELF', null)] };
    expect(authorize(self, 'order.read', { ownerUserId: 5n }).allowed).toBe(true);
    expect(authorize(self, 'order.read', { ownerUserId: 6n }).allowed).toBe(false);
  });

  it('refuses a scoped grant when the resource carries no scope information', () => {
    // Failing closed matters: a query that forgot to pass the seller id must
    // not accidentally authorise everything.
    expect(authorize(sellerOwner, 'order.read', {}).allowed).toBe(false);
  });
});

describe('query scope filters', () => {
  it('gives a super admin an unfiltered query', () => {
    expect(scopeFilterFor(superAdmin, 'order.read')).toEqual({ kind: 'ALL' });
  });

  it('gives a limited admin an unfiltered query for what it does hold', () => {
    expect(scopeFilterFor(limitedAdmin, 'order.read')).toEqual({ kind: 'ALL' });
  });

  it('narrows a seller owner to their own seller ids', () => {
    expect(scopeFilterFor(sellerOwner, 'order.read')).toEqual({ kind: 'SELLERS', sellerIds: [14] });
  });

  it('narrows a branch manager to their branch ids', () => {
    expect(scopeFilterFor(branchManager, 'order.read')).toEqual({ kind: 'BRANCHES', branchIds: [3] });
  });

  it('returns NONE — never ALL — for a permission the principal lacks', () => {
    expect(scopeFilterFor(customer, 'order.read')).toEqual({ kind: 'NONE' });
    expect(scopeFilterFor(limitedAdmin, 'courier.manage')).toEqual({ kind: 'NONE' });
  });

  it('returns NONE for a restricted permission even if granted', () => {
    const escalated: Principal = {
      ...limitedAdmin,
      grants: [...limitedAdmin.grants, grant('courier_credential.read', 'GLOBAL')],
    };
    expect(scopeFilterFor(escalated, 'courier_credential.read')).toEqual({ kind: 'NONE' });
  });
});

describe('field redaction', () => {
  const courierRow = {
    id: 7, name: 'DHL Express LK',
    apiKeyEnc: 'enc:abc', apiSecretEnc: 'enc:def', maskedHint: 'sk_live_****4821',
  };

  it('strips credential fields for a limited admin', () => {
    const out = redactForPrincipal('courier', courierRow, limitedAdmin);
    expect(out.apiKeyEnc).toBeUndefined();
    expect(out.apiSecretEnc).toBeUndefined();
  });

  it('keeps the non-secret hint so the admin UI can still show something useful', () => {
    const out = redactForPrincipal('courier', courierRow, limitedAdmin);
    expect(out.maskedHint).toBe('sk_live_****4821');
    expect(out.name).toBe('DHL Express LK');
  });

  it('leaves the row intact for a super admin', () => {
    const out = redactForPrincipal('courier', courierRow, superAdmin);
    expect(out.apiKeyEnc).toBe('enc:abc');
  });

  it('hides platform margin from a seller staff principal', () => {
    const staff: Principal = {
      userId: 6n, type: 'SELLER_USER', roleSlugs: [SYSTEM_ROLES.SELLER_STAFF],
      sellerId: 14, branchIds: [3],
      grants: DEFAULT_ROLE_PERMISSIONS.seller_staff.map((p) => grant(p, 'BRANCH', 3)),
    };
    const out = redactForPrincipal('shipment', {
      id: 1, platformMarginMinor: 7500n, courierCostMinor: 35000n, status: 'IN_TRANSIT',
    }, staff);
    expect(out.platformMarginMinor).toBeUndefined();
    expect(out.courierCostMinor).toBeUndefined();
    expect(out.status).toBe('IN_TRANSIT');
  });
});

describe('role defaults match the permissions matrix in the specification', () => {
  it('never gives a non-super role a restricted permission by default', () => {
    for (const [role, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      if (role === SYSTEM_ROLES.SUPER_ADMIN) continue;
      for (const permission of permissions) {
        expect(RESTRICTED_PERMISSIONS.includes(permission), `${role} has ${permission}`).toBe(false);
      }
    }
  });

  it('gives seller staff create and read but not cancel', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.seller_staff).toContain('order.create');
    expect(DEFAULT_ROLE_PERMISSIONS.seller_staff).not.toContain('order.cancel');
  });

  it('gives limited admin manual status updates but not courier management', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.limited_admin).toContain('shipment.status.update');
    expect(DEFAULT_ROLE_PERMISSIONS.limited_admin).not.toContain('courier.manage');
  });

  it('gives limited admin settlement.run but never settlement.approve', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.limited_admin).toContain('settlement.run');
    expect(DEFAULT_ROLE_PERMISSIONS.limited_admin).not.toContain('settlement.approve');
  });
});

describe('effectiveGrants — per-user overrides', () => {
  const role = [grant('shipment.read', 'GLOBAL'), grant('report.view', 'GLOBAL'), grant('ticket.manage', 'SELLER', 7)];

  it('keeps the role as-is when there are no overrides', () => {
    expect(effectiveGrants(role, [])).toEqual(role);
  });

  it('DENY removes the permission in every scope the role gave it', () => {
    const out = effectiveGrants(role, [{ permission: 'ticket.manage', effect: 'DENY' }, { permission: 'report.view', effect: 'DENY' }]);
    expect(out.map((g) => g.permission)).toEqual(['shipment.read']);
  });

  it('ALLOW adds a GLOBAL grant, once', () => {
    const out = effectiveGrants(role, [{ permission: 'finance.view', effect: 'ALLOW' }, { permission: 'shipment.read', effect: 'ALLOW' }]);
    expect(out.filter((g) => g.permission === 'finance.view')).toEqual([grant('finance.view', 'GLOBAL')]);
    expect(out.filter((g) => g.permission === 'shipment.read')).toHaveLength(1);
  });

  it('never adds a restricted permission', () => {
    const restricted = RESTRICTED_PERMISSIONS[0]!;
    expect(effectiveGrants([], [{ permission: restricted, effect: 'ALLOW' }])).toEqual([]);
  });

  it('an added permission passes the route check; a removed one fails it', () => {
    const p: Principal = { userId: 9n, type: 'ADMIN', roleSlugs: ['support_agent'],
      grants: effectiveGrants(role, [{ permission: 'finance.view', effect: 'ALLOW' }, { permission: 'shipment.read', effect: 'DENY' }]) };
    expect(holdsPermission(p, 'finance.view').allowed).toBe(true);
    expect(holdsPermission(p, 'shipment.read').allowed).toBe(false);
  });
});
