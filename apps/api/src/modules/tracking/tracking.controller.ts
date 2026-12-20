import { Controller, Get, Header, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { Public } from '../../common/decorators.js';
import { objectStream } from '../../common/file-store.js';
import { PrismaService } from '../../common/prisma.service.js';
import { TrackingNumberService } from './tracking-number.service.js';
import { statusPhotoFile, statusPhotoTokenMatches, statusPhotosByEvent, type StatusPhotoView } from './status-photos.js';

/** Everything the anonymous tracking payload is built from. */
export const TRACK_SELECT = {
  id: true, status: true, etaAt: true, deliveredAt: true, attempts: true, createdAt: true,
  trackingNumber: { select: { number: true } },
  courier: { select: { name: true, discloseToCustomer: true } },
  destAddress: { select: { cityName: true, district: true, city: { select: { latitude: true, longitude: true } } } },
  order: { select: { seller: { select: { businessName: true } } } },
  events: {
    where: { isCustomerVisible: true, supersededAt: null },
    orderBy: { occurredAt: 'desc' as const },
    select: {
      id: true, internalStatus: true, description: true, locationText: true, occurredAt: true,
      latitude: true, longitude: true,
      city: { select: { name: true, latitude: true, longitude: true } },
    },
  },
} as const;

type TrackRow = {
  id: bigint; status: string; etaAt: Date | null; deliveredAt: Date | null; attempts: number; createdAt: Date;
  trackingNumber: { number: string } | null;
  courier: { name: string; discloseToCustomer: boolean } | null;
  destAddress: { cityName: string; district: string | null; city: { latitude: number | null; longitude: number | null } | null };
  order: { seller: { businessName: string } };
  events: { id: bigint; internalStatus: string; description: string | null; locationText: string | null; occurredAt: Date; latitude: number | null; longitude: number | null; city: { name: string; latitude: number | null; longitude: number | null } | null }[];
};

/**
 * Builds the customer-facing tracking payload for a batch of shipments.
 *
 * Map positions: a scan with GPS coordinates is exact; otherwise the event's
 * city centroid is used and marked as such so the client can draw an area
 * rather than a pin. The destination is deliberately the city centroid, never
 * the address coordinates — this payload is anonymous. Operators often type
 * the location instead of picking a city; if the text is exactly a known city
 * name, that city's centroid is used.
 */
export async function buildTrackPayloads(prisma: PrismaService, rows: readonly TrackRow[]) {
  const coords = (lat: number | null | undefined, lng: number | null | undefined) =>
    lat != null && lng != null ? { lat, lng } : null;
  const typedNames = [...new Set(rows.flatMap((row) => row.events
    .filter((event) => !event.city && event.locationText?.trim())
    .map((event) => event.locationText!.trim().toLowerCase())))];
  const typedCities = typedNames.length === 0 ? [] : await prisma.city.findMany({
    where: { OR: typedNames.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })) },
    select: { name: true, latitude: true, longitude: true },
  });
  const cityByName = new Map(typedCities.map((city) => [city.name.toLowerCase(), city]));
  // Proof photos, shown with the status they prove (the owner's decision,
  // 2026-09-30: the delivery photo is part of what tracking is for). Only the
  // events this payload already shows can carry one.
  const photos = new Map<string, StatusPhotoView[]>();
  for (const shipment of rows) {
    const number = shipment.trackingNumber?.number;
    if (!number || shipment.events.length === 0) continue;
    for (const [k, v] of await statusPhotosByEvent(prisma, number, shipment.events.map((e) => e.id))) photos.set(k, v);
  }
  return rows.map((shipment) => {
    const meta = STATUS_META[shipment.status as ShipmentStatus];
    const timeline = shipment.events.map((event) => {
      const gps = coords(event.latitude, event.longitude);
      const typed = event.city ? null : cityByName.get(event.locationText?.trim().toLowerCase() ?? '');
      const position = gps ?? coords(event.city?.latitude, event.city?.longitude) ?? coords(typed?.latitude, typed?.longitude);
      return {
        status: event.internalStatus,
        label: STATUS_META[event.internalStatus as ShipmentStatus].label,
        description: event.description,
        location: event.city?.name ?? event.locationText,
        at: event.occurredAt,
        photos: (photos.get(event.id.toString()) ?? []).map((p) => ({ id: p.id, url: p.url })),
        position: position ? { ...position, precision: gps ? 'gps' : 'city' } : null,
      };
    });
    const latest = timeline.find((event) => event.position !== null);
    const destination = coords(shipment.destAddress.city?.latitude, shipment.destAddress.city?.longitude);
    return {
      tracking_number: shipment.trackingNumber?.number ?? '',
      status: shipment.status,
      status_label: meta.label,
      is_complete: meta.isTerminal,
      estimated_delivery: shipment.etaAt,
      delivered_at: shipment.deliveredAt,
      delivery_attempts: shipment.attempts,
      created_at: shipment.createdAt,
      destination_city: shipment.destAddress.cityName,
      seller_name: shipment.order.seller.businessName,
      // Carrier identity is a per-carrier disclosure setting. The external AWB
      // is never exposed here under any setting.
      courier: shipment.courier?.discloseToCustomer ? shipment.courier.name : null,
      // Latest customer-visible event that has a position, for the map.
      position: latest ? { ...latest.position, label: latest.location, at: latest.at } : null,
      destination: destination ? { ...destination, city: shipment.destAddress.cityName } : null,
      timeline,
    };
  });
}

