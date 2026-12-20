/**
 * What the WhatsApp service is allowed to read.
 *
 * Four lookups and a reachability probe, mounted under
 * `/v1/integrations/whatsapp`, behind a shared bearer token. They answer in the
 * service's own field names — see `delivery-payload.ts` — because it maps by
 * name and a rename on our side would silently blank a message.
 *
 * Phone matching is the one thing that has to be got exactly right: the service
 * sends international digits with no plus (`94771234567`), while rows here hold
 * `0771234567`, `+94 77 123 4567` and everything in between depending on when
 * and by whom they were typed. Both sides are normalised and the lookup asks
 * for every shape the same number can have been stored in — a raw string
 * comparison would miss every single time.
 */
import {
  Controller, Get, Head, Logger, NotFoundException, Param, Query, UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ShipmentStatus } from '@avc/shared-types';
import { Public } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { maskPhone, phoneVariants } from '../../common/phone.js';
import { normaliseMsisdn } from '../notifications/sms.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import { buildDelivery, DELIVERY_INCLUDE, type DeliveryPayload } from './delivery-payload.js';
import { ACTIVE_STATUSES } from './whatsapp-status.js';
import { WhatsAppTokenGuard } from './whatsapp.guard.js';

const MAX_LIST = 50;
const DEFAULT_LIST = 20;

/**
 * Every stored shape of the number the service asked about.
 *
 * `94771234567` → `0771234567` first (the form new rows are written in), then
 * out to the variants, so a row created in any era still matches.
 */
export function phoneLookupValues(input: string): string[] {
  // `phoneVariants` keeps the caller's raw string as one of the candidates,
  // which is right for a number typed by a person and wrong for anything that
  // is not a number at all — `phone=hello` must look nothing up, not look up a
  // row whose phone column literally says "hello".
  if ((input ?? '').replace(/[^\d]/g, '').length < 7) return [];
  const international = normaliseMsisdn(input);
  const values = new Set<string>(phoneVariants(input));
  if (international) for (const v of phoneVariants(international)) values.add(v);
  return [...values];
}

