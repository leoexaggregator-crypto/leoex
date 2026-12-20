import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service.js';
import {
  computeCheckDigit, formatTrackingNumber, normaliseTrackingNumber,
} from './tracking-number.js';

export interface TrackingNumberConfig {
  readonly prefix: string;
  readonly pad: number;
  readonly checkDigit: boolean;
}

/**
 * Allocates the master identifier.
 *
 * The number is drawn and written inside the same transaction as the shipment,
 * so a rolled-back shipment cannot leave a dangling number and a committed
 * shipment always has one. Uniqueness is enforced by the database index, not by
 * this code — application-level uniqueness checks lose races.
 *
 * Sequence gaps are expected and harmless. The number identifies a parcel; it
 * is not an audit count, and making it gapless would mean serialising every
 * booking through one lock.
 */
@Injectable()
export class TrackingNumberService {
  private readonly logger = new Logger(TrackingNumberService.name);
  private cached: { config: TrackingNumberConfig; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async config(): Promise<TrackingNumberConfig> {
    if (this.cached && Date.now() - this.cached.at < 60_000) return this.cached.config;

    const rows = await this.prisma.systemSetting.findMany({
      where: { companyId: 1, key: { in: ['tracking.prefix', 'tracking.pad', 'tracking.checkDigit'] } },
    });
    const get = (key: string) => rows.find((r) => r.key === key)?.value;

    const config: TrackingNumberConfig = {
      prefix: (get('tracking.prefix') as string) ?? 'AVC',
      pad: (get('tracking.pad') as number) ?? 6,
      checkDigit: (get('tracking.checkDigit') as boolean) ?? false,
    };
    this.cached = { config, at: Date.now() };
    return config;
  }

  /**
   * Issues a number inside the caller's transaction.
   *
   * Called before the carrier is contacted — deliberately. If a carrier is down
   * the shipment still exists, the seller still has a number and a printable
   * label, and the booking retries in the background.
   */
  async issue(
    tx: Prisma.TransactionClient,
    options: { companyId?: number; at?: Date } = {},
  ): Promise<{ number: string; normalised: string; sequence: bigint; year: number }> {
    const config = await this.config();
    const at = options.at ?? new Date();
    const year = at.getUTCFullYear();

    // Casts are load-bearing: the function is declared (TEXT, INT), and the
    // driver sends a JS number as bigint, so without ::int Postgres reports
    // "function avc_next_tracking_sequence(text, bigint) does not exist".
    const [row] = await tx.$queryRaw<{ next: bigint }[]>`
      SELECT avc_next_tracking_sequence(${config.prefix}::text, ${year}::int) AS next
    `;
    if (!row) throw new Error('Tracking sequence allocator returned nothing');

    const sequence = BigInt(row.next);
    const number = formatTrackingNumber(config.prefix, year, sequence, {
      pad: config.pad,
      checkDigit: config.checkDigit,
    });

    await tx.trackingNumber.create({
      data: {
        companyId: options.companyId ?? 1,
        number,
        normalised: normaliseTrackingNumber(number),
        prefix: config.prefix,
        year,
        sequence,
        checkDigit: config.checkDigit ? computeCheckDigit(year, sequence) : null,
      },
    });

    return { number, normalised: normaliseTrackingNumber(number), sequence, year };
  }

  /** Resolves whatever the user typed to a shipment. */
  async resolve(input: string): Promise<{ shipmentId: bigint; number: string } | null> {
    const normalised = normaliseTrackingNumber(input);
    if (!normalised) return null;

    const row = await this.prisma.trackingNumber.findUnique({
      where: { normalised },
      select: { shipmentId: true, number: true },
    });
    if (row?.shipmentId) return { shipmentId: row.shipmentId, number: row.number };

    // Fall back to a carrier AWB so that support staff pasting what a carrier
    // gave them still lands on the right parcel.
    const external = await this.prisma.externalTrackingNumber.findFirst({
      where: { awb: input.trim() },
      select: { shipmentId: true, shipment: { select: { trackingNumber: { select: { number: true } } } } },
    });
    if (external?.shipment.trackingNumber) {
      return { shipmentId: external.shipmentId, number: external.shipment.trackingNumber.number };
    }
    return null;
  }
}
