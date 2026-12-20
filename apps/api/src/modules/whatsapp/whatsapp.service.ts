/**
 * The WhatsApp bridge: drains the dispatch outbox, and fronts the three calls
 * we make to the service on webchat.lk.
 *
 * There is no queue infrastructure in this platform and none is needed to be
 * correct: the outbox row is the queue, a timer drains it, and a crash mid-call
 * leaves a row the next pass picks up. The same shape as the carrier sync loop,
 * for the same reason.
 *
 * Rate: the service allows 60 requests a minute across every endpoint. One pass
 * every 15 seconds sends at most 15, which leaves headroom for health checks
 * and staff messages, and a 429 is treated as "come back later" rather than an
 * error.
 */
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ShipmentStatus } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { maskPhone } from '../../common/phone.js';
import { buildDelivery, DELIVERY_INCLUDE } from './delivery-payload.js';
import {
  classifyStatusResponse, getHealth, postMessage, postStatusChange,
  type RawResponse, type WhatsAppFetch,
} from './whatsapp-client.js';
import { readWhatsAppConfig, type WhatsAppConfig } from './whatsapp.config.js';
import { isServiceStatus } from './whatsapp-status.js';
import { queueWhatsAppStatus } from './whatsapp-queue.js';

/**
 * Retry schedule for a 5xx, a timeout or a rate cap. Six attempts spread over
 * about two hours: long enough to ride out a restart of the WhatsApp service,
 * short enough that a message about a parcel is still worth sending when it
 * finally lands.
 */
export const BACKOFF_MS: readonly number[] = [60_000, 180_000, 600_000, 1_800_000, 3_600_000];
export const MAX_ATTEMPTS = 6;

export function backoffFor(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!;
}

const BATCH = 15;
const HEALTH_CACHE_MS = 60_000;
const SWEEP_EVERY_MS = 300_000;

export interface HealthSnapshot {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly whatsapp_status: string | null;
  readonly connected_number: string | null;
  readonly error: string | null;
  readonly checked_at: string;
}

