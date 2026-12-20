import { Logger, MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { PrismaService } from './common/prisma.service.js';
import { AllExceptionsFilter } from './common/filters.js';
import {
  IdempotencyInterceptor, MaintenanceInterceptor, SerialiseInterceptor,
} from './common/interceptors.js';
import { TraceMiddleware } from './common/trace.middleware.js';
import { TrackingNumberService } from './modules/tracking/tracking-number.service.js';
import { PublicTrackingController } from './modules/tracking/tracking.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { SellerOrdersController } from './modules/orders/orders.controller.js';
import { WebhooksController } from './modules/webhooks/webhooks.controller.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { PasswordResetController } from './modules/auth/password-reset.controller.js';
import { AuthService } from './modules/auth/auth.service.js';
import { AdminController } from './modules/admin/admin.controller.js';
import { AdminService } from './modules/admin/admin.service.js';
import { AdminOpsController } from './modules/admin/admin-ops.controller.js';
import { AdminNetworkController } from './modules/admin/admin-network.controller.js';
import { AdminFinanceController } from './modules/admin/admin-finance.controller.js';
import { AdminCarrierFinanceController } from './modules/admin/admin-carrier-finance.controller.js';
import { AdminConfigController } from './modules/admin/admin-config.controller.js';
import { AdminPricingExplainController } from './modules/admin/admin-pricing-explain.controller.js';
import { AdminAnalyticsController } from './modules/admin/admin-analytics.controller.js';
import { AdminWriteController } from './modules/admin/admin-write.controller.js';
import { StatementService } from './modules/settlement/statement.service.js';
import { AccountStatementService } from './modules/settlement/account-statement.js';
import { EarningsService } from './modules/settlement/earnings.service.js';
import { OrderBookService } from './modules/settlement/order-book.service.js';
import { AdminOpsWriteController } from './modules/admin/admin-ops-write.controller.js';
import { AdminMoneyOpsController } from './modules/admin/admin-money-ops.controller.js';
import { AdminTopupsController } from './modules/admin/admin-topups.controller.js';
import { SellerTopupsController } from './modules/seller/seller-topups.controller.js';
import { SellerOpsController } from './modules/seller/seller-ops.controller.js';
import { SellerOnboardingController } from './modules/seller/seller-onboarding.controller.js';
import { SellerRatesService } from './modules/seller/seller-rates.service.js';
import { AdminAgreementController } from './modules/admin/admin-agreement.controller.js';
import { AdminZonePricingController } from './modules/admin/admin-zone-pricing.controller.js';
import { AdminSellerSmsController } from './modules/admin/admin-seller-sms.controller.js';
import { CarrierGatewayService } from './modules/carrier-gateway/carrier-gateway.service.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { LedgerService } from './modules/ledger/ledger.service.js';
import { SellerService } from './modules/seller/seller.service.js';
import { PublicSiteController } from './modules/public/public.controller.js';
import { PublicBillController } from './modules/public/bill.controller.js';
import { PublicDueController } from './modules/public/due.controller.js';
import { AdminReceivablesController } from './modules/admin/admin-receivables.controller.js';
import { AdminAppBannerController } from './modules/admin/admin-app-banner.controller.js';
import { AdminDexExcelController } from './modules/admin/admin-dex-excel.controller.js';
import { ReceivablesService } from './modules/settlement/receivables.service.js';
import { WeeklyDueService } from './modules/settlement/weekly-due.service.js';
import { CustomerAuthController, CustomerController } from './modules/customer/customer.controller.js';
import { AdminCustomersController, SellerCustomersController } from './modules/customers/customers.controller.js';
import { AdminWaybillsController } from './modules/waybills/waybills.controller.js';
import { WaybillsService } from './modules/waybills/waybills.service.js';
import { WhatsAppIntegrationController } from './modules/whatsapp/whatsapp.controller.js';
import { WhatsAppAdminController } from './modules/whatsapp/whatsapp-admin.controller.js';
import { WhatsAppService } from './modules/whatsapp/whatsapp.service.js';

const REQUIRED_SECRETS = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'VAULT_MASTER_KEY'] as const;

/**
 * Boot-time secret check. The defaults below exist so a developer can run the
 * API without a .env; in production a placeholder secret means every access
 * token is forgeable, so the process must not come up at all.
 */
export function assertProductionSecrets(env: NodeJS.ProcessEnv = process.env, logger = new Logger('Bootstrap')): void {
  if (env.NODE_ENV !== 'production') return;
  const weak = REQUIRED_SECRETS.filter((name) => {
    const value = env[name] ?? '';
    return value.length < 24 || value.startsWith('change-me');
  });
  if (weak.length > 0) {
    throw new Error(`Refusing to start: ${weak.join(', ')} must be set to 24+ random characters in production`);
  }
  if (!env.OTP_PEPPER) logger.warn('OTP_PEPPER is not set — one-time codes are hashed with the JWT secret instead');
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    JwtModule.register({
      global: true,
      secret: process.env.JWT_ACCESS_SECRET ?? 'change-me-access',
      signOptions: { expiresIn: Number(process.env.JWT_ACCESS_TTL ?? 900) },
    }),
    // Tiered per surface, matching the API architecture. Auth and OTP routes
    // carry tighter limits of their own.
    ThrottlerModule.forRoot([
      // One global bucket. A second named throttler in this list applies to
      // every route as well, which capped the whole API at its limit; tight
      // limits are declared per route with @Throttle instead.
      { name: 'default', ttl: 60_000, limit: 300 },
    ]),
  ],
  controllers: [
    AuthController,
    PasswordResetController,
    PublicTrackingController,
    PublicSiteController,
    PublicBillController,
    PublicDueController,
    CustomerAuthController,
    CustomerController,
    SellerCustomersController,
    AdminCustomersController,
    SellerOrdersController,
    AdminController,
    AdminOpsController,
    AdminNetworkController,
    AdminFinanceController,
    AdminCarrierFinanceController,
    AdminConfigController,
    AdminPricingExplainController,
    AdminAnalyticsController,
    AdminWriteController,
    AdminOpsWriteController,
    AdminMoneyOpsController,
    AdminTopupsController,
    AdminReceivablesController,
    AdminAppBannerController,
    AdminDexExcelController,
    SellerTopupsController,
    SellerOpsController,
    SellerOnboardingController,
    AdminAgreementController,
    AdminZonePricingController,
    AdminSellerSmsController,
    AdminWaybillsController,
    WhatsAppAdminController,
    // The WhatsApp notification service's own read-only surface. Its bearer
    // token is checked by a guard on the controller, not by AuthGuard: the
    // caller is a server with a shared secret, not a user with a session.
    WhatsAppIntegrationController,
    WebhooksController,
  ],
  providers: [
    PrismaService,
    AuthService,
    TrackingNumberService,
    OrdersService,
    AdminService,
    SellerService,
    SellerRatesService,
    WaybillsService,
    LedgerService,
    StatementService,
    AccountStatementService,
    ReceivablesService,
    WeeklyDueService,
    EarningsService,
    OrderBookService,
    CarrierGatewayService,
    NotificationsService,
    WhatsAppService,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Order matters: idempotency before the handler so a duplicate never
    // reaches business logic; serialisation last so BigInt money survives.
    // The trace id is assigned by middleware, not here — guards run before
    // interceptors, and an auth rejection still needs a traceable id.
    { provide: APP_INTERCEPTOR, useClass: MaintenanceInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: SerialiseInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TraceMiddleware).forRoutes('*');
  }
}
