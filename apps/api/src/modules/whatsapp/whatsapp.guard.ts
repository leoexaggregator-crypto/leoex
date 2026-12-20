/**
 * Bearer-token guard for the four read-only endpoints the WhatsApp service
 * calls.
 *
 * A static shared secret rather than a JWT: the caller is one server, not a
 * user, it holds no session and there is nothing to scope the token to. It is
 * compared in constant time, because a plain `===` on a secret leaks its length
 * and prefix to anyone who can measure the response.
 *
 * These endpoints return names, phone numbers and addresses, so the guard fails
 * closed in every direction: no token configured means nobody gets in, and the
 * routes are never registered in a public group where a forgotten decorator
 * would open them.
 */
import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual, createHash } from 'node:crypto';
import { PUBLIC_KEY } from '../../common/decorators.js';
import { readWhatsAppConfig } from './whatsapp.config.js';

/** Constant-time compare of two secrets of any length. */
export function secretsMatch(presented: string, expected: string): boolean {
  if (!expected || !presented) return false;
  // Hashed to a fixed width first: timingSafeEqual throws on a length
  // mismatch, and the throw itself would be the leak.
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

@Injectable()
export class WhatsAppTokenGuard implements CanActivate {
  private readonly logger = new Logger(WhatsAppTokenGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // The guard is applied to the whole controller so that a route added later
    // is protected by default; the reachability probe opts out explicitly with
    // the same @Public() decorator the rest of the API uses.
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();
    const { outboundToken } = readWhatsAppConfig();
    if (!outboundToken) {
      this.logger.warn('A WhatsApp lookup was refused: WHATSAPP_OUTBOUND_TOKEN is not set');
      throw new UnauthorizedException({ code: 'NOT_CONFIGURED', message: 'This integration is not configured' });
    }
    const header = request.headers.authorization ?? '';
    const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!secretsMatch(presented, outboundToken)) {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: 'A valid bearer token is required' });
    }
    return true;
  }
}
