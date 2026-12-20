import {
  ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PricingError } from '../modules/pricing/pricing-engine.js';
import { CarrierError } from '../modules/carrier-gateway/adapter.contract.js';
import { LedgerError } from '../modules/ledger/ledger.js';
import { PrismaService } from './prisma.service.js';
import { TrackingNumberError } from '../modules/tracking/tracking-number.js';
import { TemplateError } from '../modules/notifications/template.js';

/**
 * A phone number in a query string must not reach the log.
 *
 * The WhatsApp bridge looks customers up by phone (`?phone=94771234567`), so
 * every refused or missing lookup would otherwise write a customer's number
 * into the API log in full. The value is masked, not dropped: support still
 * needs to see that *a* number was asked about.
 */
export function redactQuerySecrets(url: string): string {
  return url.replace(/([?&](?:phone|msisdn|mobile)=)([^&#]+)/gi, (_m, key: string, value: string) => {
    const digits = decodeURIComponent(value).replace(/[^\d]/g, '');
    return `${key}${digits.length >= 7 ? `${digits.slice(0, 3)}***${digits.slice(-4)}` : 'redacted'}`;
  });
}

/**
 * The single error boundary.
 *
 * Every response carries a machine-readable `code` the apps switch on, plus the
 * trace id that links the failure to the exact carrier request and audit rows.
 * Clients must never have to parse a message string to decide what happened.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { traceId?: string }>();
    const traceId = request.traceId ?? 'no-trace';

    const { status, code, message, details } = this.classify(exception);
    const url = redactQuerySecrets(request.url);

    // Maintenance mode is a deliberate 503, not a failure: keep the admin's
    // message for the client and log it quietly.
    const deliberate = status === 503 && code === 'MAINTENANCE';
    if (status >= 500 && !deliberate) {
      this.logger.error(
        `${request.method} ${url} → ${status} ${code} [${traceId}]`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(`${request.method} ${url} → ${status} ${code} [${traceId}]`);
    }

    response.status(status).json({
      error: {
        code,
        // A 500 never leaks internals to the client; the trace id is how support
        // finds the real cause in the logs.
        message: status >= 500 && !deliberate ? 'Something went wrong on our side' : message,
        details,
        trace_id: traceId,
      },
    });
  }

  private classify(exception: unknown): {
    status: number; code: string; message: string; details?: unknown;
  } {
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'code' in body) {
        const typed = body as { code: string; message?: string; details?: unknown };
        return {
          status: exception.getStatus(),
          code: typed.code,
          message: typed.message ?? exception.message,
          details: typed.details === undefined ? undefined : PrismaService.serialiseBigInts(typed.details),
        };
      }
      // class-validator throws a BadRequestException whose body carries an
      // array of human-readable messages. Left alone, the client sees the
      // useless "Bad Request Exception" and the real reason is buried in
      // `details`. Surfacing the first message and a field map is the
      // difference between a form that explains itself and one that does not.
      const messages = typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
      if (Array.isArray(messages) && messages.length > 0) {
        return {
          status: exception.getStatus(),
          code: 'VALIDATION_FAILED',
          message: String(messages[0]),
          details: { errors: messages },
        };
      }
      return {
        status: exception.getStatus(),
        code: this.codeForStatus(exception.getStatus()),
        message: typeof body === 'string' ? body : exception.message,
        details: messages,
      };
    }

    if (exception instanceof PricingError) {
      // A missing rate is the seller's problem to see; a margin-floor breach is
      // a misconfiguration only an admin can fix. Different codes, so the apps
      // can say something useful about each.
      const status = exception.code === 'NO_RATE' ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.CONFLICT;
      return { status, code: exception.code, message: exception.message };
    }

    if (exception instanceof CarrierError) {
      return {
        status: exception.retryable ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.BAD_GATEWAY,
        code: `CARRIER_${exception.code}`,
        message: exception.retryable
          ? 'The courier system is temporarily unavailable — this will retry automatically'
          : exception.message,
      };
    }

    if (exception instanceof TrackingNumberError) {
      return { status: HttpStatus.BAD_REQUEST, code: 'INVALID_TRACKING_NUMBER', message: exception.message };
    }
    if (exception instanceof LedgerError) {
      return { status: HttpStatus.CONFLICT, code: `LEDGER_${exception.code}`, message: exception.message };
    }
    if (exception instanceof TemplateError) {
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY, code: 'TEMPLATE_INVALID',
        message: exception.message, details: exception.problems,
      };
    }

    // Prisma unique-constraint violations. The database is the last line of
    // defence against duplicate bookings, so surfacing this as a clean 409
    // rather than a 500 matters.
    const prismaCode = (exception as { code?: string }).code;
    if (prismaCode === 'P2002') {
      // The model and column names belong in the log, not in the response.
      this.logger.warn(`Unique violation: ${JSON.stringify((exception as { meta?: unknown }).meta ?? null)}`);
      return { status: HttpStatus.CONFLICT, code: 'DUPLICATE', message: 'This record already exists' };
    }
    if (prismaCode === 'P2025') {
      return { status: HttpStatus.NOT_FOUND, code: 'NOT_FOUND', message: 'Record not found' };
    }
    // A non-numeric id reaching BigInt()/Number() or a wrong-typed value reaching
    // Prisma is the caller's mistake, not ours: answer 400, not 500.
    if (exception instanceof SyntaxError && /BigInt/.test(exception.message)) {
      return { status: HttpStatus.BAD_REQUEST, code: 'INVALID_ID', message: 'That id is not valid' };
    }
    if ((exception as { name?: string })?.name === 'PrismaClientValidationError') {
      this.logger.warn(`Prisma validation: ${String((exception as Error).message).split('\n').slice(-3).join(' ').slice(0, 300)}`);
      return { status: HttpStatus.BAD_REQUEST, code: 'INVALID_INPUT', message: 'One of the values sent has the wrong type' };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong on our side',
    };
  }

  private codeForStatus(status: number): string {
    const map: Record<number, string> = {
      400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
      409: 'CONFLICT', 422: 'UNPROCESSABLE', 429: 'RATE_LIMITED', 503: 'UNAVAILABLE',
    };
    return map[status] ?? 'ERROR';
  }
}
