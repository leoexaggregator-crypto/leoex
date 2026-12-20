import {
  BadRequestException, CallHandler, ConflictException, ExecutionContext,
  Injectable, NestInterceptor, ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from, of, switchMap, tap } from 'rxjs';
import type { Request, Response } from 'express';
import { decideIdempotency, hashRequest, isValidKey } from './idempotency.js';
import { IDEMPOTENT_KEY } from './decorators.js';
import { maintenanceAllows, readMaintenance } from './maintenance.js';
import { PrismaService } from './prisma.service.js';

/**
 * Inbound idempotency.
 *
 * Sits in front of the handler so the duplicate never reaches business logic at
 * all. The lock row is taken before the handler runs and completed after, which
 * is what makes a retry during processing return IN_FLIGHT rather than booking
 * a second shipment.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private static readonly TTL_MS = 24 * 60 * 60 * 1000;

  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const required = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<Request & { principal?: { userId: bigint } }>();
    const key = request.headers['idempotency-key'];

    if (!required) return next.handle();
    if (typeof key !== 'string' || !key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'This endpoint requires an Idempotency-Key header',
      });
    }
    if (!isValidKey(key)) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 16-255 characters of [A-Za-z0-9_.:-]',
      });
    }

    const endpoint = `${request.method} ${request.route?.path ?? request.url}`;
    const requestHash = hashRequest(request.body);
    const now = new Date();
    // Stored per principal: a key is only ever compared with the same user's
    // earlier request, so guessing someone else's key can neither replay
    // their response nor tell whether it exists.
    const storedKey = `${request.principal?.userId ?? 'anon'}:${key}`;

    return from(this.prisma.idempotencyKey.findUnique({ where: { key_endpoint: { key: storedKey, endpoint } } })).pipe(
      switchMap((existing) => {
        const decision = decideIdempotency(
          existing
            ? {
                key: existing.key, endpoint: existing.endpoint, requestHash: existing.requestHash,
                status: existing.status, responseStatus: existing.responseStatus,
                responseSnapshot: existing.responseSnapshot, lockedAt: existing.lockedAt,
                expiresAt: existing.expiresAt,
              }
            : null,
          requestHash,
          now,
        );

        switch (decision.kind) {
          case 'REPLAY': {
            context.switchToHttp().getResponse<Response>().status(decision.status);
            return of(decision.body);
          }
          case 'CONFLICT':
            throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: decision.message });
          case 'IN_FLIGHT':
            throw new ConflictException({ code: 'IDEMPOTENCY_IN_FLIGHT', message: decision.message });
          default:
            break;
        }

        // The claim must be atomic: two identical requests racing through the
        // read above would otherwise both proceed and both book. A fresh key is
        // claimed with an insert (the unique index arbitrates); a reclaim of a
        // FAILED or stale IN_PROGRESS row is a conditional update that only
        // one caller can win.
        const claim = async () => {
          if (!existing || existing.expiresAt <= now) {
            try {
              if (existing) await this.prisma.idempotencyKey.delete({ where: { key_endpoint: { key: storedKey, endpoint } } }).catch(() => undefined);
              await this.prisma.idempotencyKey.create({
                data: {
                  key: storedKey, endpoint, requestHash, status: 'IN_PROGRESS',
                  userId: request.principal?.userId ?? null,
                  lockedAt: now,
                  expiresAt: new Date(now.getTime() + IdempotencyInterceptor.TTL_MS),
                },
              });
              return;
            } catch (e) {
              if ((e as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'IDEMPOTENCY_IN_FLIGHT', message: 'A request with this Idempotency-Key is already being processed. Retry in a moment to get its result.' });
              throw e;
            }
          }
          const won = await this.prisma.idempotencyKey.updateMany({
            where: { key: storedKey, endpoint, OR: [{ status: 'FAILED' }, { status: 'IN_PROGRESS', lockedAt: { lt: new Date(now.getTime() - 60_000) } }] },
            data: { status: 'IN_PROGRESS', requestHash, lockedAt: now, expiresAt: new Date(now.getTime() + IdempotencyInterceptor.TTL_MS) },
          });
          if (won.count === 0) throw new ConflictException({ code: 'IDEMPOTENCY_IN_FLIGHT', message: 'A request with this Idempotency-Key is already being processed. Retry in a moment to get its result.' });
        };
        return from(claim()).pipe(
          switchMap(() => next.handle()),
          tap({
            next: (body) => {
              void this.prisma.idempotencyKey.update({
                where: { key_endpoint: { key: storedKey, endpoint } },
                data: {
                  status: 'COMPLETED',
                  responseStatus: context.switchToHttp().getResponse<Response>().statusCode,
                  responseSnapshot: PrismaService.serialiseBigInts(body) as never,
                  completedAt: new Date(),
                },
              });
            },
            error: () => {
              // Marking FAILED rather than deleting lets the client retry while
              // preserving the record that the attempt happened.
              void this.prisma.idempotencyKey.update({
                where: { key_endpoint: { key: storedKey, endpoint } },
                data: { status: 'FAILED', completedAt: new Date() },
              }).catch(() => undefined);
            },
          }),
        );
      }),
    );
  }
}

/** Converts BigInt money columns to strings so responses serialise. */
@Injectable()
export class SerialiseInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      switchMap((body) => of(body === undefined ? body : PrismaService.serialiseBigInts(body))),
    );
  }
}

/**
 * Maintenance gate. While `maintenance.enabled` is on, only platform staff
 * (ADMIN-type principals) and the few routes the maintenance pages need get
 * through; everyone else receives 503 MAINTENANCE with the admin's message.
 * Runs after the guards, so `request.principal` is already resolved.
 */
@Injectable()
export class MaintenanceInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request & { principal?: { type: 'ADMIN' | 'SELLER_USER' | 'CUSTOMER' } }>();
    if (request.method === 'OPTIONS') return next.handle();
    return from(readMaintenance(this.prisma)).pipe(
      switchMap((state) => {
        if (state.enabled && !maintenanceAllows(request.path ?? request.url, request.principal?.type)) {
          throw new ServiceUnavailableException({ code: 'MAINTENANCE', message: state.message });
        }
        return next.handle();
      }),
    );
  }
}
