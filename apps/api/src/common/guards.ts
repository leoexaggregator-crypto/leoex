import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Permission } from '@avc/shared-types';
import { effectiveGrants, holdsPermission, type Principal } from '../modules/identity/authorization.js';
import { PERMISSION_KEY, PUBLIC_KEY } from './decorators.js';
import { PrismaService } from './prisma.service.js';
import { sellerAccess } from './seller-access.js';

interface AccessTokenPayload {
  readonly sub: string;
  readonly type: Principal['type'];
  readonly roles: string[];
  readonly sellerId?: number | null;
  readonly branchIds?: number[];
  readonly sid: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string>;
      principal?: Principal;
    }>();

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException({ code: 'NO_TOKEN', message: 'Authentication required' });
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(header.slice(7));
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: 'Session expired — sign in again' });
    }

    // Grants are loaded per request rather than embedded in the token. A
    // permission revoked at 10:00 must stop working at 10:00, not fifteen
    // minutes later when the access token happens to expire. The same round
    // trip fetches account status and whether the session family the token
    // was issued under still has a live member, so sign-out-everywhere, a
    // password reset or an admin revoke end the access token immediately too.
    const user = await this.prisma.user.findUnique({
      where: { id: BigInt(payload.sub) },
      select: {
        status: true, mfaEnabled: true, mfaRequired: true,
        roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
        permissionOverrides: { select: { effect: true, permission: { select: { slug: true } } } },
        sessions: {
          where: { familyId: payload.sid ?? '', revokedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true, mfaVerified: true },
          take: 1,
        },
      },
    });
    if (!user || user.sessions.length === 0) {
      throw new UnauthorizedException({ code: 'SESSION_REVOKED', message: 'Session ended — sign in again' });
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException({ code: 'ACCOUNT_INACTIVE', message: 'This account is no longer active' });
    }
    const userRoles = user.roles;

    // The roles' grants, then this person's own exceptions on top — so a
    // permission taken from one user stops working on their next request.
    const grants = effectiveGrants(
      userRoles.flatMap((ur) =>
        ur.role.permissions.map((rp) => ({
          permission: rp.permission.slug as Permission,
          scopeType: ur.scopeType,
          scopeId: ur.scopeId,
        })),
      ),
      user.permissionOverrides.map((o) => ({ permission: o.permission.slug as Permission, effect: o.effect })),
    );

    request.principal = {
      userId: BigInt(payload.sub),
      type: payload.type,
      roleSlugs: userRoles.map((ur) => ur.role.slug),
      grants,
      sellerId: payload.sellerId ?? null,
      branchIds: payload.branchIds ?? [],
      sessionFamily: payload.sid ?? null,
      mfa: { enabled: user.mfaEnabled, verified: user.sessions[0]!.mfaVerified, required: user.mfaRequired },
    };
    return true;
  }
}

/**
 * Surface guard.
 *
 * The API is divided into audience surfaces — /v1/admin, /v1/seller,
 * /v1/customer — and a principal belongs to exactly one of them. This enforces
 * that separation as a single check rather than leaving it to each route's
 * permission.
 *
 * It exists because permission names are deliberately shared across surfaces: a
 * seller owner legitimately holds `report.view`, `shipment.read` and `cod.read`
 * — for their own data. Without this guard those same permissions satisfy the
 * admin routes, which return platform-wide data with no seller scoping, and a
 * merchant can read every other merchant's shipments and the whole ledger.
 * Relying on each admin route choosing an admin-only permission is one
 * forgotten decorator away from that leak.
 */
@Injectable()
export class AdminSurfaceGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ principal?: Principal }>();
    if (!request.principal) {
      throw new UnauthorizedException({ code: 'NO_PRINCIPAL', message: 'Authentication required' });
    }
    if (request.principal.type !== 'ADMIN') {
      throw new ForbiddenException({
        code: 'NOT_ADMIN_SURFACE',
        message: 'This endpoint is for platform staff. Use the seller endpoints for your own data.',
      });
    }
    // Every staff login needs the authenticator step: a password alone — leaked,
    // guessed or phished — must not open the money screens. Setting it up
    // happens under /v1/auth/mfa, which this guard does not cover.
    // A Super Admin can switch the requirement off for one person
    // (users.mfaRequired); an authenticator that is set up is always asked for.
    const mfa = request.principal.mfa;
    if (mfa && mfa.required && !mfa.enabled) {
      throw new ForbiddenException({ code: 'MFA_ENROLMENT_REQUIRED', message: 'Set up your authenticator app to continue' });
    }
    if (mfa && mfa.enabled && !mfa.verified) {
      throw new ForbiddenException({ code: 'MFA_REQUIRED', message: 'Sign in again with your authenticator code' });
    }
    return true;
  }
}

@Injectable()
export class SellerSurfaceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ principal?: Principal; method: string; path?: string; url: string }>();
    if (!request.principal) {
      throw new UnauthorizedException({ code: 'NO_PRINCIPAL', message: 'Authentication required' });
    }
    if (request.principal.type !== 'SELLER_USER') {
      throw new ForbiddenException({
        code: 'NOT_SELLER_SURFACE',
        message: 'This endpoint requires a seller account',
      });
    }

    // Account status is enforced here, once, rather than in each handler. A
    // seller who is pending, rejected or suspended keeps read access and the
    // onboarding endpoints (so they can fix what is blocking them) and loses
    // everything that would move a parcel or money.
    // A seller login with no seller behind it (staff row disabled, or an
    // orphaned grant) must not slip past the status gate.
    if (request.principal.sellerId == null) {
      throw new ForbiddenException({ code: 'SELLER_NOT_ACTIVE', message: 'This login is not attached to an active seller branch. Ask the account owner to re-enable it.' });
    }
    {
      const seller = await this.prisma.seller.findUnique({
        where: { id: request.principal.sellerId },
        select: { status: true, statusReason: true },
      });
      const path = request.path ?? request.url.split('?')[0] ?? '';
      const decision = sellerAccess(seller?.status ?? 'DISABLED', request.method, path);
      if (!decision.allowed) {
        throw new ForbiddenException({
          code: 'SELLER_NOT_ACTIVE',
          message: decision.message,
          details: { status: seller?.status ?? 'DISABLED', reason: seller?.statusReason ?? null },
        });
      }
    }
    return true;
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission>(PERMISSION_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    if (!required) return true;

    const request = context.switchToHttp().getRequest<{ principal?: Principal }>();
    if (!request.principal) {
      throw new UnauthorizedException({ code: 'NO_PRINCIPAL', message: 'Authentication required' });
    }

    // Possession only. Row-level scope is enforced by the query filter and by
    // explicit object checks — asking the row-level `authorize()` here, with no
    // record to compare against, would fail closed for every scoped principal.
    const decision = holdsPermission(request.principal, required);
    if (!decision.allowed) {
      throw new ForbiddenException({ code: decision.code, message: decision.reason });
    }
    return true;
  }
}

/** /v1/customer — a signed-in customer (type CUSTOMER) and nobody else. */
@Injectable()
export class CustomerSurfaceGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ principal?: Principal }>();
    if (!request.principal) {
      throw new UnauthorizedException({ code: 'NO_PRINCIPAL', message: 'Authentication required' });
    }
    if (request.principal.type !== 'CUSTOMER') {
      throw new ForbiddenException({ code: 'NOT_CUSTOMER_SURFACE', message: 'This endpoint is for customer accounts' });
    }
    return true;
  }
}
