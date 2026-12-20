import {
  Body, Controller, ForbiddenException, Headers, HttpCode, HttpStatus, Logger, NotFoundException,
  Param, Post, Req, UnauthorizedException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { contentHash } from '../tracking/status-mapper.js';
import { verifySignature, type SignatureConfig } from './signature.js';
import { decryptSecret } from '../../common/vault.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';

/**
 * Carrier webhook intake.
 *
 * Does as little as possible: verify, store the raw payload, return 202. All
 * mapping, state transitions, notifications and ledger effects happen on a
 * queue. A carrier retrying because our processing was slow is how duplicate
 * events and timeouts start, so the HTTP path stays trivial.
 */
/** Failed-signature rows keep this much of the body: enough to diagnose, not enough to be a payload store. */
const FAILED_SAMPLE_BYTES = 2048;

/** Webhook config as stored under `headers.webhook` on the TRACK endpoint. */
type WebhookConfig = SignatureConfig & { readonly allowIps: readonly string[] };

@Controller('hooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(private readonly prisma: PrismaService, private readonly gateway: CarrierGatewayService) {}

  @Public()
  @Post('courier/:slug')
  // 200, not 202: Daraz's push service is documented as requiring a 200 within
  // 500 ms and retries anything else for six hours. No carrier distinguishes
  // the two, so the stricter reading is the safe one.
  @HttpCode(HttpStatus.OK)
  async receive(
    @Param('slug') slug: string,
    @Headers() headers: Record<string, string>,
    @Body() body: unknown,
    @Req() request: Request & { rawBody?: string; traceId?: string },
  ) {
    const courier = await this.prisma.courier.findUnique({
      where: { companyId_slug: { companyId: 1, slug } },
      select: { id: true, isActive: true },
    });
    // A 404 for an unknown slug, deliberately: an attacker probing endpoints
    // learns nothing about which carriers we work with.
    if (!courier || !courier.isActive) {
      throw new NotFoundException({ code: 'UNKNOWN_WEBHOOK', message: 'Unknown endpoint' });
    }

    const config = await this.signatureConfig(courier.id);
    // No webhook configuration means nobody has decided how this carrier is
    // authenticated. Accepting unsigned events by default is how anyone on
    // the internet marks parcels delivered and releases COD.
    if (!config) {
      throw new UnauthorizedException({ code: 'WEBHOOK_UNCONFIGURED', message: 'Webhook not configured for this endpoint' });
    }
    if (config.scheme === 'NONE') this.assertAllowedSource(config, request.ip ?? '', slug);

    // Only JSON is parsed by the body parser; anything else would arrive as
    // an empty object with a constant hash and silently swallow every event.
    const contentType = String(headers['content-type'] ?? '');
    if (contentType && !/json/i.test(contentType)) {
      throw new UnsupportedMediaTypeException({ code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Webhooks must be sent as application/json' });
    }
    // Signature is computed over the raw body — a re-serialised object has
    // different key ordering and whitespace, and the HMAC would never match.
    const rawBody = request.rawBody ?? JSON.stringify(body);
    const verification = verifySignature(config, headers, rawBody, new Date());

    // The raw bytes are what the carrier retries with, so they are the
    // duplicate key. A failed-signature row gets its own key space and only a
    // sample of the body: it must never shadow the genuine event that arrives
    // later with the same content and a valid signature.
    const hash = contentHash(courier.id, rawBody);
    const stored = verification.ok
      ? { contentHash: hash, payload: body as never }
      : { contentHash: `failed:${hash}`, payload: { truncated: rawBody.length > FAILED_SAMPLE_BYTES, reason: verification.reason, sample: rawBody.slice(0, FAILED_SAMPLE_BYTES) } as never };

    // Stored whether or not the signature verified. A stream of failures is
    // itself the signal that a secret was rotated without telling us.
    await this.prisma.rawCarrierEvent.upsert({
      where: { courierId_contentHash: { courierId: courier.id, contentHash: stored.contentHash } },
      update: {},
      create: {
        courierId: courier.id,
        payload: stored.payload,
        contentHash: stored.contentHash,
        signatureOk: verification.ok,
        source: 'WEBHOOK',
        mapResult: verification.ok ? 'PENDING' : 'SIGNATURE_FAILED',
        awb: this.extractAwb(body),
      },
    });

    // Mapping runs after the 202 is on the wire; the row is what guarantees
    // it happens even if this process dies first.
    if (verification.ok) setImmediate(() => { this.gateway.processRawEventsSerial(50).catch((e) => this.logger.warn(`raw events: ${(e as Error).message}`)); });

    return { accepted: true, trace_id: request.traceId };
  }

  /** Null when the TRACK endpoint carries no `headers.webhook` block or no scheme. */
  private async signatureConfig(courierId: number): Promise<WebhookConfig | null> {
    const endpoint = await this.prisma.courierEndpoint.findFirst({
      where: { courierId, operation: 'TRACK' },
      select: { headers: true },
    });
    const config = (endpoint?.headers as Record<string, unknown> | null)?.webhook as
      | (Partial<SignatureConfig> & { allowIps?: unknown; useAppCredentials?: unknown })
      | undefined;
    if (!config || typeof config !== 'object' || typeof config.scheme !== 'string') return null;

    // Carriers that sign a push with the same app key and secret the API is
    // called with — Daraz among them — should not have those copied into the
    // endpoint's JSON as a second, drifting place to rotate them. Read only
    // when the config asks for it, so every other carrier's webhook stays one
    // query.
    let appSecret: string | null = null;
    let appKey: string | null = null;
    if (config.useAppCredentials === true) {
      const courier = await this.prisma.courier.findUnique({
        where: { id: courierId },
        select: { environment: true, credentials: { select: { environment: true, apiKeyEnc: true, apiSecretEnc: true } } },
      });
      const cred = courier?.credentials?.find((c) => c.environment === courier.environment);
      if (cred?.apiSecretEnc) appSecret = decryptSecret(cred.apiSecretEnc);
      if (cred?.apiKeyEnc) appKey = decryptSecret(cred.apiKeyEnc);
    }

    return {
      scheme: config.scheme,
      header: config.header ?? 'X-Signature',
      secret: appSecret ?? config.secret ?? '',
      appKey: appKey ?? (typeof config.appKey === 'string' ? config.appKey : null),
      timestampHeader: config.timestampHeader ?? null,
      toleranceSeconds: config.toleranceSeconds ?? 300,
      payloadTemplate: config.payloadTemplate ?? null,
      allowIps: Array.isArray(config.allowIps) ? config.allowIps.filter((ip): ip is string => typeof ip === 'string' && ip.trim() !== '').map((ip) => ip.trim()) : [],
    };
  }

  /**
   * Scheme NONE is only acceptable behind a source-IP allow-list. An empty
   * list is a misconfiguration, not an open door. `req.ip` is what Express
   * derives from the socket (or X-Forwarded-For when `trust proxy` is set).
   */
  private assertAllowedSource(config: WebhookConfig, ip: string, slug: string): void {
    if (config.allowIps.length === 0) {
      throw new UnauthorizedException({ code: 'WEBHOOK_UNCONFIGURED', message: 'Unsigned webhooks require a source IP allow-list' });
    }
    const bare = ip.replace(/^::ffff:/i, '');
    if (!config.allowIps.some((allowed) => allowed === ip || allowed === bare)) {
      this.logger.warn(`webhook for ${slug} rejected: ${ip} is not in the allow-list`);
      throw new ForbiddenException({ code: 'WEBHOOK_IP_REJECTED', message: 'Source address not allowed' });
    }
  }

  /** Best-effort AWB extraction so unprocessed events are still searchable. */
  private extractAwb(body: unknown): string | null {
    if (typeof body !== 'object' || body === null) return null;
    // `invoice_number` first: Magnum Xpress's waybill is its invoice number,
    // and its pushes also carry the onward courier's `tracking_number`, which
    // is not the number the parcel is filed under.
    const candidates = ['awb', 'awb_no', 'waybill', 'invoice_number', 'tracking_number', 'trackingNumber', 'consignment_no'];
    const pick = (source: Record<string, unknown>): string | null => {
      for (const key of candidates) {
        const value = source[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
      return null;
    };
    const top = pick(body as Record<string, unknown>);
    if (top) return top;
    // Daraz nests the parcel under `data` and calls it a fulfilment package.
    // Reaching one level in is the difference between an event that finds its
    // parcel and one that sits in the unmatched inbox forever.
    const data = (body as Record<string, unknown>).data;
    if (typeof data !== 'object' || data === null) return null;
    const nested = pick(data as Record<string, unknown>);
    if (nested) return nested;
    for (const key of ['fulfillment_package_id', 'package_code', 'packageCode']) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  }
}
