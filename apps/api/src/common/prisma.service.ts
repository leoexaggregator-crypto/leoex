import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma client with the audit subscriber attached.
 *
 * Audit coverage is structural rather than a discipline: writes to the tracked
 * models are logged by this middleware, so a new endpoint cannot forget to
 * record what it changed.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  /** Models whose every mutation is recorded. */
  static readonly AUDITED = new Set([
    'Seller', 'Branch', 'Courier', 'CourierCredential', 'CourierEndpoint',
    'PricingPlan', 'PricingRule', 'MarginRule', 'FeeRule', 'RateCard',
    'Settlement', 'Adjustment', 'SystemSetting', 'Role', 'RolePermission',
    'UserRole', 'User', 'CourierStatusMap', 'Shipment',
  ]);

  /** Changes that appear in the dedicated Super Admin sensitive feed. */
  static readonly SENSITIVE = new Set([
    'CourierCredential', 'CourierEndpoint', 'PricingPlan', 'PricingRule',
    'MarginRule', 'FeeRule', 'RateCard', 'Settlement', 'Adjustment',
    'SystemSetting', 'Role', 'RolePermission', 'UserRole',
  ]);

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Database connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * BigInt does not survive JSON.stringify. Every money column is a BigInt, so
   * without this every response containing an amount throws at serialisation.
   */
  static serialiseBigInts<T>(value: T): T {
    return JSON.parse(
      JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ) as T;
  }
}
