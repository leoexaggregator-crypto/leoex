import { Injectable, Logger } from '@nestjs/common';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { decideDispatch, render, type Audience, type TemplateRow } from './template.js';
import { allowedSmsEndpoint, ALLOWED_SMS_HOSTS, DEFAULT_SMS_ENDPOINT, sendSms, type SmsConfig } from './sms.js';
import { sendPush, sendPushTo, type PushConfig } from './push.js';

const STATUS_EVENT: Partial<Record<ShipmentStatus, string>> = {
  PICKED_UP: 'shipment.picked_up',
  IN_TRANSIT: 'shipment.in_transit',
  OUT_FOR_DELIVERY: 'shipment.out_for_delivery',
  DELIVERY_ATTEMPTED: 'shipment.delivery_attempted',
  DELIVERED: 'shipment.delivered',
  FAILED: 'shipment.failed',
  RETURNING: 'return.initiated',
};

type Values = Record<string, string | number | null | undefined>;

/** Replaces every 4–8 digit run — a one-time code in any of our templates — with bullets. */
export const redactCodes = (body: string): string => body.replace(/\d{4,8}/g, '••••••');

/**
 * Turns platform events into messages.
 *
 * Rules (which events go to whom on which channel), templates (the words) and
 * gateway settings (sender id, token) are all database rows, so operations
 * can change any of them without a deployment. Every attempt — sent,
 * suppressed or failed — is a `notifications` row, because "did the customer
 * get the SMS?" is the first question support is asked.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ═══ Gateway ════════════════════════════════════════════════════════════

  async smsConfig(): Promise<SmsConfig & { enabled: boolean }> {
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['sms.enabled', 'sms.endpoint', 'sms.senderId', 'sms.apiToken'] } } });
    const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
    let endpoint = get('sms.endpoint') || DEFAULT_SMS_ENDPOINT;
    if (!allowedSmsEndpoint(endpoint)) {
      this.logger.warn(`sms.endpoint "${endpoint}" is not one of ${ALLOWED_SMS_HOSTS.join(', ')} over https — using the default instead`);
      endpoint = DEFAULT_SMS_ENDPOINT;
    }
    return {
      enabled: get('sms.enabled') === 'true',
      endpoint,
      senderId: get('sms.senderId') || 'LeoEx',
      apiToken: process.env.SMS_API_TOKEN || process.env.TEXTLK_API_TOKEN || get('sms.apiToken'),
    };
  }

  /** Sends one SMS and records it. `force` skips the enabled switch (used by the admin test button). */
  async sms(to: string, message: string, meta: { event: string; userId?: bigint | null; recipientId?: bigint | null; payload?: unknown; force?: boolean }): Promise<{ ok: boolean; error: string | null; id: string }> {
    const cfg = await this.smsConfig();
    // A one-time code is only ever meant for the phone it was sent to; the
    // stored copy keeps the wording for support and loses the code.
    const body = meta.event.startsWith('security.') ? redactCodes(message) : message;
    if (!cfg.enabled && !meta.force) {
      const row = await this.record({ ...meta, target: to, body, status: 'FAILED', error: 'SMS sending is switched off (sms.enabled)' });
      return { ok: false, error: 'SMS sending is switched off', id: row.id.toString() };
    }
    const result = await sendSms(cfg, to, message, (url, init) => fetch(url, init));
    const row = await this.record({ ...meta, target: to, body, status: result.ok ? 'SENT' : 'FAILED', providerRef: result.providerRef, error: result.error, raw: result.raw });
    if (!result.ok) this.logger.warn(`SMS to ${to} for ${meta.event} failed: ${result.error}`);
    return { ok: result.ok, error: result.error, id: row.id.toString() };
  }

  /**
   * Sends a row a bulk send queued earlier. The row is claimed first
   * (`providerRef` null → "sending") so a second worker, or a "send the rest"
   * press while the first run is still going, can never text it twice. A row
   * left on "sending" by a restart is not retried: whether it went out is
   * unknown, and a repeat costs money and annoys the seller.
   */
  async sendQueuedSms(id: bigint): Promise<boolean> {
    const claimed = await this.prisma.notification.updateMany({ where: { id, channel: 'SMS', status: 'QUEUED', providerRef: null }, data: { providerRef: 'sending' } });
    if (claimed.count === 0) return false;
    const row = await this.prisma.notification.findUniqueOrThrow({ where: { id } });
    const cfg = await this.smsConfig();
    if (!cfg.enabled) {
      await this.prisma.notification.update({ where: { id }, data: { status: 'FAILED', providerRef: null, errorMessage: 'SMS sending is switched off (sms.enabled)' } });
      return false;
    }
    const result = await sendSms(cfg, row.target ?? '', row.body ?? '', (url, init) => fetch(url, init));
    await this.prisma.notification.update({
      where: { id },
      data: { status: result.ok ? 'SENT' : 'FAILED', providerRef: result.providerRef, errorMessage: result.error, sentAt: result.ok ? new Date() : null },
    });
    if (!result.ok) this.logger.warn(`SMS to ${row.target} for ${row.event} failed: ${result.error}`);
    return result.ok;
  }

  private record(input: { event: string; target: string; body: string; status: 'SENT' | 'FAILED' | 'QUEUED'; userId?: bigint | null; recipientId?: bigint | null; providerRef?: string | null; error?: string | null; payload?: unknown; raw?: unknown }) {
    return this.prisma.notification.create({
      data: {
        companyId: 1, userId: input.userId ?? null, recipientId: input.recipientId ?? null,
        event: input.event, channel: 'SMS', target: input.target, body: input.body,
        status: input.status, providerRef: input.providerRef ?? null, errorMessage: input.error ?? null,
        segments: Math.max(1, Math.ceil(input.body.length / 160)),
        sentAt: input.status === 'SENT' ? new Date() : null,
        payload: (input.payload ?? (input.raw != null ? { provider: input.raw } : undefined)) as never,
      },
    });
  }

  async pushConfig(): Promise<PushConfig & { enabled: boolean; provider: string }> {
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['push.enabled', 'push.provider', 'push.appId', 'push.apiKey'] } } });
    const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
    return { enabled: get('push.enabled') === 'true', provider: get('push.provider') || 'onesignal', appId: get('push.appId'), apiKey: process.env.ONESIGNAL_API_KEY || get('push.apiKey') };
  }

  /** Push to every device signed in as any of the users. Recorded once per user. */
  async push(userIds: readonly bigint[], message: { title: string; body: string; data?: Record<string, unknown>; url?: string | null; imageUrl?: string | null }, meta: { event: string; payload?: unknown; force?: boolean; app?: string }): Promise<{ ok: boolean; error: string | null; recipients: number | null }> {
    const cfg = await this.pushConfig();
    const ids = [...new Set(userIds.map((u) => u.toString()))];
    if (ids.length === 0) return { ok: false, error: 'No recipients', recipients: 0 };
    const finish = async (status: 'SENT' | 'FAILED', providerRef: string | null, error: string | null, raw?: unknown) => {
      await this.prisma.notification.createMany({
        data: ids.map((id) => ({
          companyId: 1, userId: BigInt(id), event: meta.event, channel: 'PUSH' as const, target: `external:${id}`,
          subject: message.title, body: message.body, status, providerRef, errorMessage: error,
          sentAt: status === 'SENT' ? new Date() : null, payload: (meta.payload ?? (raw != null ? { provider: raw } : undefined)) as never,
        })),
      });
    };
    if (!cfg.enabled && !meta.force) { await finish('FAILED', null, 'Push sending is switched off (push.enabled)'); return { ok: false, error: 'Push sending is switched off', recipients: 0 }; }
    let result = await sendPush(cfg, ids, message, (url, init) => fetch(url, init));
    // A phone that subscribed before the app linked it to the user has no
    // external id yet; the app also registers its subscription id with us, so
    // fall back to addressing those directly.
    if (!result.ok && /not subscribed|no recipients/i.test(result.error ?? '')) {
      const devices = await this.prisma.deviceToken.findMany({ where: { userId: { in: ids.map((i) => BigInt(i)) }, isActive: true, ...(meta.app ? { app: meta.app } : {}) }, select: { token: true } });
      if (devices.length > 0) {
        const viaSubscriptions = await sendPushTo(cfg, { subscriptionIds: devices.map((d) => d.token) }, message, (url, init) => fetch(url, init));
        if (viaSubscriptions.ok) result = viaSubscriptions;
      }
    }
    await finish(result.ok ? 'SENT' : 'FAILED', result.providerRef, result.error, result.raw);
    if (!result.ok) this.logger.warn(`Push ${meta.event} to ${ids.length} user(s) failed: ${result.error}`);
    return { ok: result.ok, error: result.error, recipients: result.recipients };
  }

  /** In-app row per user — what the bell, the notifications page and the app popup read. */
  async inApp(userIds: readonly bigint[], event: string, subject: string, body: string, payload: Record<string, unknown>): Promise<void> {
    if (userIds.length === 0) return;
    await this.prisma.notification.createMany({
      data: userIds.map((userId) => ({ companyId: 1, userId, event, channel: 'IN_APP' as const, subject, body, status: 'DELIVERED' as const, sentAt: new Date(), payload: payload as never })),
    }).catch((err) => this.logger.warn(`in-app rows for ${event}: ${(err as Error).message}`));
  }

  /** Push for one event to a set of users, gated by the PUSH rule and template for that audience. */
  private async dispatchPush(event: string, audience: Audience, userIds: readonly bigint[], values: Values, data: Record<string, unknown>, url: string | null): Promise<void> {
    try {
      if (userIds.length === 0) return;
      const [rule, template] = await Promise.all([
        this.prisma.notificationRule.findUnique({ where: { companyId_event_audience_channel: { companyId: 1, event, audience, channel: 'PUSH' } } }),
        this.prisma.notificationTemplate.findFirst({ where: { companyId: 1, event, channel: 'PUSH', isActive: true }, orderBy: { version: 'desc' } }),
      ]);
      if (!rule || !rule.isEnabled || !template) return;
      const row: TemplateRow = { event, channel: 'PUSH', locale: template.locale, subject: template.subject, body: template.body, variables: (template.variables as string[] | null) ?? [] };
      const rendered = render(row, values);
      // The subscription-id fallback must stay inside the audience's own app: a seller push never lands on the same person's customer-app phone.
      await this.push(userIds, { title: rendered.subject ?? String(values.company ?? 'LEOEX'), body: rendered.body, data: { event, ...data }, url }, { event, payload: values, app: audience === 'SELLER' ? 'seller' : audience === 'CUSTOMER' ? 'customer' : undefined });
    } catch (err) {
      this.logger.error(`dispatchPush ${event}/${audience}: ${(err as Error)?.message ?? err}`);
    }
  }

  /** Active platform staff — who an operational alert goes to when there is no one seller to tell. */
  private async adminUserIds(): Promise<bigint[]> {
    const rows = await this.prisma.user.findMany({ where: { companyId: 1, type: 'ADMIN', status: 'ACTIVE', deletedAt: null }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  private async sellerUserIds(sellerId: number): Promise<bigint[]> {
    const rows = await this.prisma.userRole.findMany({ where: { scopeType: 'SELLER', scopeId: BigInt(sellerId) }, select: { userId: true } });
    const branches = await this.prisma.branchStaff.findMany({ where: { isActive: true, branch: { sellerId } }, select: { userId: true } });
    return [...new Set([...rows, ...branches].map((r) => r.userId.toString()))].map((s) => BigInt(s));
  }

  // ═══ Event dispatch ═════════════════════════════════════════════════════

  /**
   * One event, one audience: consult the rule, render the template, apply
   * throttling, send. Missing rule or template means "not configured", which
   * is recorded once as a suppressed notification rather than thrown.
   */
  async dispatch(event: string, audience: Audience, recipient: { phone: string | null; userId?: bigint | null; recipientId?: bigint | null }, values: Values): Promise<void> {
    try {
      if (!recipient.phone) return;
      const [rule, template] = await Promise.all([
        this.prisma.notificationRule.findUnique({ where: { companyId_event_audience_channel: { companyId: 1, event, audience, channel: 'SMS' } } }),
        this.prisma.notificationTemplate.findFirst({ where: { companyId: 1, event, channel: 'SMS', isActive: true }, orderBy: { version: 'desc' } }),
      ]);
      if (!rule || !rule.isEnabled || !template) return;

      const last = await this.prisma.notification.findFirst({
        where: { event, channel: 'SMS', target: recipient.phone, status: 'SENT' }, orderBy: { createdAt: 'desc' }, select: { sentAt: true },
      });
      const decision = decideDispatch(
        { event, audience, channel: 'SMS', isEnabled: rule.isEnabled, throttleSeconds: rule.throttleSeconds, respectQuietHours: rule.respectQuietHours },
        { optedOut: false, lastSentAt: last?.sentAt ?? null, now: new Date(), localHour: new Date().getUTCHours() + 5, quietHours: null },
      );
      if (decision.kind !== 'SEND') return;

      const row: TemplateRow = { event, channel: 'SMS', locale: template.locale, subject: template.subject, body: template.body, variables: (template.variables as string[] | null) ?? [] };
      const rendered = render(row, values);
      if (rendered.missing.length > 0) {
        this.logger.warn(`Template ${event}/SMS is missing ${rendered.missing.join(', ')} — sent with gaps`);
      }
      await this.sms(recipient.phone, rendered.body, { event, userId: recipient.userId, recipientId: recipient.recipientId, payload: values });
    } catch (err) {
      // Notifications never break the operation that triggered them.
      this.logger.error(`dispatch ${event}/${audience}: ${(err as Error)?.message ?? err}`);
    }
  }

  private async companyName(): Promise<string> {
    const s = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'company.name' } } });
    return s?.value ? String(s.value) : 'LEOEX';
  }

  private async shipmentValues(shipmentId: bigint) {
    const s = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: { trackingNumber: true, destAddress: true, courier: { select: { name: true, discloseToCustomer: true } }, order: { include: { seller: { select: { businessName: true, phone: true } }, recipient: { select: { id: true, name: true, phone: true } }, customer: { select: { name: true } } } } },
    });
    if (!s) return null;
    const company = await this.companyName();
    const tn = s.trackingNumber?.number ?? String(s.id);
    const cod = Number(s.codAmountMinor) / 100;
    return {
      shipment: s,
      values: {
        company, tracking_number: tn, track_url: `https://leoex.lk/track/${tn}`,
        recipient_name: s.destAddress.contactName ?? s.order.recipient.name,
        // Who handed the parcel over. Blank on orders booked before customers
        // were recorded — a template using it must still render.
        customer_name: s.order.customer?.name ?? '',
        seller_name: s.order.seller.businessName,
        courier: s.courier?.discloseToCustomer ? s.courier.name : company,
        cod_amount: cod > 0 ? `Rs. ${cod.toLocaleString('en-LK', { minimumFractionDigits: 2 })}` : 'Rs. 0.00 (prepaid)',
        status: STATUS_META[s.status as ShipmentStatus]?.label ?? s.status,
      } satisfies Values,
    };
  }

  /** Customer SMS for a shipment status that has just been applied. */
  async shipmentStatus(shipmentId: bigint, status: ShipmentStatus): Promise<void> {
    const event = STATUS_EVENT[status];
    if (!event) return;
    const ctx = await this.shipmentValues(shipmentId);
    if (!ctx) return;
    const recipientPhone = ctx.shipment.destAddress.contactPhone ?? ctx.shipment.order.recipient.phone;
    await this.dispatch(event, 'CUSTOMER', { phone: recipientPhone, recipientId: ctx.shipment.order.recipient.id }, ctx.values);
    await this.dispatch(event, 'SELLER', { phone: ctx.shipment.order.seller.phone }, ctx.values);
    const sellerUsers = await this.sellerUserIds(ctx.shipment.order.sellerId);
    const link = `/seller/shipments/${ctx.values.tracking_number}`;
    await this.inApp(sellerUsers, event, `${STATUS_META[status].label} — ${ctx.values.tracking_number}`,
      `${ctx.values.tracking_number} to ${ctx.values.recipient_name}: ${STATUS_META[status].label}${status === 'DELIVERED' && ctx.shipment.codAmountMinor > 0n ? ` · COD ${ctx.values.cod_amount} collected` : ''}`,
      { tracking_number: ctx.values.tracking_number, status, link });
    await this.dispatchPush(event, 'SELLER', sellerUsers, ctx.values, { tracking_number: ctx.values.tracking_number, status, link }, `https://leoex.lk${link}`);
  }

  /**
   * A one-off note to everyone who works this seller's parcels — a cancellation
   * decision, a carrier waybill landing. In-app plus push where a template for
   * the event exists; silent when it does not, because these are operational
   * courtesies and a missing template must never break the operation.
   */
  async sellerNote(shipmentId: bigint, event: string, subject: string, body: string, data: Record<string, unknown>): Promise<void> {
    const ctx = await this.shipmentValues(shipmentId);
    if (!ctx) return;
    const sellerUsers = await this.sellerUserIds(ctx.shipment.order.sellerId);
    await this.inApp(sellerUsers, event, subject, body, data);
    const link = typeof data.link === 'string' ? data.link : null;
    await this.dispatchPush(event, 'SELLER', sellerUsers, { ...ctx.values, subject, body }, data, link ? `https://leoex.lk${link}` : null);
  }

  async orderCreated(shipmentId: bigint): Promise<void> {
    const ctx = await this.shipmentValues(shipmentId);
    if (!ctx) return;
    const recipientPhone = ctx.shipment.destAddress.contactPhone ?? ctx.shipment.order.recipient.phone;
    await this.dispatch('order.created', 'CUSTOMER', { phone: recipientPhone, recipientId: ctx.shipment.order.recipient.id }, ctx.values);
    const sellerUsers = await this.sellerUserIds(ctx.shipment.order.sellerId);
    const link = `/seller/shipments/${ctx.values.tracking_number}`;
    await this.inApp(sellerUsers, 'order.created', `Booked — ${ctx.values.tracking_number}`, `${ctx.values.tracking_number} to ${ctx.values.recipient_name} is booked with ${ctx.values.courier}.`, { tracking_number: ctx.values.tracking_number, link });
    await this.dispatchPush('order.created', 'SELLER', sellerUsers, ctx.values, { tracking_number: ctx.values.tracking_number, link }, `https://leoex.lk${link}`);
  }

  /**
   * A booking we could not price, and the two people who need to know.
   *
   * The sender gets a plain SMS with the reference, because the alternative is
   * a customer who walked out of the shop believing their parcel was booked.
   * The message is written here rather than driven from a template: a parked
   * booking is exactly when notification configuration cannot be relied on,
   * and this one must not go missing because nobody made a template for it.
   *
   * Staff get the in-app alert that puts it on the review queue.
   */
  async orderDraftSaved(draftId: bigint): Promise<void> {
    const draft = await this.prisma.orderDraft.findUnique({
      where: { id: draftId },
      include: { seller: { select: { id: true, businessName: true, phone: true } } },
    });
    if (!draft) return;
    const company = await this.companyName();
    const payload = draft.payload as { customer?: { phone?: string | null; name?: string | null } | null } | null;
    const senderPhone = payload?.customer?.phone ?? null;
    const reference = `PND-${draft.id}`;

    if (senderPhone) {
      await this.sms(
        senderPhone,
        // Deliberately does not say why. A booking can be parked because a town
        // is unmapped or because the shop is over its credit limit, and the
        // second is between us and the shop — not something to text to their
        // customer.
        `${company}: We have your parcel booking for ${draft.recipientName}${draft.cityLabel ? ` (${draft.cityLabel})` : ''}. Reference ${reference}. We are confirming it now and will text your tracking number shortly.`,
        { event: 'order.pending_review', payload: { reference, draft_id: draft.id.toString() } },
      );
    }

    const link = '/admin/pending-orders';
    const staff = await this.adminUserIds();
    await this.inApp(
      staff, 'order.pending_review', `Pending booking ${reference}`,
      `${draft.seller.businessName}: ${draft.recipientName}${draft.cityLabel ? ` — ${draft.cityLabel}` : ''} could not be priced (${draft.reason}).`,
      { draft_id: draft.id.toString(), link },
    );
    await this.inApp(
      await this.sellerUserIds(draft.sellerId), 'order.pending_review', `Pending booking ${reference}`,
      `${draft.recipientName}${draft.cityLabel ? ` — ${draft.cityLabel}` : ''} is saved but not booked yet: ${draft.reason}. Our team is on it.`,
      { draft_id: draft.id.toString(), link: '/seller/shipments' },
    );
  }

  /** Booked at last — the sender who was told "shortly" gets told. */
  async orderDraftConverted(draftId: bigint): Promise<void> {
    const draft = await this.prisma.orderDraft.findUnique({ where: { id: draftId } });
    if (!draft || !draft.convertedTrackingNumber) return;
    const payload = draft.payload as { customer?: { phone?: string | null } | null } | null;
    const senderPhone = payload?.customer?.phone ?? null;
    if (!senderPhone) return;
    const company = await this.companyName();
    await this.sms(
      senderPhone,
      `${company}: Your booking PND-${draft.id} for ${draft.recipientName} is confirmed. Tracking number ${draft.convertedTrackingNumber}. Track it at https://leoex.lk/track/${draft.convertedTrackingNumber}`,
      { event: 'order.pending_confirmed', payload: { draft_id: draft.id.toString(), tracking_number: draft.convertedTrackingNumber } },
    );
  }

  async sellerStatus(sellerId: number, status: 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED', reason: string | null): Promise<void> {
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId }, select: { businessName: true, ownerName: true, phone: true } });
    if (!seller) return;
    const company = await this.companyName();
    const values = { company, seller_name: seller.businessName, owner_name: seller.ownerName, reason: reason ?? 'no reason given', login_url: 'https://leoex.lk/login' };
    await this.dispatch(`seller.${status.toLowerCase()}`, 'SELLER', { phone: seller.phone }, values);
    await this.dispatchPush(`seller.${status.toLowerCase()}`, 'SELLER', await this.sellerUserIds(sellerId), values, { status }, 'https://leoex.lk/seller/onboarding');
  }
}
