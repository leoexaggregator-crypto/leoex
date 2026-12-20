import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const TRACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Assigns the trace id.
 *
 * Middleware rather than an interceptor, deliberately: Nest runs guards before
 * interceptors, so an interceptor-assigned id is still missing when an auth
 * guard rejects a request — which is exactly the case where support most needs
 * an id to chase. Middleware runs before everything.
 */
@Injectable()
export class TraceMiddleware implements NestMiddleware {
  use(req: Request & { traceId?: string }, res: Response, next: NextFunction): void {
    // A client id is only honoured when it is plainly an id: anything else
    // would be echoed into the response header and every log line.
    const incoming = req.headers['x-trace-id'];
    req.traceId = typeof incoming === 'string' && TRACE_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Trace-Id', req.traceId);
    next();
  }
}
