import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpStatus, NotFoundException,
  Param, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Length, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser, Public } from '../../common/decorators.js';
import { AuthGuard, CustomerSurfaceGuard } from '../../common/guards.js';
import { canonicalPhone, isSriLankanMobile, phoneVariants } from '../../common/phone.js';
import { PrismaService } from '../../common/prisma.service.js';
import { AuthService, type LoginContext } from '../auth/auth.service.js';
import type { Principal } from '../identity/authorization.js';
import { CUSTOMER_POLICY, checkPolicy, generateOtp, hashOtp, hashPassword, verifyOtp, verifyPassword } from '../identity/password.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { TRACK_SELECT, buildTrackPayloads } from '../tracking/tracking.controller.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';

class RegisterDto {
  @IsString() @IsNotEmpty() @MaxLength(80) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(20) phone!: string;
  @IsString() @MinLength(6) @MaxLength(200) password!: string;
  /** App language chosen at sign-up — en, si or ta. Stored on the account so every device follows it. */
  @IsOptional() @IsIn(['en', 'si', 'ta']) locale?: string;
}
class PhoneDto {
  @IsString() @IsNotEmpty() @MaxLength(20) phone!: string;
}
class VerifyDto {
  @IsString() @IsNotEmpty() @MaxLength(20) phone!: string;
  @IsString() @Length(6, 6) code!: string;
}
class ProfileDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsEmail() @MaxLength(120) email?: string;
  @IsOptional() @IsIn(['en', 'si', 'ta']) locale?: string;
}
class PasswordDto {
  @IsString() @IsNotEmpty() current!: string;
  @IsString() @MinLength(6) @MaxLength(200) next!: string;
}
class DeleteAccountDto {
  @IsString() @IsNotEmpty() @MaxLength(200) password!: string;
}

const PURPOSE = 'customer_verify';
const TTL_MS = 10 * 60_000;
const MAX_CODES_PER_WINDOW = 3;
const WINDOW_MS = 15 * 60_000;

const contextOf = (req: Request): LoginContext => ({
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent'] ?? null,
  deviceId: (req.headers['x-device-id'] as string) ?? null,
  app: (req.headers['x-app'] as string) ?? 'customer',
});

const validPhone = (raw: string): string => {
  const phone = canonicalPhone(raw);
  if (!phone || !isSriLankanMobile(phone)) {
    throw new BadRequestException({ code: 'INVALID_PHONE', message: 'Enter a Sri Lankan mobile number, e.g. 0771234567' });
  }
  return phone;
};

/**
 * Customer sign-up: name, mobile number, password, then a 6-digit SMS code.
 *
 * The account is created immediately in PENDING and becomes ACTIVE once the
 * code is entered, so a wrong or made-up number can never sign in — and the
 * number is what joins the account to the parcels sellers addressed to it, so
 * it has to be real. Sign-in, refresh and logout reuse `/v1/auth/*`; forgotten
 * passwords reuse `/v1/auth/password/*` (also an SMS code).
 */
