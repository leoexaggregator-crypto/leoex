import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Logger, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsString, Length, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { Public } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { CUSTOMER_POLICY, checkPolicy, generateOtp, hashOtp, hashPassword, verifyOtp } from '../identity/password.js';
import { phoneVariants } from '../../common/phone.js';
import { NotificationsService } from '../notifications/notifications.service.js';

class ForgotDto {
  @IsString() @IsNotEmpty() @MaxLength(160) identifier!: string;
}
class ResetDto {
  @IsString() @IsNotEmpty() @MaxLength(160) identifier!: string;
  @IsString() @Length(6, 6) code!: string;
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
}

/** Masked hint from the identifier the caller typed — a phone shows its own last four digits, an email shows nothing. */
export const hintFor = (identifier: string): string | null => {
  const digits = identifier.replace(/[^\d]/g, '');
  return !identifier.includes('@') && digits.length >= 9 ? `••••${digits.slice(-4)}` : null;
};

const PURPOSE = 'password_reset';
const TTL_MS = 10 * 60_000;
const MAX_CODES_PER_WINDOW = 3;
const WINDOW_MS = 15 * 60_000;

/**
 * Forgotten-password flow over SMS OTP.
 *
 * The code is stored hashed with a server pepper, expires in ten minutes,
 * allows five guesses, and is consumed on use. Requesting a code for an
 * unknown identifier returns exactly the same answer as for a known one so
 * the endpoint cannot be used to enumerate accounts: the masked phone hint is
 * derived from what the caller typed, never from the account, and the
 * per-account code cap is enforced silently.
 */
@Controller('v1/auth/password')
export class PasswordResetController {
  private readonly logger = new Logger(PasswordResetController.name);

  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  private pepper(): string {
    return process.env.OTP_PEPPER ?? process.env.JWT_ACCESS_SECRET ?? 'change-me-otp';
  }

  private async findUser(identifier: string) {
    const id = identifier.trim();
    const email = id.toLowerCase();
    // Staff accounts are never recoverable by SMS: a SIM swap must not be a
    // route to the admin panel. A Super Admin resets them from Admin users.
    //
    // PENDING is recoverable alongside ACTIVE. A customer who registered but
    // never finished phone verification still owns the number, and locking
    // them out of the only self-service route leaves them with no way back in
    // at all. SUSPENDED and DISABLED stay out: those are decisions, not
    // accidents, and a password is not what is standing in their way.
    return this.prisma.user.findFirst({
      where: { companyId: 1, status: { in: ['ACTIVE', 'PENDING'] }, type: { not: 'ADMIN' }, deletedAt: null, OR: [{ email }, { phone: { in: phoneVariants(id) } }] },
    });
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('forgot')
  @HttpCode(HttpStatus.OK)
  async forgot(@Body() dto: ForgotDto, @Req() req: Request) {
    const user = await this.findUser(dto.identifier);
    const generic = { sent: true, message: 'If that account exists and has a phone number, a 6-digit code is on its way by SMS. It is valid for 10 minutes.', hint: hintFor(dto.identifier) };
    if (!user || !user.phone) return generic;

    const target = `user:${user.id}`;
    const recent = await this.prisma.otpCode.count({ where: { target, purpose: PURPOSE, createdAt: { gt: new Date(Date.now() - WINDOW_MS) } } });
    if (recent >= MAX_CODES_PER_WINDOW) {
      this.logger.warn(`Password reset code cap reached for user ${user.id} from ${req.ip ?? 'unknown'}`);
      return generic;
    }

    // Earlier codes die when a new one is issued — one live code per account.
    await this.prisma.otpCode.updateMany({ where: { target, purpose: PURPOSE, consumedAt: null }, data: { consumedAt: new Date() } });
    const code = generateOtp(6);
    await this.prisma.otpCode.create({
      data: {
        target, channel: 'SMS', purpose: PURPOSE, codeHash: hashOtp(code, this.pepper()),
        maxAttempts: 5, expiresAt: new Date(Date.now() + TTL_MS),
        ip: req.ip ?? null,
      },
    });
    const company = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'company.name' } } });
    const result = await this.notifications.sms(user.phone, `${company?.value ? String(company.value) : 'LEOEX'}: Your password reset code is ${code}. It expires in 10 minutes. If you did not ask for this, ignore this message.`, { event: 'security.password_reset_otp', userId: user.id, force: true });
    // A gateway failure is logged, not reported: reporting it only for accounts
    // that exist would turn this endpoint into an account oracle.
    if (!result.ok) this.logger.warn(`Password reset SMS failed for user ${user.id}`);
    return generic;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reset')
  @HttpCode(HttpStatus.OK)
  async reset(@Body() dto: ResetDto) {
    const user = await this.findUser(dto.identifier);
    const fail = () => new BadRequestException({ code: 'INVALID_CODE', message: 'That code is not correct or has expired' });
    if (!user) throw fail();

    const target = `user:${user.id}`;
    const otp = await this.prisma.otpCode.findFirst({ where: { target, purpose: PURPOSE }, orderBy: { createdAt: 'desc' } });
    if (!otp) throw fail();
    // The attempt is spent before the compare, conditionally, so parallel
    // guesses cannot all slip under the cap; every failure is the same error.
    const spent = await this.prisma.otpCode.updateMany({ where: { id: otp.id, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: otp.maxAttempts } }, data: { attempts: { increment: 1 } } });
    if (spent.count === 0) throw fail();
    const verdict = verifyOtp({ ...otp, attempts: otp.attempts }, dto.code.trim(), this.pepper(), new Date());
    if (!verdict.ok) throw fail();

    const policy = checkPolicy(dto.password, user.type === 'CUSTOMER' ? CUSTOMER_POLICY : undefined);
    if (!policy.ok) throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });

    const passwordHash = await hashPassword(dto.password);
    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } });
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const r = await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' } });
      await tx.auditLog.create({
        data: { companyId: 1, actorUserId: user.id, actorRole: 'self', entityType: 'User', entityId: user.id.toString(), action: 'security.password_reset', newValue: { via: 'sms_otp', sessionsRevoked: r.count }, isSensitive: true },
      });
      return r.count;
    });
    if (user.phone) {
      void this.notifications.sms(user.phone, 'LEOEX: Your password was just changed. If this was not you, contact support immediately.', { event: 'security.password_changed', userId: user.id, force: true });
    }
    return { reset: true, sessions_revoked: revoked, message: 'Password changed. Sign in with your new password.' };
  }
}