@Controller('v1/integrations/whatsapp')
// One guard for the whole controller: a route added here later is protected
// unless it says otherwise, rather than open unless somebody remembers.
@UseGuards(WhatsAppTokenGuard)
export class WhatsAppIntegrationController {
  /**
   * Every lookup is logged, answered or not.
   *
   * The nginx location for this path has `access_log off` because the query
   * string carries a customer's phone number, so without this line a successful
   * callback from the WhatsApp service leaves no trace anywhere and "did the
   * service ever call us?" becomes unanswerable. The number is masked; the
   * question that matters is whether the request arrived and what it found.
   */
  private readonly logger = new Logger('WhatsAppLookup');

  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
  ) {}

  /**
   * Reachability probe. The service HEADs the base URL before it trusts this
   * app to answer, so it must reply without a token and must never be a 5xx —
   * including while the platform is in maintenance mode, which is why the path
   * is on the maintenance open list.
   */
  @Public()
  @Get()
  probe() {
    return { ok: true, service: 'leoex-delivery-api', endpoints: ['deliveries', 'deliveries/tracking/{tracking}', 'deliveries/order/{order}', 'customers'] };
  }

  @Public()
  @Head()
  probeHead(): void {
    // Body-less by definition; Express sends the 200 and nothing else.
  }

  /**
   * Every delivery for a phone number — the bot answering "where is my parcel?".
   *
   * Matched against the recipient of the parcel, the delivery contact recorded
   * on the parcel itself, and the sender who handed it over: a shop asking
   * about its own consignment is as likely a question as a recipient asking
   * about theirs.
   */
  @Get('deliveries')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async deliveries(
    @Query('phone') phone?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ): Promise<{ deliveries: DeliveryPayload[] }> {
    const values = phoneLookupValues(phone ?? '');
    if (values.length === 0) return { deliveries: [] };

    const wanted = (status ?? '').toLowerCase();
    const take = Math.min(Math.max(Number(limit) || DEFAULT_LIST, 1), MAX_LIST);
    const rows = await this.prisma.shipment.findMany({
      where: {
        ...(wanted === 'active' ? { status: { in: ACTIVE_STATUSES as ShipmentStatus[] } } : {}),
        ...(wanted === 'delivered' ? { status: 'DELIVERED' as const } : {}),
        OR: [
          { destAddress: { contactPhone: { in: values } } },
          { order: { recipient: { phone: { in: values } } } },
          { order: { customer: { phone: { in: values } } } },
        ],
      },
      orderBy: [{ lastEventAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take,
      include: DELIVERY_INCLUDE,
    });
    this.logger.log(`deliveries phone=${maskPhone(phone)} status=${wanted || 'any'} → ${rows.length}`);
    return { deliveries: rows.map(buildDelivery) };
  }

  /** One delivery by our tracking number — or by the carrier's own waybill. */
  @Get('deliveries/tracking/:tracking')
  async byTracking(@Param('tracking') tracking: string): Promise<DeliveryPayload> {
    const resolved = await this.tracking.resolve(tracking);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No delivery with that tracking number' });
    const row = await this.prisma.shipment.findUnique({ where: { id: resolved.shipmentId }, include: DELIVERY_INCLUDE });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No delivery with that tracking number' });
    this.logger.log(`tracking ${resolved.number} → ${row.status}`);
    return buildDelivery(row);
  }

  /**
   * One delivery by the sender's own order number.
   *
   * `sellerReference` is what a shop calls the order in its own system, and it
   * is what a customer reads off their invoice. A numeric value also matches our
   * internal order id, so support pasting either lands on the parcel.
   */
  @Get('deliveries/order/:order')
  async byOrder(@Param('order') order: string): Promise<DeliveryPayload> {
    const reference = order.trim();
    const numeric = /^\d+$/.test(reference) && reference.length <= 18 ? BigInt(reference) : null;
    const row = await this.prisma.shipment.findFirst({
      where: {
        order: {
          OR: [
            { sellerReference: { equals: reference, mode: 'insensitive' } },
            ...(numeric === null ? [] : [{ id: numeric }]),
          ],
        },
      },
      orderBy: { id: 'desc' },
      include: DELIVERY_INCLUDE,
    });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No delivery with that order number' });
    this.logger.log(`order ${reference} → ${row.trackingNumber?.number ?? row.id} ${row.status}`);
    return buildDelivery(row);
  }

  /**
   * One customer record for a phone number.
   *
   * "Customer" is the service's word for the party a message goes to, which on
   * this platform is the *recipient* — so a recipient row is what this answers
   * with, and its id is the `customer_id` on every delivery. Only when no
   * parcel was ever addressed to that number does it fall back to a sender we
   * hold under it, marked as such.
   */
  @Get('customers')
  async customers(@Query('phone') phone?: string): Promise<{
    id: number; name: string | null; phone: string; email: string | null; type: 'recipient' | 'sender';
  }> {
    const values = phoneLookupValues(phone ?? '');
    if (values.length === 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No customer with that phone number' });

    const recipient = await this.prisma.recipient.findFirst({
      where: { phone: { in: values } },
      orderBy: { id: 'asc' },
      select: { id: true, name: true, phone: true, email: true },
    });
    if (recipient) {
      this.logger.log(`customer phone=${maskPhone(phone)} → recipient ${recipient.id}`);
      return { id: Number(recipient.id), name: recipient.name, phone: recipient.phone, email: recipient.email, type: 'recipient' };
    }
    const sender = await this.prisma.customer.findFirst({
      where: { phone: { in: values } },
      orderBy: { id: 'asc' },
      select: { id: true, name: true, phone: true, email: true },
    });
    if (sender) {
      this.logger.log(`customer phone=${maskPhone(phone)} → sender ${sender.id}`);
      return { id: Number(sender.id), name: sender.name, phone: sender.phone, email: sender.email, type: 'sender' };
    }
    throw new NotFoundException({ code: 'NOT_FOUND', message: 'No customer with that phone number' });
  }
}
