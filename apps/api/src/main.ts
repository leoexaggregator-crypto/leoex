import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppModule, assertProductionSecrets } from './app.module.js';

async function bootstrap(): Promise<void> {
  // Refuse to start with placeholder secrets rather than sign tokens with them.
  assertProductionSecrets();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  // nginx overwrites X-Forwarded-For with the connecting address, so the one
  // hop from loopback is trustworthy and req.ip is the real client. Without
  // this every request arrives as 127.0.0.1 and the rate limiter, lockout and
  // audit rows all share a single bucket for the whole platform.
  app.set('trust proxy', 'loopback');
  // `?status[not]=X` must stay a plain string key, never a nested object that
  // Prisma would read as an operator.
  app.set('query parser', 'simple');
  // A rejected fire-and-forget promise (a notification after a commit, say)
  // is logged, not allowed to take the whole API down with it.
  process.on('unhandledRejection', (reason) => {
    Logger.error(`Unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`, 'Process');
  });

  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"] } } }));

  // Private API responses are never cached and never answered with 304.
  //
  // Express computes a weak ETag for every JSON body and, when a client
  // revalidates with a matching If-None-Match, replies with an empty 304.
  // Android WebView's fetch() rejects that 304 on a cross-origin request that
  // carries an Authorization header ("Failed to fetch"), so the seller app
  // loaded every screen once and failed on every load after that. Public
  // tracking data keeps its ETag and max-age; everything else is per-user and
  // must not sit in any cache, so the validator is dropped before routing and
  // the response is always sent in full.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/v1/public/')) {
      res.setHeader('Cache-Control', 'no-store');
      delete req.headers['if-none-match'];
      delete req.headers['if-modified-since'];
    }
    next();
  });

  // The raw body is retained for webhook signature verification — recomputing
  // the HMAC over a re-serialised object would never match.
  app.use(
    express.json({
      limit: '2mb',
      verify: (
        req: IncomingMessage & { rawBody?: string },
        _res: ServerResponse<IncomingMessage>,
        buf: Buffer,
      ) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );

  app.enableCors({
    origin: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean),
    credentials: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Trace-Id', 'X-App-Version', 'X-App', 'X-Device-Id'],
  });

  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  // Bind to loopback by default. nginx terminates TLS and proxies, so the Node
  // process has no reason to accept connections from the network directly —
  // doing so exposes an unencrypted copy of every endpoint alongside the
  // properly configured one, and relies on the firewall alone to prevent it.
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(port, host);
  logger.log(`LEOEX Dispatch API listening on ${host}:${port}`);
}

void bootstrap();