@Controller('v1/customer/auth')
export class CustomerAuthController {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly notifications: NotificationsService) {}

  private pepper(): string {
    return process.env.OTP_PEPPER ?? process.env.JWT_ACCESS_SECRET ?? 'change-me-otp';
  }

  private async pendingUser(phone: string) {
    const user = await this.prisma.user.findFirst({ where: { companyId: 1, type: 'CUSTOMER', phone: { in: phoneVariants(phone) }, deletedAt: null } });
    // One answer for "never signed up" and "already verified": the caller
    // learns only that there is no sign-up waiting for a code.
    if (!user || user.status === 'ACTIVE') throw new BadRequestException({ code: 'NOT_PENDING', message: 'No sign-up is waiting for a code on this number. Create an account, or sign in if you already have one.' });
    return user;
  }

  /** Issues one live code for the account and texts it. Old codes die when a new one is sent. */
  private async sendCode(user: { id: bigint; phone: string | null }, ip: string | null) {
    const target = `user:${user.id}`;
    // A code row carries the address of the request that chose the sign-up's
    // password (register), never of a resend — verify compares against it.
    // `ip` here is that address; resend passes the one already on file.
    const recent = await this.prisma.otpCode.count({ where: { target, purpose: PURPOSE, createdAt: { gt: new Date(Date.now() - WINDOW_MS) } } });
    if (recent >= MAX_CODES_PER_WINDOW) {
      throw new BadRequestException({ code: 'TOO_MANY_CODES', message: 'Too many codes requested. Wait 15 minutes and try again, or chat with support.' });
    }
    await this.prisma.otpCode.updateMany({ where: { target, purpose: PURPOSE, consumedAt: null }, data: { consumedAt: new Date() } });
    const code = generateOtp(6);
    await this.prisma.otpCode.create({
      data: { target, channel: 'SMS', purpose: PURPOSE, codeHash: hashOtp(code, this.pepper()), maxAttempts: 5, expiresAt: new Date(Date.now() + TTL_MS), ip },
    });
    const result = await this.notifications.sms(user.phone!, `LEOEX: Your verification code is ${code}. It expires in 10 minutes. Do not share it with anyone.`, { event: 'security.customer_verify_otp', userId: user.id, force: true });
    return { pending: true, sent: result.ok, hint: `••••${user.phone!.slice(-4)}`, expires_in: TTL_MS / 1000, error: result.ok ? null : 'We could not send the SMS right now. Try "Resend code" in a minute, or chat with support.' };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  @HttpCode(HttpStatus.OK)
  async register(@Body() dto: RegisterDto, @Req() req: Request) {
    const phone = validPhone(dto.phone);
    const policy = checkPolicy(dto.password, CUSTOMER_POLICY);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });

    const name = dto.name.trim();
    const passwordHash = await hashPassword(dto.password);
    const existing = await this.prisma.user.findFirst({ where: { companyId: 1, phone: { in: phoneVariants(phone) }, deletedAt: null } });
    let user;
    if (existing) {
      // An existing account (customer, seller or staff) is told by SMS, not
      // the caller: the owner of the number learns someone tried, and a
      // stranger learns nothing about who holds it.
      if (existing.type !== 'CUSTOMER' || existing.status === 'ACTIVE') {
        // Once a day at most: otherwise this route texts any account holder
        // as often as a stranger cares to call it.
        const warned = await this.prisma.notification.count({ where: { event: 'security.signup_existing', userId: existing.id, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
        if (warned === 0) void this.notifications.sms(existing.phone ?? phone, 'LEOEX: This number already has a LEOEX login. Sign in instead, or use "Forgot password". If this was not you, ignore this message.', { event: 'security.signup_existing', userId: existing.id, force: true }).catch(() => undefined);
        return { pending: true, sent: true, hint: `••••${phone.slice(-4)}`, expires_in: TTL_MS / 1000, error: null };
      }
      // Started before but never entered the code: take the newest details and send a fresh one.
      user = await this.prisma.user.update({ where: { id: existing.id }, data: { name, passwordHash, locale: dto.locale ?? existing.locale } });
    } else {
      user = await this.prisma.user.create({ data: { companyId: 1, type: 'CUSTOMER', status: 'PENDING', name, phone, passwordHash, locale: dto.locale ?? 'en' } });
    }
    return this.sendCode(user, contextOf(req).ip);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('resend')
  @HttpCode(HttpStatus.OK)
  async resend(@Body() dto: PhoneDto, @Req() req: Request) {
    const user = await this.pendingUser(validPhone(dto.phone));
    const last = await this.prisma.otpCode.findFirst({ where: { target: `user:${user.id}`, purpose: PURPOSE }, orderBy: { createdAt: 'desc' }, select: { ip: true } });
    return this.sendCode(user, last ? last.ip : contextOf(req).ip);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  async verify(@Body() dto: VerifyDto, @Req() req: Request) {
    const phone = validPhone(dto.phone);
    const user = await this.pendingUser(phone);
    const target = `user:${user.id}`;
    const otp = await this.prisma.otpCode.findFirst({ where: { target, purpose: PURPOSE }, orderBy: { createdAt: 'desc' } });
    if (!otp) throw new BadRequestException({ code: 'OTP_MISSING', message: 'No code has been sent to this number yet — tap "Resend code".' });
    // Spend the attempt first (conditionally) so parallel guesses cannot all
    // run under the cap.
    const spent = await this.prisma.otpCode.updateMany({ where: { id: otp.id, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: otp.maxAttempts } }, data: { attempts: { increment: 1 } } });
    if (spent.count === 0) throw new BadRequestException({ code: 'OTP_LOCKED', message: 'This code has expired or had too many attempts — tap "Resend code".' });
    const verdict = verifyOtp(otp, dto.code.trim(), this.pepper(), new Date());
    if (!verdict.ok) throw new BadRequestException({ code: `OTP_${verdict.reason}`, message: verdict.message });

    // Anyone can re-register a number that is still waiting for its code, and
    // the newest password wins — so a stranger could set the password and let
    // the real owner type in the code that arrives. The password is kept only
    // when the code comes back from the address that chose it; otherwise the
    // owner is signed in with no password and sets one with "Forgot password".
    const verifyIp = contextOf(req).ip;
    const keepPassword = !otp.ip || !verifyIp || otp.ip === verifyIp;
    const variants = phoneVariants(phone);
    await this.prisma.$transaction(async (tx) => {
      await tx.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } });
      await tx.user.update({ where: { id: user.id }, data: { status: 'ACTIVE', phone, ...(keepPassword ? {} : { passwordHash: null }) } });
      // Sellers created a recipient row for this number the first time they sent
      // a parcel to it. Claim the busiest one so its history belongs to the account.
      const rows = await tx.recipient.findMany({
        where: { companyId: 1, phone: { in: variants }, userId: null },
        select: { id: true, name: true, _count: { select: { orders: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const claim = [...rows].sort((a, b) => b._count.orders - a._count.orders)[0];
      const already = await tx.recipient.findUnique({ where: { userId: user.id }, select: { id: true } });
      if (!already) {
        if (claim) await tx.recipient.update({ where: { id: claim.id }, data: { userId: user.id, isRegistered: true, name: claim.name ?? user.name, locale: user.locale } });
        else await tx.recipient.create({ data: { companyId: 1, phone, name: user.name, isRegistered: true, userId: user.id, locale: user.locale } });
      }
      await tx.auditLog.create({
        data: { companyId: 1, actorUserId: user.id, actorRole: 'self', entityType: 'User', entityId: user.id.toString(), action: 'customer.registered', newValue: { phone: `••••${phone.slice(-4)}`, via: 'sms_otp', claimed: claim?.id.toString() ?? null, passwordKept: keepPassword }, isSensitive: false },
      });
    });
    const tokens = await this.auth.loginVerified(user.id, contextOf(req));
    return keepPassword ? tokens : { ...tokens, password_needed: true };
  }
}

/** Everything a signed-in customer can see: their own profile and every parcel addressed to their number. */
@Controller('v1/customer')
@UseGuards(AuthGuard, CustomerSurfaceGuard)
export class CustomerController {
  constructor(private readonly prisma: PrismaService, private readonly tracking: TrackingNumberService) {}

  private async user(principal: Principal) {
    const user = await this.prisma.user.findFirst({ where: { id: BigInt(principal.userId), type: 'CUSTOMER', deletedAt: null } });
    if (!user?.phone) throw new NotFoundException({ code: 'NO_ACCOUNT', message: 'Customer account not found' });
    return user;
  }

  /** Shipments addressed to this number — matched on the recipient phone in every shape sellers type it. */
  private ownership(phone: string) {
    const variants = phoneVariants(phone);
    return { OR: [{ order: { recipient: { phone: { in: variants } } } }, { destAddress: { contactPhone: { in: variants } } }] };
  }

  @Get('me')
  async me(@CurrentUser() principal: Principal) {
    const user = await this.user(principal);
    const [recipient, parcels] = await Promise.all([
      this.prisma.recipient.findUnique({ where: { userId: user.id }, select: { id: true, email: true } }),
      this.prisma.shipment.count({ where: { companyId: 1, ...this.ownership(user.phone!) } }),
    ]);
    return { user_id: user.id.toString(), recipient_id: recipient?.id.toString() ?? null, name: user.name, phone: user.phone, email: user.email ?? recipient?.email ?? null, locale: user.locale, parcels, since: user.createdAt, last_login_at: user.lastLoginAt };
  }

  @Patch('me')
  async update(@CurrentUser() principal: Principal, @Body() dto: ProfileDto) {
    const user = await this.user(principal);
    const data: { name?: string; email?: string | null; locale?: string } = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.locale !== undefined) data.locale = dto.locale;
    if (dto.email !== undefined) data.email = dto.email.trim().toLowerCase() || null;
    if (data.email) {
      const clash = await this.prisma.user.findFirst({ where: { companyId: 1, email: data.email, id: { not: user.id } }, select: { id: true } });
      if (clash) throw new ConflictException({ code: 'EMAIL_IN_USE', message: 'That email is already used by another login' });
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data }),
      this.prisma.recipient.updateMany({ where: { userId: user.id }, data: { ...(data.name ? { name: data.name } : {}), ...(dto.email !== undefined ? { email: data.email } : {}), ...(data.locale ? { locale: data.locale } : {}) } }),
    ]);
    return this.me(principal);
  }

  @Post('password')
  @HttpCode(HttpStatus.OK)
  async password(@CurrentUser() principal: Principal, @Body() dto: PasswordDto) {
    const user = await this.user(principal);
    if (!user.passwordHash || !(await verifyPassword(dto.current, user.passwordHash))) {
      throw new BadRequestException({ code: 'WRONG_PASSWORD', message: 'Your current password is not correct' });
    }
    const policy = checkPolicy(dto.next, CUSTOMER_POLICY);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(dto.next) } });
    // A changed password ends every other device's session — the reason people
    // change it is usually that another device should no longer be signed in.
    const revoked = await this.prisma.session.updateMany({ where: { userId: user.id, revokedAt: null, familyId: { not: principal.sessionFamily ?? '' } }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_CHANGED' } });
    return { changed: true, other_sessions_signed_out: revoked.count };
  }

  /**
   * The customer closes their own account, from inside the app. Both app
   * stores require it of any app an account can be made in.
   *
   * What goes is everything the person gave us to have a login: the name,
   * the number, the email, the password, the devices and the sessions. The
   * number is cleared rather than kept on a dead row, so the same person can
   * sign up again tomorrow (`users` is unique on company + phone).
   *
   * What stays is the recipient row and the parcels addressed to it. Those
   * are the sellers' and the courier's delivery records — who a parcel was
   * sent to and whether the cash was collected — and they were never the
   * customer's to delete. Only their tie to a login is cut.
   *
   * The password is asked for again: a phone left unlocked on a table must
   * not be enough to close somebody's account.
   */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('account/delete')
  @HttpCode(HttpStatus.OK)
  async deleteAccount(@CurrentUser() principal: Principal, @Body() dto: DeleteAccountDto) {
    const user = await this.user(principal);
    if (!user.passwordHash || !(await verifyPassword(dto.password, user.passwordHash))) {
      throw new BadRequestException({ code: 'WRONG_PASSWORD', message: 'Your password is not correct' });
    }
    const now = new Date();
    const hint = `••••${user.phone!.slice(-4)}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.recipient.updateMany({ where: { userId: user.id }, data: { userId: null, isRegistered: false, email: null } });
      await tx.deviceToken.deleteMany({ where: { userId: user.id } });
      await tx.otpCode.deleteMany({ where: { target: `user:${user.id}` } });
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now, revokedReason: 'ACCOUNT_DELETED' } });
      await tx.user.update({
        where: { id: user.id },
        data: { status: 'DISABLED', deletedAt: now, name: 'Deleted customer', phone: null, email: null, passwordHash: null },
      });
      await tx.auditLog.create({
        data: { companyId: 1, actorUserId: user.id, actorRole: 'self', entityType: 'User', entityId: user.id.toString(), action: 'customer.account_deleted', newValue: { phone: hint, via: 'app' }, isSensitive: false },
      });
    });
    return { deleted: true };
  }

  /** Newest first, capped — a person's own parcels, never a paging surface for the whole table. */
  @Get('shipments')
  async shipments(@CurrentUser() principal: Principal) {
    const user = await this.user(principal);
    const rows = await this.prisma.shipment.findMany({
      where: { companyId: 1, ...this.ownership(user.phone!) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: TRACK_SELECT,
    });
    const data = await buildTrackPayloads(this.prisma, rows.filter((r) => r.trackingNumber));
    return { data, total: data.length };
  }

  @Get('shipments/:trackingNumber')
  async shipment(@CurrentUser() principal: Principal, @Param('trackingNumber') trackingNumber: string) {
    const user = await this.user(principal);
    const resolved = await this.tracking.resolve(trackingNumber);
    const notFound = () => new NotFoundException({ code: 'TRACKING_NOT_FOUND', message: 'We could not find a parcel with that tracking number' });
    if (!resolved) throw notFound();
    const row = await this.prisma.shipment.findFirst({ where: { id: resolved.shipmentId, ...this.ownership(user.phone!) }, select: TRACK_SELECT });
    if (!row) throw notFound();
    const [payload] = await buildTrackPayloads(this.prisma, [row]);
    return { ...payload!, tracking_number: resolved.number };
  }
}
