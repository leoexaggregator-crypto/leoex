import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { PrismaService } from './common/prisma.service.js';
import { TrackingNumberService } from './modules/tracking/tracking-number.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { PublicTrackingController } from './modules/tracking/tracking.controller.js';
import { SellerOrdersController } from './modules/orders/orders.controller.js';
import { WebhooksController } from './modules/webhooks/webhooks.controller.js';
import { WhatsAppIntegrationController } from './modules/whatsapp/whatsapp.controller.js';
import { WhatsAppService } from './modules/whatsapp/whatsapp.service.js';
import { AuthGuard, PermissionGuard } from './common/guards.js';
import { AllExceptionsFilter } from './common/filters.js';
import {
  IdempotencyInterceptor, MaintenanceInterceptor, SerialiseInterceptor,
} from './common/interceptors.js';
import { TraceMiddleware } from './common/trace.middleware.js';

/**
 * Boots the real module graph with the database replaced.
 *
 * This is the check that every provider actually resolves — a missing provider,
 * a circular import or a controller depending on something not exported fails
 * here rather than at 3am on the first deploy.
 */
const prismaStub = {
  $connect: async () => undefined,
  $disconnect: async () => undefined,
  systemSetting: { findUnique: async () => null, findMany: async () => [] },
  userRole: { findMany: async () => [] },
  courier: { findUnique: async () => null },
  courierEndpoint: { findFirst: async () => null },
  rawCarrierEvent: { upsert: async () => ({}) },
  trackingNumber: { findUnique: async () => null },
  externalTrackingNumber: { findFirst: async () => null },
  shipment: { findUnique: async () => null },
  idempotencyKey: { findUnique: async () => null, upsert: async () => ({}), update: async () => ({}) },
} as unknown as PrismaService;

describe('application module graph', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaStub)
      .compile();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('resolves every controller', () => {
    expect(moduleRef.get(PublicTrackingController)).toBeInstanceOf(PublicTrackingController);
    expect(moduleRef.get(SellerOrdersController)).toBeInstanceOf(SellerOrdersController);
    expect(moduleRef.get(WebhooksController)).toBeInstanceOf(WebhooksController);
    expect(moduleRef.get(WhatsAppIntegrationController)).toBeInstanceOf(WhatsAppIntegrationController);
  });

  it('injects real dependencies, not undefined', () => {
    // A build that drops  metadata — esbuild does, tsc with
    // emitDecoratorMetadata does not — still constructs every class, so an
    //  assertion passes while every dependency is undefined and the
    // first request 500s. These assertions are what catch that.
    const orders = moduleRef.get(OrdersService) as unknown as Record<string, unknown>;
    expect(orders.prisma, 'OrdersService.prisma').toBeDefined();
    expect(orders.trackingNumbers, 'OrdersService.trackingNumbers').toBeDefined();

    const tracking = moduleRef.get(TrackingNumberService) as unknown as Record<string, unknown>;
    expect(tracking.prisma, 'TrackingNumberService.prisma').toBeDefined();

    const controller = moduleRef.get(PublicTrackingController) as unknown as Record<string, unknown>;
    expect(controller.prisma, 'PublicTrackingController.prisma').toBeDefined();
    expect(controller.tracking, 'PublicTrackingController.tracking').toBeDefined();

    const webhooks = moduleRef.get(WebhooksController) as unknown as Record<string, unknown>;
    expect(webhooks.prisma, 'WebhooksController.prisma').toBeDefined();

    const whatsapp = moduleRef.get(WhatsAppIntegrationController) as unknown as Record<string, unknown>;
    expect(whatsapp.prisma, 'WhatsAppIntegrationController.prisma').toBeDefined();
    expect(whatsapp.tracking, 'WhatsAppIntegrationController.tracking').toBeDefined();
  });

  it('emits the decorator metadata NestJS injection depends on', () => {
    // The root cause, asserted directly: no paramtypes, no injection.
    for (const target of [OrdersService, TrackingNumberService, PublicTrackingController]) {
      const paramtypes = Reflect.getMetadata('design:paramtypes', target) as unknown[] | undefined;
      expect(paramtypes, `${target.name} has no design:paramtypes`).toBeDefined();
      expect(paramtypes!.length).toBeGreaterThan(0);
      expect(paramtypes!.every((t) => t !== undefined)).toBe(true);
    }
  });

  it('registers the trace middleware, which must run before guards', () => {
    const configure = AppModule.prototype.configure;
    expect(typeof configure).toBe('function');
    const applied: unknown[] = [];
    configure.call(new AppModule(), {
      apply: (...m: unknown[]) => { applied.push(...m); return { forRoutes: () => undefined }; },
    } as never);
    expect(applied).toContain(TraceMiddleware);
  });

  it('resolves every service', () => {
    expect(moduleRef.get(TrackingNumberService)).toBeInstanceOf(TrackingNumberService);
    expect(moduleRef.get(OrdersService)).toBeInstanceOf(OrdersService);
    expect(moduleRef.get(WhatsAppService)).toBeInstanceOf(WhatsAppService);
  });

  it('registers the global exception filter', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as { provide?: unknown; useClass?: unknown }[];
    const filter = providers.find((p) => p.provide === APP_FILTER);
    expect(filter?.useClass).toBe(AllExceptionsFilter);
  });

  it('registers the global interceptors in the order the pipeline depends on', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as { provide?: unknown; useClass?: unknown }[];
    const interceptors = providers
      .filter((p) => p.provide === APP_INTERCEPTOR)
      .map((p) => (p.useClass as { name: string }).name);

    // Idempotency before the handler, so a duplicate never reaches business
    // logic. Serialisation last, so BigInt money survives to the response.
    // The trace id is assigned by middleware, which runs before guards.
    expect(interceptors).toEqual([
      MaintenanceInterceptor.name,
      IdempotencyInterceptor.name,
      SerialiseInterceptor.name,
    ]);
  });

  it('registers a global rate-limiting guard', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as { provide?: unknown; useClass?: unknown }[];
    expect(providers.some((p) => p.provide === APP_GUARD)).toBe(true);
  });

  it('constructs the auth and permission guards with their dependencies', () => {
    const reflector = moduleRef.get(Reflector);
    expect(new PermissionGuard(reflector)).toBeInstanceOf(PermissionGuard);
    expect(AuthGuard).toBeDefined();
    expect(new AllExceptionsFilter()).toBeInstanceOf(AllExceptionsFilter);
  });
});

