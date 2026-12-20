import { describe, expect, it } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AdminSurfaceGuard, SellerSurfaceGuard } from './guards.js';
import { DEFAULT_ROLE_PERMISSIONS, SYSTEM_ROLES, type Permission } from '@avc/shared-types';
import { holdsPermission, type Principal } from '../modules/identity/authorization.js';

const ctx = (principal: Principal | undefined, method = 'GET', path = '/v1/seller/shipments') => ({
  switchToHttp: () => ({ getRequest: () => ({ principal, method, path, url: path }) }),
}) as never;

/** Stand-in for PrismaService: the seller guard only reads the seller's status. */
const prismaWith = (status: string | null) => ({
  seller: { findUnique: async () => (status ? { status, statusReason: status === 'SUSPENDED' ? 'COD dispute' : null } : null) },
}) as never;

const sellerOwner: Principal = {
  userId: 3n, type: 'SELLER_USER', roleSlugs: [SYSTEM_ROLES.SELLER_OWNER],
  sellerId: 14, branchIds: [3],
  grants: DEFAULT_ROLE_PERMISSIONS.seller_owner.map((p) => ({
    permission: p, scopeType: 'SELLER' as const, scopeId: 14,
  })),
};
const admin: Principal = {
  userId: 1n, type: 'ADMIN', roleSlugs: [SYSTEM_ROLES.SUPER_ADMIN], grants: [],
};
const customer: Principal = {
  userId: 5n, type: 'CUSTOMER', roleSlugs: [SYSTEM_ROLES.CUSTOMER], grants: [],
};

describe('API surface separation', () => {
  const adminGuard = new AdminSurfaceGuard();
  const sellerGuard = new SellerSurfaceGuard(prismaWith('APPROVED'));

  it('lets an admin through the admin surface', () => {
    expect(adminGuard.canActivate(ctx(admin))).toBe(true);
  });

  it('refuses a seller on the admin surface', () => {
    expect(() => adminGuard.canActivate(ctx(sellerOwner))).toThrow(ForbiddenException);
  });

  it('refuses a customer on the admin surface', () => {
    expect(() => adminGuard.canActivate(ctx(customer))).toThrow(ForbiddenException);
  });

  it('refuses an unauthenticated request', () => {
    expect(() => adminGuard.canActivate(ctx(undefined))).toThrow(UnauthorizedException);
  });

  it('refuses an admin on the seller surface', async () => {
    // An admin has no merchant context, so seller routes would have to guess
    // whose data to return.
    await expect(sellerGuard.canActivate(ctx(admin))).rejects.toThrow(ForbiddenException);
  });

  it('lets a seller through the seller surface', async () => {
    await expect(sellerGuard.canActivate(ctx(sellerOwner))).resolves.toBe(true);
    await expect(sellerGuard.canActivate(ctx(sellerOwner, 'POST', '/v1/seller/orders'))).resolves.toBe(true);
  });
});

describe('seller account status on the seller surface', () => {
  it('a pending seller can read and complete onboarding, but not book', async () => {
    const guard = new SellerSurfaceGuard(prismaWith('PENDING'));
    await expect(guard.canActivate(ctx(sellerOwner, 'GET', '/v1/seller/shipments'))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(sellerOwner, 'POST', '/v1/seller/documents'))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(sellerOwner, 'POST', '/v1/seller/orders'))).rejects.toMatchObject({
      response: { code: 'SELLER_NOT_ACTIVE', details: { status: 'PENDING' } },
    });
  });

  it('a suspended seller sees the reason in the refusal', async () => {
    const guard = new SellerSurfaceGuard(prismaWith('SUSPENDED'));
    await expect(guard.canActivate(ctx(sellerOwner, 'POST', '/v1/seller/pickups'))).rejects.toMatchObject({
      response: { code: 'SELLER_NOT_ACTIVE', details: { status: 'SUSPENDED', reason: 'COD dispute' } },
    });
  });

  it('a seller whose row has vanished is treated as closed', async () => {
    const guard = new SellerSurfaceGuard(prismaWith(null));
    await expect(guard.canActivate(ctx(sellerOwner, 'POST', '/v1/seller/documents'))).rejects.toThrow(ForbiddenException);
    await expect(guard.canActivate(ctx(sellerOwner, 'GET', '/v1/seller/profile'))).resolves.toBe(true);
  });
});

describe('why the surface guard is necessary', () => {
  /**
   * The permissions below are deliberately shared between surfaces: a seller
   * owner holds them over their own data. Every one of them also satisfies an
   * admin route's permission check, so permissions alone cannot separate the
   * surfaces — which is exactly the leak this guard closes.
   */
  const SHARED: Permission[] = [
    'report.view', 'shipment.read', 'cod.read', 'pricing.view',
    'return.read', 'branch.manage', 'staff.manage', 'pickup.manage',
    'settlement.read', 'order.read', 'label.print',
  ];

  it('confirms a seller really does hold the permissions admin routes ask for', () => {
    const held = SHARED.filter((p) => holdsPermission(sellerOwner, p).allowed);
    expect(held.length).toBeGreaterThan(6);
  });

  it('so permission checks alone would admit a seller to admin routes', () => {
    for (const permission of SHARED) {
      if (!holdsPermission(sellerOwner, permission).allowed) continue;
      // Permission passes...
      expect(holdsPermission(sellerOwner, permission).allowed).toBe(true);
      // ...and only the surface guard stops them.
      expect(() => new AdminSurfaceGuard().canActivate(ctx(sellerOwner))).toThrow(ForbiddenException);
    }
  });

  it('names the surface in the error so the caller knows where to go instead', () => {
    try {
      new AdminSurfaceGuard().canActivate(ctx(sellerOwner));
      expect.unreachable('should have thrown');
    } catch (e) {
      const body = (e as ForbiddenException).getResponse() as { code: string; message: string };
      expect(body.code).toBe('NOT_ADMIN_SURFACE');
      expect(body.message).toMatch(/seller endpoints/);
    }
  });
});
