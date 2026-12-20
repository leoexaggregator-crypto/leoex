import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { Public, CurrentUser } from '../../common/decorators.js';
import { AuthGuard } from '../../common/guards.js';
import type { Principal } from '../identity/authorization.js';
import { AuthService, type LoginContext } from './auth.service.js';
import { PrismaService } from '../../common/prisma.service.js';

class LoginDto {
  @IsString() @IsNotEmpty() @MaxLength(160) identifier!: string;
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
  /** Authenticator code, for staff who have one set up. */
  @IsOptional() @IsString() @MaxLength(12) otp?: string;
}

class MfaCodeDto {
  @IsString() @IsNotEmpty() @MaxLength(12) code!: string;
}

class RefreshDto {
  @IsString() @IsNotEmpty() @MaxLength(300) refresh_token!: string;
}

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  private contextOf(req: Request): LoginContext {
    return {
      ip: req.ip ?? null,
      userAgent: (req.headers['user-agent'] ?? null)?.slice(0, 300) ?? null,
      deviceId: ((req.headers['x-device-id'] as string) ?? null)?.slice(0, 120) ?? null,
      app: ((req.headers['x-app'] as string) ?? null)?.slice(0, 40) ?? null,
    };
  }

  /** Tighter limit than the surface default — this is the brute-force target. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto.identifier, dto.password, this.contextOf(req), dto.otp);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.auth.refresh(dto.refresh_token, this.contextOf(req));
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Body() dto: RefreshDto): Promise<void> {
    await this.auth.logout(dto.refresh_token);
  }

  @UseGuards(AuthGuard)
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  async logoutAll(@CurrentUser() principal: Principal) {
    return { revoked: await this.auth.logoutAll(BigInt(principal.userId)) };
  }

  /**
   * Identity plus the permission list the client renders navigation from.
   * The list is a rendering hint only — every request is re-authorised server
   * side against the grant tables, so a stale client cannot gain anything.
   */
  // ── Authenticator app (staff second step) ─────────────────────────────

  @UseGuards(AuthGuard)
  @Get('mfa')
  async mfa(@CurrentUser() principal: Principal) {
    return this.auth.mfaStatus(BigInt(principal.userId));
  }

  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/setup')
  @HttpCode(HttpStatus.OK)
  async mfaSetup(@CurrentUser() principal: Principal) {
    return this.auth.mfaSetup(BigInt(principal.userId));
  }

  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/enable')
  @HttpCode(HttpStatus.OK)
  async mfaEnable(@CurrentUser() principal: Principal, @Body() dto: MfaCodeDto) {
    return this.auth.mfaEnable(BigInt(principal.userId), principal.sessionFamily ?? null, dto.code);
  }

  @UseGuards(AuthGuard)
  @Get('me')
  async me(@CurrentUser() principal: Principal) {
    // The seller's approval state travels with the session so the portal can
    // route a pending or suspended account to its onboarding screen without a
    // second round trip. The server still enforces it on every request.
    const seller = principal.sellerId != null
      ? await this.prisma.seller.findUnique({
        where: { id: principal.sellerId },
        select: { status: true, statusReason: true, businessName: true },
      })
      : null;
    return {
      user_id: principal.userId.toString(),
      type: principal.type,
      roles: principal.roleSlugs,
      seller_id: principal.sellerId,
      seller_status: seller?.status ?? null,
      seller_status_reason: seller?.statusReason ?? null,
      seller_name: seller?.businessName ?? null,
      branch_ids: principal.branchIds,
      // Staff: whether the authenticator is set up and passed for this login.
      mfa: principal.type === 'ADMIN' ? { enabled: principal.mfa?.enabled ?? false, verified: principal.mfa?.verified ?? false, required: principal.mfa?.required ?? true } : null,
      permissions: await this.auth.permissionsFor(BigInt(principal.userId)),
    };
  }
}