@Injectable()
export class WhatsAppService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WhatsAppService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private health: { snapshot: HealthSnapshot; at: number } | null = null;
  private lastSweepAt = 0;

  /** Replaced in tests so the dispatcher can be driven without a network. */
  private fetchImpl: WhatsAppFetch = (url, init) => fetch(url, init) as unknown as ReturnType<WhatsAppFetch>;

  constructor(private readonly prisma: PrismaService) {}

  config(): WhatsAppConfig {
    return readWhatsAppConfig();
  }

  onModuleInit(): void {
    const every = Number(process.env.WHATSAPP_DISPATCH_INTERVAL_MS ?? 15_000);
    if (!every || process.env.NODE_ENV === 'test') return;
    const config = this.config();
    if (!config.enabled) {
      this.logger.log('WhatsApp bridge is idle — WHATSAPP_INBOUND_TOKEN is not set (or WHATSAPP_ENABLED=false)');
      return;
    }
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref();
    this.logger.log(`WhatsApp dispatch every ${every} ms → ${config.baseUrl}`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Overlapping calls coalesce, so a slow pass never stacks up. */
  async tick(): Promise<{ sent: number; skipped: number; failed: number; requeued: number; swept: number }> {
    if (this.busy) return { sent: 0, skipped: 0, failed: 0, requeued: 0, swept: 0 };
    this.busy = true;
    try {
      let swept = 0;
      if (Date.now() - this.lastSweepAt > SWEEP_EVERY_MS) {
        this.lastSweepAt = Date.now();
        swept = await this.sweep();
      }
      const drained = await this.drain(BATCH);
      return { ...drained, swept };
    } catch (err) {
      this.logger.error(`WhatsApp dispatch failed: ${(err as Error)?.message ?? err}`);
      return { sent: 0, skipped: 0, failed: 0, requeued: 0, swept: 0 };
    } finally {
      this.busy = false;
    }
  }

  // ═══ Outbox ═════════════════════════════════════════════════════════════

  async drain(limit = BATCH): Promise<{ sent: number; skipped: number; failed: number; requeued: number }> {
    const config = this.config();
    const result = { sent: 0, skipped: 0, failed: 0, requeued: 0 };
    if (!config.enabled) return result;

    const due = await this.prisma.whatsAppDispatch.findMany({
      where: { status: 'QUEUED', nextAttemptAt: { lte: new Date() } },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, shipmentId: true, trackingNumber: true, serviceStatus: true, attempts: true },
    });

    for (const row of due) {
      if (!row.serviceStatus || !isServiceStatus(row.serviceStatus)) {
        await this.finish(row.id, { status: 'SKIPPED', skipReason: 'No service status on the row' });
        result.skipped += 1;
        continue;
      }
      const attempt = row.attempts + 1;
      // Claimed by pushing the next attempt out before the call: if this
      // process dies mid-request the row is retried later rather than hammered
      // or lost, and two passes can never send the same row.
      const claimed = await this.prisma.whatsAppDispatch.updateMany({
        where: { id: row.id, status: 'QUEUED' },
        data: { attempts: attempt, nextAttemptAt: new Date(Date.now() + backoffFor(attempt)) },
      });
      if (claimed.count === 0) continue;

      // A later status for the same parcel that has already gone out makes this
      // one stale: telling someone their parcel is in transit after telling
      // them it was delivered is worse than saying nothing.
      const superseded = await this.prisma.whatsAppDispatch.count({
        where: { shipmentId: row.shipmentId, id: { gt: row.id }, status: 'SENT' },
      });
      if (superseded > 0) {
        await this.finish(row.id, { status: 'SKIPPED', skipReason: 'A later status for this parcel was already sent' });
        result.skipped += 1;
        continue;
      }

      const delivery = await this.deliveryFor(row.shipmentId);
      // The service trusts our payload: when a `delivery` travels with the
      // push it never looks the tracking number up, so a row whose number does
      // not belong to its shipment would send a true-looking message about the
      // wrong parcel. Rows written by this app always agree — one that does not
      // was hand-written or corrupted, and is refused rather than sent.
      if (delivery?.tracking_number && delivery.tracking_number !== row.trackingNumber) {
        await this.finish(row.id, {
          status: 'FAILED',
          errorMessage: `Row says ${row.trackingNumber} but shipment ${row.shipmentId} is ${delivery.tracking_number} — not sent`,
        });
        this.logger.error(`WhatsApp dispatch ${row.id} refused: ${row.trackingNumber} does not belong to shipment ${row.shipmentId}`);
        result.failed += 1;
        continue;
      }
      const response = await postStatusChange(
        config,
        { tracking_number: row.trackingNumber, status: row.serviceStatus, ...(delivery ? { delivery } : {}) },
        this.fetchImpl,
      );
      const outcome = classifyStatusResponse(response);

      switch (outcome.kind) {
        case 'SENT':
          await this.finish(row.id, { status: 'SENT', messageId: outcome.messageId, sentAt: new Date() });
          result.sent += 1;
          break;
        case 'SKIPPED':
          // The service decided not to send: switched off, duplicate,
          // rate-capped, no template or no phone number. Not an error.
          await this.finish(row.id, { status: 'SKIPPED', skipReason: outcome.reason });
          result.skipped += 1;
          break;
        case 'FAILED':
          await this.finish(row.id, { status: 'FAILED', errorMessage: outcome.error });
          this.logger.warn(`WhatsApp ${row.trackingNumber} ${row.serviceStatus}: ${outcome.error}`);
          result.failed += 1;
          break;
        case 'RETRY':
          if (attempt >= MAX_ATTEMPTS) {
            await this.finish(row.id, { status: 'FAILED', errorMessage: `${outcome.error} (gave up after ${attempt} attempts)` });
            this.logger.error(`WhatsApp ${row.trackingNumber} ${row.serviceStatus} abandoned: ${outcome.error}`);
            result.failed += 1;
          } else {
            await this.prisma.whatsAppDispatch.update({ where: { id: row.id }, data: { errorMessage: outcome.error } });
            result.requeued += 1;
          }
          break;
      }
    }
    return result;
  }

  private finish(
    id: bigint,
    data: { status: 'SENT' | 'SKIPPED' | 'FAILED'; messageId?: string | null; skipReason?: string; errorMessage?: string; sentAt?: Date },
  ) {
    return this.prisma.whatsAppDispatch.update({ where: { id }, data });
  }

  /**
   * The full delivery record travels with the status change, so the service
   * never has to call back for it — one round trip instead of two, and the
   * message still goes out if this app is briefly unreachable.
   */
  private async deliveryFor(shipmentId: bigint) {
    try {
      const row = await this.prisma.shipment.findUnique({ where: { id: shipmentId }, include: DELIVERY_INCLUDE });
      return row ? buildDelivery(row) : null;
    } catch (err) {
      // Worth sending the bare status change rather than nothing at all.
      this.logger.warn(`delivery payload for shipment ${shipmentId}: ${(err as Error)?.message ?? err}`);
      return null;
    }
  }

  /**
   * Safety net for a status change that reached the database without reaching
   * the queue — a code path added later that forgets to enqueue, or a row
   * written by hand during an incident.
   *
   * It only looks at parcels the bridge already knows (at least one dispatch
   * row), which is what stops it from announcing the entire history of the
   * platform the first time it runs: every parcel booked from now on gets its
   * first row at confirmation.
   */
  async sweep(limit = 100): Promise<number> {
    const since = new Date(Date.now() - 12 * 3_600_000);
    const recent = await this.prisma.whatsAppDispatch.findMany({
      where: { shipment: { lastEventAt: { gt: since } } },
      distinct: ['shipmentId'],
      orderBy: { id: 'desc' },
      take: limit,
      select: {
        shipmentId: true, internalStatus: true,
        shipment: { select: { status: true, lastEventAt: true, trackingNumber: { select: { number: true } } } },
      },
    });
    let queued = 0;
    for (const row of recent) {
      if (row.shipment.status === row.internalStatus) continue;
      const number = row.shipment.trackingNumber?.number;
      if (!number) continue;
      // Through the same helper every other caller uses, so one mapping table
      // decides what is announced no matter who noticed the change.
      const result = await queueWhatsAppStatus(this.prisma, {
        shipmentId: row.shipmentId,
        status: row.shipment.status as ShipmentStatus,
        occurredAt: row.shipment.lastEventAt ?? undefined,
        trackingNumber: number,
      });
      if (result === 'QUEUED') queued += 1;
    }
    if (queued > 0) {
      this.logger.warn(`Reconciliation queued ${queued} WhatsApp status change(s) nothing had enqueued`);
    }
    return queued;
  }

  // ═══ The service's own endpoints ═════════════════════════════════════════

  /**
   * Is WhatsApp actually connected? Cached for a minute: this feeds a status
   * indicator that several staff screens poll, and the 60-per-minute cap is
   * shared with the notifications that matter.
   */
  async healthSnapshot(force = false): Promise<HealthSnapshot> {
    const config = this.config();
    if (!force && this.health && Date.now() - this.health.at < HEALTH_CACHE_MS) return this.health.snapshot;
    if (!config.inboundToken) {
      return {
        ok: false, configured: false, enabled: false, connected: false,
        whatsapp_status: null, connected_number: null,
        error: 'WHATSAPP_INBOUND_TOKEN is not set', checked_at: new Date().toISOString(),
      };
    }
    const response = await getHealth(config, this.fetchImpl);
    const body = (typeof response.body === 'object' && response.body !== null ? response.body : {}) as Record<string, unknown>;
    const number = typeof body.connected_number === 'string' ? body.connected_number : null;
    const snapshot: HealthSnapshot = {
      ok: response.status != null && response.status < 400 && body.ok !== false,
      configured: true,
      enabled: config.enabled,
      connected: body.connected === true,
      whatsapp_status: typeof body.whatsapp_status === 'string' ? body.whatsapp_status : null,
      // Our own number, not a customer's — but masked anyway, because this
      // lands in logs and screenshots.
      connected_number: number ? maskPhone(number) : null,
      error: response.networkError ?? (response.status != null && response.status >= 400 ? `HTTP ${response.status}` : null),
      checked_at: new Date().toISOString(),
    };
    this.health = { snapshot, at: Date.now() };
    return snapshot;
  }

  /**
   * One message typed by staff — the "message this customer" button.
   *
   * The phone number comes from the parcel whenever a tracking number is
   * given, so the button cannot be used to message an arbitrary number.
   */
  async sendMessage(input: { message: string; trackingNumber?: string | null; phone?: string | null }): Promise<{
    ok: boolean; messageId: string | null; error: string | null; skipped: string | null;
  }> {
    const config = this.config();
    let phone = input.phone?.trim() ?? null;
    let recipientId: bigint | null = null;

    if (input.trackingNumber) {
      const row = await this.prisma.trackingNumber.findFirst({
        where: { number: input.trackingNumber },
        select: { shipment: { select: { destAddress: { select: { contactPhone: true } }, order: { select: { recipient: { select: { id: true, phone: true } } } } } } },
      });
      const shipment = row?.shipment;
      if (!shipment) return { ok: false, messageId: null, error: 'Unknown tracking number', skipped: null };
      phone = shipment.destAddress.contactPhone?.trim() || shipment.order.recipient.phone;
      recipientId = shipment.order.recipient.id;
    }
    if (!phone) return { ok: false, messageId: null, error: 'No phone number for this parcel', skipped: null };

    const response: RawResponse = await postMessage(
      config,
      { phone, message: input.message, ...(input.trackingNumber ? { tracking_number: input.trackingNumber } : {}) },
      this.fetchImpl,
    );
    const outcome = classifyStatusResponse(response);
    const ok = outcome.kind === 'SENT';
    // Recorded like every other message we send, because "did the customer get
    // it?" is the first question support is asked.
    await this.prisma.notification.create({
      data: {
        companyId: 1, recipientId, event: 'whatsapp.manual', channel: 'WHATSAPP',
        target: phone, body: input.message,
        status: ok ? 'SENT' : 'FAILED',
        providerRef: outcome.kind === 'SENT' ? outcome.messageId : null,
        errorMessage: outcome.kind === 'SENT' ? null : ('error' in outcome ? outcome.error : outcome.reason),
        sentAt: ok ? new Date() : null,
        payload: { tracking_number: input.trackingNumber ?? null } as never,
      },
    }).catch((err) => this.logger.warn(`recording WhatsApp message to ${maskPhone(phone!)}: ${(err as Error).message}`));

    if (!ok) this.logger.warn(`WhatsApp message to ${maskPhone(phone)} not sent: ${'error' in outcome ? outcome.error : outcome.reason}`);
    return {
      ok,
      messageId: outcome.kind === 'SENT' ? outcome.messageId : null,
      error: outcome.kind === 'FAILED' || outcome.kind === 'RETRY' ? outcome.error : null,
      skipped: outcome.kind === 'SKIPPED' ? outcome.reason : null,
    };
  }

  /** Recent dispatches for one parcel or the whole queue — the ops view. */
  async recentDispatches(trackingNumber?: string | null, take = 50) {
    const rows = await this.prisma.whatsAppDispatch.findMany({
      where: trackingNumber ? { trackingNumber } : {},
      orderBy: { id: 'desc' }, take,
      select: {
        id: true, trackingNumber: true, internalStatus: true, serviceStatus: true, status: true,
        attempts: true, messageId: true, skipReason: true, errorMessage: true,
        occurredAt: true, sentAt: true, createdAt: true, nextAttemptAt: true,
      },
    });
    return rows.map((r) => ({
      id: r.id.toString(),
      tracking_number: r.trackingNumber,
      internal_status: r.internalStatus as ShipmentStatus,
      service_status: r.serviceStatus,
      state: r.status,
      attempts: r.attempts,
      message_id: r.messageId,
      skip_reason: r.skipReason,
      error: r.errorMessage,
      occurred_at: r.occurredAt,
      sent_at: r.sentAt,
      next_attempt_at: r.status === 'QUEUED' ? r.nextAttemptAt : null,
      created_at: r.createdAt,
    }));
  }
}