describe('BigInt serialisation', () => {
  it('converts money columns to strings so responses do not throw', () => {
    const row = { id: 1n, amountMinor: 1_247_500n, currency: 'LKR', nested: { fee: 12_000n } };
    const out = PrismaService.serialiseBigInts(row);
    expect(out).toEqual({
      id: '1', amountMinor: '1247500', currency: 'LKR', nested: { fee: '12000' },
    });
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it('would otherwise throw — which is why the interceptor exists', () => {
    expect(() => JSON.stringify({ amountMinor: 1n })).toThrow(TypeError);
  });

  it('preserves values beyond Number.MAX_SAFE_INTEGER', () => {
    const out = PrismaService.serialiseBigInts({ v: 90_071_992_547_409_931n });
    expect(out.v).toBe('90071992547409931');
  });

  it('handles arrays and nulls', () => {
    expect(PrismaService.serialiseBigInts({ list: [1n, 2n], nothing: null }))
      .toEqual({ list: ['1', '2'], nothing: null });
  });
});

describe('audit coverage', () => {
  it('audits every model that carries money or configuration', () => {
    for (const model of [
      'Seller', 'Courier', 'CourierCredential', 'PricingRule', 'MarginRule',
      'Settlement', 'Adjustment', 'SystemSetting', 'Role', 'UserRole',
    ]) {
      expect(PrismaService.AUDITED.has(model), model).toBe(true);
    }
  });

  it('flags credential, pricing and settlement changes as sensitive', () => {
    for (const model of ['CourierCredential', 'PricingRule', 'Settlement', 'RolePermission']) {
      expect(PrismaService.SENSITIVE.has(model), model).toBe(true);
    }
  });

  it('treats every sensitive model as audited', () => {
    for (const model of PrismaService.SENSITIVE) {
      expect(PrismaService.AUDITED.has(model), model).toBe(true);
    }
  });
});
