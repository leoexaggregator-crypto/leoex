import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Permission } from '@avc/shared-types';
import type { Principal } from '../modules/identity/authorization.js';

export const PERMISSION_KEY = 'avc:permission';
export const PUBLIC_KEY = 'avc:public';
export const IDEMPOTENT_KEY = 'avc:idempotent';
export const AUDIT_KEY = 'avc:audit';

/**
 * Declares the permission a route requires.
 *
 * Typed against the Permission union, so a typo is a build failure rather than
 * an endpoint that silently authorises everyone who reaches it.
 */
export const RequirePermission = (permission: Permission) => SetMetadata(PERMISSION_KEY, permission);

/** Opts a route out of authentication. Used sparingly — public tracking, health. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Marks a mutating route as requiring an Idempotency-Key header. */
export const Idempotent = (required = true) => SetMetadata(IDEMPOTENT_KEY, required);

/** Names the entity an action touches, for the audit record. */
export const Audit = (entityType: string, action: string) =>
  SetMetadata(AUDIT_KEY, { entityType, action });

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal =>
    ctx.switchToHttp().getRequest<{ principal: Principal }>().principal,
);

export const TraceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string =>
    ctx.switchToHttp().getRequest<{ traceId: string }>().traceId,
);
