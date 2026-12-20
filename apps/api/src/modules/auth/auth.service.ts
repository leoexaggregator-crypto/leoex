import {
  BadRequestException, Injectable, Logger, UnauthorizedException, ForbiddenException, ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'node:crypto';
import type { Permission } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { hashPassword, needsRehash, verifyPassword } from '../identity/password.js';
import { effectiveGrants } from '../identity/authorization.js';
import { canonicalPhone, phoneVariants } from '../../common/phone.js';
import { decryptSecret, encryptSecret } from '../../common/vault.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../../common/totp.js';
import { qrToSvg } from '../labels/qr.js';
import { readMaintenance } from '../../common/maintenance.js';

export interface LoginContext {
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly deviceId: string | null;
  readonly app: string | null;
}

export interface TokenPair {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_in: number;
  readonly token_type: 'Bearer';
}

// A refresh token lives a year and is rotated on every use, so a phone that
// opens the app at least once a year is never asked to sign in again; signing
// out, a password reset or an admin revoke are the only things that end it.
const REFRESH_TTL_MS = Number(process.env.JWT_REFRESH_TTL ?? 31_536_000) * 1000;
/** A real hash of a throwaway password, so an unknown identifier costs the same scrypt work as a wrong password. */
let dummyHash: string | null = null;
const DUMMY_HASH = async (): Promise<string> => (dummyHash ??= await hashPassword(`dummy-${Math.random()}`));
const ACCESS_TTL_S = Number(process.env.JWT_ACCESS_TTL ?? 900);
const MAX_FAILED_LOGINS = 8;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
// Beyond this many failures for one identifier from anywhere, every further
// attempt is slowed rather than blocked — a distributed guesser is throttled
// without handing anyone a way to lock a known email out of its own account.
const SOFT_CAP_FAILED_LOGINS = 20;
const SOFT_CAP_DELAY_MS = 2_000;
// Wrong authenticator codes allowed per account per lockout window, from anywhere.
const MAX_WRONG_CODES = 5;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  async login(identifier: string, password: string, ctx: LoginContext, otp?: string): Promise<TokenPair> {
    const trimmed = identifier.trim().toLowerCase();
    // One phone typed as `077 123 4567`, `077-123-4567` or `+94771234567`
    // reaches the same account, so it must also share one lockout count —
    // otherwise each spelling is a fresh set of guesses.
    const normalised = trimmed.includes('@') ? trimmed : canonicalPhone(trimmed) ?? trimmed;

    // Progressive lockout is keyed on the identifier, not the user row, so
    // probing for which accounts exist gains an attacker nothing — and on the
    // caller's address as well, so nobody can lock a known email out of its
    // account from elsewhere. A request with no address (not possible behind
    // nginx, but fail closed) counts against the identifier alone.
    const since = new Date(Date.now() - LOCKOUT_WINDOW_MS);
    const [recentFailures, anywhereFailures] = await Promise.all([
      this.prisma.loginActivity.count({
        where: { identifier: normalised, result: 'FAILURE', at: { gte: since }, ...(ctx.ip ? { ip: ctx.ip } : {}) },
      }),
      this.prisma.loginActivity.count({
        where: { identifier: normalised, result: 'FAILURE', at: { gte: since } },
      }),
    ]);
    if (recentFailures >= MAX_FAILED_LOGINS) {
      await this.record(null, normalised, 'BLOCKED', 'Too many attempts', ctx);
      throw new ForbiddenException({
        code: 'ACCOUNT_LOCKED',
        message: 'Too many failed attempts. Try again in 15 minutes.',
      });
    }
    if (anywhereFailures >= SOFT_CAP_FAILED_LOGINS) {
      await new Promise((resolve) => setTimeout(resolve, SOFT_CAP_DELAY_MS));
    }

    const user = await this.prisma.user.findFirst({
      where: { companyId: 1, OR: [{ email: normalised }, { phone: { in: phoneVariants(identifier) } }] },
    });

    // The same message and roughly the same work for an unknown user and a
    // wrong password: anything else is an account-enumeration oracle.
    if (!user?.passwordHash) {
      // Burn the same scrypt cost as a real check so response time does not
      // reveal whether the identifier exists.
      await verifyPassword(password, await DUMMY_HASH()).catch(() => false);
      await this.record(null, normalised, 'FAILURE', 'No such user', ctx);
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' });
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      await this.record(user.id, normalised, 'FAILURE', 'Wrong password', ctx);
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' });
    }
    if (user.status !== 'ACTIVE') {
      await this.record(user.id, normalised, 'FAILURE', `Status ${user.status}`, ctx);
      throw new ForbiddenException({
        code: 'ACCOUNT_INACTIVE',
        message: `This account is ${user.status.toLowerCase()}`,
      });
    }
    if (user.type !== 'ADMIN') {
      const maintenance = await readMaintenance(this.prisma);
      if (maintenance.enabled) {
        await this.record(user.id, normalised, 'BLOCKED', 'Maintenance mode', ctx);
        throw new ServiceUnavailableException({ code: 'MAINTENANCE', message: maintenance.message });
      }
    }

    // Transparent upgrade when the cost factor has been raised since signup.
    if (needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(password) },
      });
      this.logger.log(`Rehashed password for user ${user.id} at the current cost factor`);
    }

    // Staff with an authenticator set up give its code as well. The password
    // was right, so a missing code is a prompt, not a failure; a wrong code is
    // a failure and counts toward the lockout like a wrong password.
    let mfaVerified = false;
    if (user.type === 'ADMIN' && user.mfaEnabled) {
      if (!otp) {
        await this.record(user.id, normalised, 'CHALLENGE', 'Authenticator code needed', ctx);
        throw new UnauthorizedException({ code: 'MFA_REQUIRED', message: 'Enter the 6-digit code from your authenticator app' });
      }
      // Counted per account across every address and spelling: the password
      // is already known here, so the six digits are all that is left to guess.
      const wrongCodes = await this.prisma.loginActivity.count({
        where: { userId: user.id, result: 'FAILURE', reason: 'Wrong authenticator code', at: { gte: since } },
      });
      if (wrongCodes >= MAX_WRONG_CODES) {
        await this.record(user.id, normalised, 'BLOCKED', 'Too many wrong authenticator codes', ctx);
        this.logger.warn(`Authenticator code lockout for user ${user.id} — the password is right, the code keeps failing`);
        throw new ForbiddenException({ code: 'ACCOUNT_LOCKED', message: 'Too many wrong codes. Try again in 15 minutes.' });
      }
      if (!(await this.acceptCode(user.id, user.mfaSecretEnc, user.mfaLastStep, otp))) {
        await this.record(user.id, normalised, 'FAILURE', 'Wrong authenticator code', ctx);
        throw new UnauthorizedException({ code: 'MFA_INVALID', message: 'That code is not right — use the current code from your authenticator app' });
      }
      mfaVerified = true;
    }

    await this.record(user.id, normalised, 'SUCCESS', null, ctx);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return this.issue(user.id, randomUUID(), ctx, mfaVerified);
  }

  /**
   * Checks a code and burns its time-step, so the same code cannot log in
   * twice. The step is claimed with a conditional write: two logins racing
   * with one code cannot both win.
   */
  private async acceptCode(userId: bigint, secretEnc: string | null, lastStep: bigint | null, code: string): Promise<boolean> {
    if (!secretEnc) return false;
    const step = verifyTotp(decryptSecret(secretEnc), code, { lastStep });
    if (step == null) return false;
    const claimed = await this.prisma.user.updateMany({
      where: { id: userId, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }] },
      data: { mfaLastStep: BigInt(step) },
    });
    return claimed.count === 1;
  }

  // ── Authenticator app (staff) ─────────────────────────────────────────

  async mfaStatus(userId: bigint) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { type: true, mfaEnabled: true, mfaRequired: true } });
    return { enabled: u.mfaEnabled, required: u.type === 'ADMIN' && u.mfaRequired };
  }

  /**
   * Starts setting up the authenticator: a fresh secret, held (encrypted) but
   * not switched on until a code from it is confirmed. Refused once it is on —
   * replacing a working authenticator goes through a reset, so a stolen
   * session cannot quietly move the second step to the thief's phone.
   */
  async mfaSetup(userId: bigint) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { type: true, mfaEnabled: true, email: true, name: true } });
    if (u.type !== 'ADMIN') throw new ForbiddenException({ code: 'NOT_STAFF', message: 'The authenticator step is for staff logins' });
    if (u.mfaEnabled) throw new BadRequestException({ code: 'MFA_ALREADY_ON', message: 'Your authenticator is already set up. Ask a Super Admin to reset it if you changed phone.' });
    const secret = newTotpSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaSecretEnc: encryptSecret(secret), mfaLastStep: null } });
    const url = otpauthUrl(secret, u.email ?? u.name);
    return { secret, otpauth_url: url, qr_svg: qrToSvg(url, { errorCorrection: 'M' }) };
  }

  /** Confirms the first code: switches the step on and counts this session as verified. */
  async mfaEnable(userId: bigint, familyId: string | null, code: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { mfaEnabled: true, mfaSecretEnc: true, mfaLastStep: true } });
    if (u.mfaEnabled) return { enabled: true };
    if (!u.mfaSecretEnc) throw new BadRequestException({ code: 'MFA_NOT_STARTED', message: 'Start the setup first' });
    if (!(await this.acceptCode(userId, u.mfaSecretEnc, u.mfaLastStep, code))) {
      throw new BadRequestException({ code: 'MFA_INVALID', message: 'That code is not right. Check the phone clock is automatic and try the current code.' });
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { mfaEnabled: true } }),
      ...(familyId ? [this.prisma.session.updateMany({ where: { familyId, userId, revokedAt: null }, data: { mfaVerified: true } })] : []),
      this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: userId, actorRole: 'self', entityType: 'User', entityId: userId.toString(), action: 'mfa.enabled', isSensitive: true } }),
    ]);
    return { enabled: true };
  }

  /**
   * Refresh with rotation and reuse detection.
   *
   * Presenting a refresh token that has already been rotated means the token
   * leaked — the legitimate client would hold the newer one. The entire session
   * family is revoked rather than just that token, because the attacker may
   * already hold a valid successor.
   */
  async refresh(refreshToken: string, ctx: LoginContext): Promise<TokenPair> {
    const hash = sha256(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: hash },
      include: { user: true },
    });

    if (!session) {
      throw new UnauthorizedException({ code: 'INVALID_REFRESH', message: 'Session expired — sign in again' });
    }

    if (session.revokedAt) {
      const revoked = await this.prisma.session.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'REFRESH_TOKEN_REUSE' },
      });
      this.logger.warn(
        `Refresh token reuse on family ${session.familyId} — revoked ${revoked.count} live session(s)`,
      );
      throw new UnauthorizedException({
        code: 'REFRESH_REUSE_DETECTED',
        message: 'This session was ended for security reasons. Please sign in again.',
      });
    }

    if (session.expiresAt <= new Date()) {
      throw new UnauthorizedException({ code: 'REFRESH_EXPIRED', message: 'Session expired — sign in again' });
    }
    if (session.user.status !== 'ACTIVE') {
      throw new ForbiddenException({ code: 'ACCOUNT_INACTIVE', message: 'This account is no longer active' });
    }
    if (session.user.type !== 'ADMIN') {
      const maintenance = await readMaintenance(this.prisma);
      if (maintenance.enabled) throw new ServiceUnavailableException({ code: 'MAINTENANCE', message: maintenance.message });
    }

    // The successor is issued first, then the predecessor is retired with a
    // conditional update. Two callers presenting the same token at once (a
    // retry, or a thief racing the owner) cannot both win: the loser's update
    // matches nothing, its freshly issued session is revoked again, and the
    // whole family is ended as a reuse — exactly as a late replay would be.
    // The family keeps the second step it passed at login.
    const pair = await this.issue(session.userId, session.familyId, ctx, session.mfaVerified);
    const retired = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'ROTATED' },
    });
    if (retired.count === 0) {
      const revoked = await this.prisma.session.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'REFRESH_TOKEN_REUSE' },
      });
      this.logger.warn(`Concurrent refresh on family ${session.familyId} — revoked ${revoked.count} live session(s)`);
      throw new UnauthorizedException({ code: 'REFRESH_REUSE_DETECTED', message: 'This session was ended for security reasons. Please sign in again.' });
    }
    return pair;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { refreshTokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'LOGOUT' },
    });
  }

  async logoutAll(userId: bigint): Promise<number> {
    const result = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'LOGOUT_ALL' },
    });
    return result.count;
  }

  /** Tokens for an account that has just verified its phone with a one-time code — recorded like a login. */
  async loginVerified(userId: bigint, ctx: LoginContext): Promise<TokenPair> {
    await this.record(userId, `user:${userId}`, 'SUCCESS', 'otp_verified', ctx);
    await this.prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    return this.issue(userId, randomUUID(), ctx);
  }

  private async issue(userId: bigint, familyId: string, ctx: LoginContext, mfaVerified = false): Promise<TokenPair> {
    const roles = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: true },
    });

    const branchStaff = await this.prisma.branchStaff.findMany({
      where: { userId, isActive: true },
      include: { branch: { select: { id: true, sellerId: true } } },
    });

    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    const payload = {
      sub: userId.toString(),
      type: user.type,
      roles: roles.map((r) => r.role.slug),
      sellerId: branchStaff[0]?.branch.sellerId ?? null,
      branchIds: branchStaff.map((b) => b.branch.id),
      sid: familyId,
    };

    const accessToken = await this.jwt.signAsync(payload, { expiresIn: ACCESS_TTL_S });
    const refreshToken = `${familyId}.${randomUUID()}.${randomUUID()}`;

    await this.prisma.session.create({
      data: {
        userId,
        // Only the hash is stored: a database leak alone does not yield usable
        // refresh tokens.
        refreshTokenHash: sha256(refreshToken),
        familyId,
        deviceId: ctx.deviceId,
        app: ctx.app,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        mfaVerified,
      },
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: ACCESS_TTL_S,
      token_type: 'Bearer',
    };
  }

  async permissionsFor(userId: bigint): Promise<Permission[]> {
    const [roles, overrides] = await Promise.all([
      this.prisma.userRole.findMany({
        where: { userId },
        include: { role: { include: { permissions: { include: { permission: true } } } } },
      }),
      this.prisma.userPermission.findMany({ where: { userId }, select: { effect: true, permission: { select: { slug: true } } } }),
    ]);
    // Same arithmetic as the guard, so the menu shows exactly what will work.
    const grants = effectiveGrants(
      roles.flatMap((r) => r.role.permissions.map((p) => ({ permission: p.permission.slug as Permission, scopeType: r.scopeType, scopeId: r.scopeId }))),
      overrides.map((o) => ({ permission: o.permission.slug as Permission, effect: o.effect })),
    );
    return [...new Set(grants.map((g) => g.permission))];
  }

  private async record(
    userId: bigint | null, identifier: string, result: string,
    reason: string | null, ctx: LoginContext,
  ): Promise<void> {
    await this.prisma.loginActivity.create({
      data: { userId, identifier, result, reason, ip: ctx.ip, userAgent: ctx.userAgent },
    });
  }
}