/**
 * Public tracking.
 *
 * Tracking numbers are sequential and therefore guessable — a deliberate
 * trade, because a human-readable number is worth more operationally than
 * obscurity. The mitigation is here: the anonymous payload carries no phone
 * number, no street address and no COD internals, and the endpoint is rate
 * limited. Anything sensitive requires authentication.
 */
@Controller('v1/public')
export class PublicTrackingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
  ) {}

  /**
   * City list for address entry.
   *
   * Public because the order form needs it before any session exists in some
   * flows, and it is non-sensitive reference data — but cached hard and capped,
   * so it cannot be used as a cheap way to hammer the database.
   */
  @Public()
  @Header('Cache-Control', 'public, max-age=3600')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('cities')
  async cities() {
    const rows = await this.prisma.city.findMany({
      where: { isActive: true, country: { isActive: true } },
      orderBy: [{ district: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, district: true },
      // Every Sri Lanka delivery location (~2,200 rows) fits well under this; the cap only guards against runaway growth.
      take: 5000,
    });
    return rows;
  }

  /** Public media (push pictures). Only files flagged public in the bucket meant for it are ever served. */
  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('media/:id')
  async media(@Param('id') id: string, @Res() res: Response) {
    if (!/^\d+$/.test(id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    const file = await this.prisma.fileObject.findFirst({ where: { id: BigInt(id), isPublic: true, bucket: 'push' } });
    const stream = file ? await objectStream(file.objectKey) : null;
    if (!file || !stream) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    // Same treatment as the two document readers: the mime is sniff-verified on
    // upload, but a browser must never be free to re-interpret these bytes as
    // something scriptable on our own origin.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; object-src 'none'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`);
    stream.pipe(res);
  }

  /** What the web app and the mobile shells need to initialise push. The app id is public by design. */
  @Public()
  @Header('Cache-Control', 'public, max-age=300')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('push-config')
  async pushConfig() {
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['push.enabled', 'push.provider', 'push.appId'] } } });
    const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
    return { provider: get('push.provider') || 'onesignal', app_id: get('push.appId') || null, enabled: get('push.enabled') === 'true' };
  }

  /** Destination countries we deliver to. Home country first so forms default to it. */
  @Public()
  @Header('Cache-Control', 'public, max-age=3600')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('countries')
  async countries() {
    const rows = await this.prisma.country.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, iso2: true, name: true, dialCode: true },
    });
    return rows.sort((a, b) => (a.iso2 === 'LK' ? -1 : b.iso2 === 'LK' ? 1 : 0));
  }

  /**
   * One photo attached to a status, for whoever was handed its signed link —
   * an operator's or the owning shop's screen, or the tracking page.
   */
  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('status-photo/:trackingNumber/:token/:id')
  async statusPhoto(@Param('trackingNumber') trackingNumber: string, @Param('token') token: string, @Param('id') id: string, @Res() res: Response) {
    const gone = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    const resolved = /^[A-Za-z0-9-]{6,32}$/.test(trackingNumber) ? await this.tracking.resolve(trackingNumber) : null;
    // Signed over the number as we hold it, never as the link spelt it.
    if (!resolved || !statusPhotoTokenMatches(resolved.number, token)) throw gone();
    const file = await statusPhotoFile(this.prisma, resolved.shipmentId, id);
    const stream = await objectStream(file.objectKey);
    if (!stream) throw gone();
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('track/:trackingNumber')
  async track(@Param('trackingNumber') trackingNumber: string) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) {
      throw new NotFoundException({
        code: 'TRACKING_NOT_FOUND',
        message: 'We could not find a parcel with that tracking number',
      });
    }

    const shipment = await this.prisma.shipment.findUnique({ where: { id: resolved.shipmentId }, select: TRACK_SELECT });
    if (!shipment) {
      throw new NotFoundException({ code: 'TRACKING_NOT_FOUND', message: 'Parcel not found' });
    }
    const [payload] = await buildTrackPayloads(this.prisma, [shipment]);
    return { ...payload!, tracking_number: resolved.number };
  }
}
