import {
  BadRequestException, Body, Controller, Delete, Get, NotFoundException,
  Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsPositive, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { SHIPMENT_STATUSES, type ShipmentStatus } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, paged, pageParams } from '../../common/pagination.js';
import { intId, searchTerm } from '../../common/validators.js';
import { PartialType } from '@nestjs/swagger';
import { PrismaService } from '../../common/prisma.service.js';
import { UnsafeUrlError, assertSafeOutboundUrl } from '../../common/url-guard.js';
import { decryptSecret, encryptSecret, hasSecret, maskSecret } from '../../common/vault.js';
import { holdsPermission, type Principal } from '../identity/authorization.js';
import { MAX_MATCH_TEXT, MAX_PATTERN_LENGTH } from '../tracking/status-mapper.js';
import { CarrierGatewayService, readTokenExtra } from '../carrier-gateway/carrier-gateway.service.js';
import { LazopAdapter } from '../carrier-gateway/adapters/lazop.adapter.js';
import { adapterFeatures } from '../carrier-gateway/adapters/registry.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';

class CourierDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MinLength(2) @MaxLength(60) slug!: string;
  @IsIn(['API', 'MANUAL']) integrationType!: 'API' | 'MANUAL';
  @IsOptional() @IsString() @MaxLength(120) contactName?: string;
  @IsOptional() @IsString() @MaxLength(40) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(160) contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(300) trackingUrlTemplate?: string;
  @IsOptional() @IsInt() @Min(0) priority?: number;
  @IsOptional() @IsBoolean() discloseToCustomer?: boolean;
  /** Hold a seller's label back until this carrier's own waybill is recorded. */
  @IsOptional() @IsBoolean() requireAwbForLabel?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsIn(['SANDBOX', 'PRODUCTION']) environment?: 'SANDBOX' | 'PRODUCTION';
  /**
   * True when this carrier keeps its freight out of the COD it collects and
   * remits the net — the usual Sri Lankan arrangement. It changes how their
   * remittance is booked, so it is a property of the partner rather than
   * something an operator re-decides on every import.
   */
  @IsOptional() @IsBoolean() remitsNetOfFreight?: boolean;
  /** Day of the month they invoice on, for the payables ageing. */
  @IsOptional() @IsInt() @Min(1) @Max(31) billingDay?: number;
}

class ServiceDto {
  @IsString() @MinLength(1) @MaxLength(40) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsIn(['DOMESTIC', 'INTERNATIONAL']) scope!: 'DOMESTIC' | 'INTERNATIONAL';
  @IsInt() @Min(1) transitMinHours!: number;
  @IsInt() @Min(1) transitMaxHours!: number;
  @IsOptional() @IsBoolean() supportsCod?: boolean;
  @IsOptional() @IsInt() @Min(1) maxWeightGrams?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CredentialDto {
  @IsIn(['SANDBOX', 'PRODUCTION']) environment!: 'SANDBOX' | 'PRODUCTION';
  @IsOptional() @IsString() @MaxLength(400) apiKey?: string;
  @IsOptional() @IsString() @MaxLength(400) apiSecret?: string;
  @IsOptional() @IsString() @MaxLength(200) accountId?: string;
  @IsOptional() @IsString() @MaxLength(200) username?: string;
  @IsOptional() @IsString() @MaxLength(200) password?: string;
  @IsOptional() @IsString() @MaxLength(300) baseUrl?: string;
}

class EndpointDto {
  @IsIn(['RATE', 'CREATE_SHIPMENT', 'PICKUP', 'CANCEL', 'TRACK', 'LABEL', 'COD', 'RETURN'])
  operation!: string;
  @IsIn(['SANDBOX', 'PRODUCTION']) environment!: 'SANDBOX' | 'PRODUCTION';
  @IsString() @MaxLength(300) baseUrl!: string;
  @IsString() @MaxLength(200) path!: string;
  @IsOptional() @IsIn(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) method?: string;
  @IsOptional() @IsString() @MaxLength(60) authScheme?: string;
  @IsOptional() @IsInt() timeoutMs?: number;
  /** `{ "carrier_field": "$.our.path" | "constant" }` — see field-map.ts. */
  @IsOptional() @IsObject() requestMap?: Record<string, string>;
  /** `{ "awb": "data.waybill", "events": "data.traces", "event.code": "status" }`. */
  @IsOptional() @IsObject() responseMap?: Record<string, string>;
  /** Static headers, plus `webhook` signature config for the TRACK row. */
  @IsOptional() @IsObject() headers?: Record<string, unknown>;
}

class OauthCodeDto {
  /** The `code` query parameter Daraz put on the callback URL after the seller logged in. */
  @IsOptional() @IsString() @MinLength(4) @MaxLength(400) code?: string;
  /**
   * An access token obtained some other way — the Daraz console's API Explorer
   * hands one out with a "Get Token" button, which is the quickest way to try
   * a call before the callback round-trip is set up.
   *
   * Accepted, but it is the worse option: the console gives no refresh token,
   * so this cannot renew itself and someone has to come back and paste a new
   * one every few days. The full flow is one extra click and then never again.
   */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(400) accessToken?: string;
  /** How long that token is good for. Daraz issues about seven days; a wrong guess only means an early retry. */
  @IsOptional() @IsInt() @Min(60) expiresInSeconds?: number;
}

class BookPendingDto {
  /** Limit to one carrier. Omitted means every carrier with an API. */
  @IsOptional() @IsInt() @IsPositive() courierId?: number;
  /** Specific parcels, by our tracking number. Omitted means everything still waiting. */
  @IsOptional() @IsArray() @IsString({ each: true }) trackingNumbers?: string[];
  /** Safety rail on a bulk run. */
  @IsOptional() @IsInt() @Min(1) @Max(200) limit?: number;
}

class WarehouseSyncDto {
  /** Limit the run to these branches; omitted means every active branch. */
  @IsOptional() @IsArray() @IsInt({ each: true }) branchIds?: number[];
}

class AccountLinkDto {
  /** The one-time bundle code generated on the carrier's logistics website. */
  @IsString() @MinLength(4) @MaxLength(100) otp!: string;
}

class MappingDto {
  @IsOptional() @IsString() @MaxLength(60) rawCode?: string;
  @IsOptional() @IsString() @MaxLength(200) rawTextPattern?: string;
  @IsIn(SHIPMENT_STATUSES as unknown as string[]) internalStatus!: ShipmentStatus;
  @IsOptional() @IsInt() priority?: number;
}

/** Encrypts a freshly supplied secret; keeps the stored ciphertext when the field was not sent. */
// A field left blank in the form keeps what is stored. The form posts every
// field, so treating "" as a new value encrypted an empty secret over the real
// one each time someone saved just the key (2026-11-21: DEX "app key and secret
// are not configured" while the screen still said both were set).
const freshSecret = (v: string | undefined): string | null => (v != null && v.trim() !== '' ? v.trim() : null);
const secretOf = (fresh: string | undefined, stored: string | null | undefined): string | null => {
  const v = freshSecret(fresh);
  return v != null ? encryptSecret(v) : stored ?? null;
};

/**
 * Fields an unmapped raw payload keeps when shown to a status-mapping admin.
 * The rest (consignee name, phone, address, COD amount) is customer PII that
 * nobody needs in order to write a mapping rule.
 */
const EVENT_VIEW_KEYS = new Set([
  'awb', 'awb_no', 'waybill', 'tracking_number', 'trackingNumber', 'order_number', 'consignment_no',
  'code', 'status', 'status_code', 'state', 'event', 'event_code', 'status_text', 'status_desc',
  'status_name', 'description', 'message', 'time', 'timestamp', 'event_time', 'occurred_at',
  'update_time', 'created_at', 'location', 'hub', 'branch', 'city',
]);

function redactEventPayload(payload: unknown, depth = 0): unknown {
  if (depth > 4 || payload == null || typeof payload !== 'object') return undefined;
  if (Array.isArray(payload)) return payload.slice(0, 10).map((v) => redactEventPayload(v, depth + 1)).filter((v) => v !== undefined);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (v != null && typeof v === 'object') {
      // Containers (`data`, `events`, …) are descended into; only leaf keys are whitelisted.
      const inner = redactEventPayload(v, depth + 1);
      if (inner !== undefined && (Array.isArray(inner) ? inner.length : Object.keys(inner as object).length)) out[k] = inner;
    } else if (EVENT_VIEW_KEYS.has(k)) {
      out[k] = typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v;
    }
  }
  return out;
}

/** 400 with a message the operator can act on; the guard says exactly what it disliked. */
function assertSafeEndpointUrl(baseUrl: string, path: string): void {
  try {
    assertSafeOutboundUrl(baseUrl);
    assertSafeOutboundUrl(`${baseUrl.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`);
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw new BadRequestException({ code: 'UNSAFE_URL', message: err.message });
    throw err;
  }
}

/** Save-time pattern check: the mapper also defends itself, but a clear 400 beats a silently ignored rule. */
const REGEX_BUDGET_MS = 25;

export function assertSafePattern(pattern: string): void {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new BadRequestException({ code: 'PATTERN_TOO_LONG', message: `Text patterns are limited to ${MAX_PATTERN_LENGTH} characters` });
  }
  const literal = /^\/(.+)\/([gimsuy]*)$/.exec(pattern);
  if (literal) {
    try { new RegExp(literal[1]!, literal[2]!.replace('g', '')); } catch (err) {
      throw new BadRequestException({ code: 'PATTERN_INVALID', message: `Regular expression does not compile: ${(err as Error).message}` });
    }
    // Enumerating dangerous *shapes* does not work: the nested-quantifier
    // pattern `(a+)+` is easy to spot, but `(a|a)+`, `(a|ab)*` and `(a|a?)+`
    // backtrack just as catastrophically and look innocent. So the rule is
    // measured instead of inspected — run it against worst-case subjects (a
    // long run of one repeated character that then fails to match, which is
    // exactly what drives exponential backtracking) and reject anything that
    // does not finish well inside a millisecond budget. A pattern that stalls
    // here would stall the single event loop on every carrier webhook.
    const compiled = new RegExp(literal[1]!, literal[2]!.replace('g', ''));
    for (const filler of ['a', '0', ' ', 'aB']) {
      const subject = filler.repeat(Math.ceil(MAX_MATCH_TEXT / filler.length)).slice(0, MAX_MATCH_TEXT - 1) + '\u0000';
      const started = process.hrtime.bigint();
      try { compiled.test(subject); } catch { /* runtime error is not our concern here */ }
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
      if (elapsedMs > REGEX_BUDGET_MS) {
        throw new BadRequestException({
          code: 'PATTERN_UNSAFE',
          message: `This pattern backtracks catastrophically (${elapsedMs.toFixed(0)}ms on ${MAX_MATCH_TEXT} characters) and would stall status ingestion. Simplify it — avoid nested or overlapping quantifiers such as (a+)+ or (a|a)+.`,
        });
      }
    }
  }
}

class CourierUpdateDto extends PartialType(CourierDto) {}
class ServiceUpdateDto extends PartialType(ServiceDto) {}

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminNetworkController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: CarrierGatewayService,
    private readonly tracking: TrackingNumberService,
  ) {}

  // ── Carriers ────────────────────────────────────────────────────────────

  @Post('carriers')
  @RequirePermission('courier.manage')
  async createCourier(@Body() dto: CourierDto, @CurrentUser() principal: Principal) {
    const courier = await this.prisma.courier.create({
      data: {
        companyId: 1, name: dto.name.trim(), slug: dto.slug.trim().toLowerCase(),
        integrationType: dto.integrationType,
        contactName: dto.contactName ?? null, contactPhone: dto.contactPhone ?? null,
        contactEmail: dto.contactEmail ?? null,
        trackingUrlTemplate: dto.trackingUrlTemplate ?? null,
        priority: dto.priority ?? 100,
        discloseToCustomer: dto.discloseToCustomer ?? false,
        // A carrier that issues its own waybill is the norm, so the label gate
        // is on unless an operator says this carrier issues none.
        requireAwbForLabel: dto.requireAwbForLabel ?? true,
        isActive: dto.isActive ?? true,
        remitsNetOfFreight: dto.remitsNetOfFreight ?? false,
        billingDay: dto.billingDay ?? null,
      },
    });
    await this.audit(principal, 'Courier', courier.id, 'courier.created', null, { name: courier.name });
    return { id: courier.id, name: courier.name, slug: courier.slug };
  }

  @Patch('carriers/:id')
  @RequirePermission('courier.manage')
  async updateCourier(@Param('id') id: string, @Body() dto: CourierUpdateDto, @CurrentUser() principal: Principal) {
    const before = await this.prisma.courier.findUnique({ where: { id: Number(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });

    // Exactly one default. Silently allowing two produces a routing decision
    // nobody can explain later.
    if (dto.isDefault) {
      await this.prisma.courier.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    }

    const courier = await this.prisma.courier.update({
      where: { id: Number(id) },
      data: {
        name: dto.name?.trim(), integrationType: dto.integrationType,
        contactName: dto.contactName, contactPhone: dto.contactPhone, contactEmail: dto.contactEmail,
        trackingUrlTemplate: dto.trackingUrlTemplate, priority: dto.priority,
        discloseToCustomer: dto.discloseToCustomer, requireAwbForLabel: dto.requireAwbForLabel,
        isActive: dto.isActive, isDefault: dto.isDefault,
        environment: dto.environment,
        remitsNetOfFreight: dto.remitsNetOfFreight, billingDay: dto.billingDay,
      },
    });
    await this.audit(principal, 'Courier', courier.id, 'courier.updated',
      { name: before.name, isActive: before.isActive, priority: before.priority },
      { name: courier.name, isActive: courier.isActive, priority: courier.priority });
    return { id: courier.id, name: courier.name, is_active: courier.isActive };
  }

  @Delete('carriers/:id')
  @RequirePermission('courier.manage')
  async archiveCourier(@Param('id') id: string, @CurrentUser() principal: Principal) {
    const active = await this.prisma.shipment.count({
      where: { courierId: Number(id), status: { notIn: ['DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED'] } },
    });
    // Archiving a carrier mid-flight would orphan parcels that still need
    // tracking and settlement against it.
    if (active > 0) {
      throw new BadRequestException({
        code: 'CARRIER_IN_USE',
        message: `${active} shipment(s) are still in transit with this carrier. Disable it instead — that stops new bookings without abandoning the ones in flight.`,
      });
    }
    await this.prisma.courier.update({
      where: { id: Number(id) }, data: { archivedAt: new Date(), isActive: false },
    });
    await this.audit(principal, 'Courier', Number(id), 'courier.archived', null, null);
    return { archived: true };
  }

  @Get('carriers/:id')
  @RequirePermission('courier.read')
  async carrier(@Param('id') id: string) {
    const c = await this.prisma.courier.findUnique({
      where: { id: Number(id) },
      include: {
        services: { orderBy: { code: 'asc' } },
        zones: { include: { _count: { select: { cities: true } } } },
        statusMappings: { orderBy: { rawCode: 'asc' } },
        credentials: true,
        endpoints: true,
        _count: { select: { shipments: true, apiLogs: true } },
      },
    });
    if (!c) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });

    const [delivered, failed] = await Promise.all([
      this.prisma.shipment.count({ where: { courierId: c.id, status: 'DELIVERED' } }),
      this.prisma.shipment.count({ where: { courierId: c.id, status: { in: ['FAILED', 'RETURNED'] } } }),
    ]);

    return {
      id: c.id, name: c.name, slug: c.slug, integration_type: c.integrationType,
      is_active: c.isActive, is_default: c.isDefault, priority: c.priority,
      breaker_state: c.breakerState, environment: c.environment,
      disclose_to_customer: c.discloseToCustomer,
      require_awb_for_label: c.requireAwbForLabel,
      contact: { name: c.contactName, phone: c.contactPhone, email: c.contactEmail },
      tracking_url_template: c.trackingUrlTemplate,
      // Which carrier-side set-up panels apply to this carrier's API.
      features: c.integrationType === 'API' ? adapterFeatures(c.slug) : null,
      shipments: c._count.shipments, api_calls: c._count.apiLogs,
      performance: {
        delivered, failed,
        success_rate: delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : null,
      },
      services: c.services.map((s) => ({
        id: s.id, code: s.code, name: s.name, scope: s.scope,
        transit_min_hours: s.transitMinHours, transit_max_hours: s.transitMaxHours,
        supports_cod: s.supportsCod, supports_return: s.supportsReturn,
        max_weight_grams: s.maxWeightGrams, is_active: s.isActive,
      })),
      zones: c.zones.map((z) => ({ id: z.id, code: z.code, name: z.name, cities: z._count.cities })),
      status_mappings: c.statusMappings.map((m) => ({
        id: m.id.toString(), raw_code: m.rawCode, raw_text_pattern: m.rawTextPattern,
        internal_status: m.internalStatus, is_terminal: m.isTerminal, priority: m.priority,
      })),
      // Credentials are described, never disclosed.
      credentials: c.credentials.map((cr) => ({
        environment: cr.environment,
        has_api_key: hasSecret(cr.apiKeyEnc), has_api_secret: hasSecret(cr.apiSecretEnc),
        has_account_id: hasSecret(cr.accountIdEnc), has_username: hasSecret(cr.usernameEnc),
        masked_hint: cr.maskedHint, rotated_at: cr.rotatedAt, last_used_at: cr.lastUsedAt,
      })),
      endpoints: c.endpoints.map((e) => ({
        id: e.id.toString(), operation: e.operation, environment: e.environment,
        base_url: e.baseUrl, method: e.method, path: e.path,
        auth_scheme: e.authScheme, timeout_ms: e.timeoutMs, is_active: e.isActive,
      })),
    };
  }

  @Get('carriers/:id/zones/:zoneId')
  @RequirePermission('courier.read')
  async zoneDetail(@Param('id') id: string, @Param('zoneId') zoneId: string) {
    const zone = await this.prisma.courierZone.findFirst({
      where: { id: Number(zoneId), courierId: Number(id) },
      include: { cities: { include: { city: { select: { id: true, name: true, district: true } } } } },
    });
    if (!zone) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Zone not found' });
    return {
      zones: [{
        id: zone.id, code: zone.code, name: zone.name,
        cities: zone.cities.map((c) => ({ city_id: c.city.id, name: c.city.name, district: c.city.district })),
      }],
    };
  }

  // ── Services ────────────────────────────────────────────────────────────

  @Get('carrier-services')
  @RequirePermission('courier.read')
  async services(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.courier_id) where.courierId = Number(query.courier_id);
    const term = searchTerm(query.q);
    if (term) where.name = { contains: term, mode: 'insensitive' };

    const [rows, total] = await Promise.all([
      this.prisma.courierService.findMany({
        where, skip, take, orderBy: [{ courierId: 'asc' }, { code: 'asc' }],
        include: { courier: { select: { name: true } }, _count: { select: { shipments: true } } },
      }),
      this.prisma.courierService.count({ where }),
    ]);
    return paged(rows.map((s) => ({
      id: s.id, courier: s.courier.name, code: s.code, name: s.name, scope: s.scope,
      transit: `${Math.round(s.transitMinHours / 24)}–${Math.round(s.transitMaxHours / 24)} days`,
      supports_cod: s.supportsCod, max_weight_grams: s.maxWeightGrams,
      shipments: s._count.shipments, is_active: s.isActive,
    })), total, page, perPage);
  }

  @Post('carriers/:id/services')
  @RequirePermission('courier.manage')
  async createService(@Param('id') id: string, @Body() dto: ServiceDto, @CurrentUser() principal: Principal) {
    if (dto.transitMaxHours < dto.transitMinHours) {
      throw new BadRequestException({
        code: 'INVALID_TRANSIT', message: 'Maximum transit time cannot be less than the minimum',
      });
    }
    const service = await this.prisma.courierService.create({
      data: {
        courierId: Number(id), code: dto.code.trim().toUpperCase(), name: dto.name.trim(),
        scope: dto.scope, transitMinHours: dto.transitMinHours, transitMaxHours: dto.transitMaxHours,
        supportsCod: dto.supportsCod ?? true, maxWeightGrams: dto.maxWeightGrams ?? 30000,
        isActive: dto.isActive ?? true,
      },
    });
    await this.audit(principal, 'CourierService', service.id, 'service.created', null, { code: service.code });
    return { id: service.id, code: service.code };
  }

  @Patch('carrier-services/:id')
  @RequirePermission('courier.manage')
  async updateService(@Param('id') id: string, @Body() dto: ServiceUpdateDto, @CurrentUser() principal: Principal) {
    const s = await this.prisma.courierService.update({
      where: { id: Number(id) },
      data: {
        name: dto.name?.trim(), scope: dto.scope,
        transitMinHours: dto.transitMinHours, transitMaxHours: dto.transitMaxHours,
        supportsCod: dto.supportsCod, maxWeightGrams: dto.maxWeightGrams, isActive: dto.isActive,
      },
    });
    await this.audit(principal, 'CourierService', s.id, 'service.updated', null, { name: s.name });
    return { id: s.id, is_active: s.isActive };
  }

  // ── API configuration ───────────────────────────────────────────────────

  /**
   * Writes carrier credentials.
   *
   * Write-only by design: there is no endpoint anywhere that returns these
   * values, for any role. An operator confirms the right key is in place from
   * the masked hint and the last-used timestamp, not by reading it back.
   */
  @Post('carriers/:id/credentials')
  @RequirePermission('courier_credential.write')
  async setCredentials(@Param('id') id: string, @Body() dto: CredentialDto, @CurrentUser() principal: Principal) {
    const courierId = Number(id);
    const existing = await this.prisma.courierCredential.findUnique({
      where: { courierId_environment: { courierId, environment: dto.environment } },
    });

    // Encrypted at rest; only the last four characters survive in the clear, as the hint.
    const data = {
      apiKeyEnc: secretOf(dto.apiKey, existing?.apiKeyEnc),
      apiSecretEnc: secretOf(dto.apiSecret, existing?.apiSecretEnc),
      accountIdEnc: secretOf(dto.accountId, existing?.accountIdEnc),
      usernameEnc: secretOf(dto.username, existing?.usernameEnc),
      passwordEnc: secretOf(dto.password, existing?.passwordEnc),
      maskedHint: freshSecret(dto.apiKey) != null ? maskSecret(freshSecret(dto.apiKey)) : existing?.maskedHint ?? maskSecret(existing?.apiKeyEnc),
      rotatedAt: new Date(),
    };

    await this.prisma.courierCredential.upsert({
      where: { courierId_environment: { courierId, environment: dto.environment } },
      update: data,
      create: { courierId, environment: dto.environment, createdBy: BigInt(principal.userId), ...data },
    });

    // The audit entry records that credentials changed and by whom — never what
    // they changed to.
    await this.audit(principal, 'CourierCredential', courierId, 'courier.credentials.updated',
      { redacted: true }, { environment: dto.environment, redacted: true }, true);

    return { environment: dto.environment, masked_hint: data.maskedHint, rotated_at: data.rotatedAt };
  }

  @Post('carriers/:id/endpoints')
  @RequirePermission('courier_credential.write')
  async setEndpoint(@Param('id') id: string, @Body() dto: EndpointDto, @CurrentUser() principal: Principal) {
    const courierId = Number(id);
    // The gateway signs and sends whatever is stored here, so the SSRF check
    // happens at save time as well as before each call.
    assertSafeEndpointUrl(dto.baseUrl, dto.path);
    const row = await this.prisma.courierEndpoint.upsert({
      where: {
        courierId_environment_operation: {
          courierId, environment: dto.environment, operation: dto.operation as never,
        },
      },
      update: {
        baseUrl: dto.baseUrl, path: dto.path, method: dto.method ?? 'POST',
        authScheme: dto.authScheme ?? 'API_KEY_HEADER', timeoutMs: dto.timeoutMs ?? 15000,
        requestMap: dto.requestMap as never, responseMap: dto.responseMap as never, headers: dto.headers as never,
        isActive: true,
      },
      create: {
        courierId, environment: dto.environment, operation: dto.operation as never,
        baseUrl: dto.baseUrl, path: dto.path, method: dto.method ?? 'POST',
        authScheme: dto.authScheme ?? 'API_KEY_HEADER', timeoutMs: dto.timeoutMs ?? 15000,
        requestMap: dto.requestMap as never, responseMap: dto.responseMap as never, headers: dto.headers as never,
      },
    });
    await this.audit(principal, 'CourierEndpoint', courierId, 'courier.endpoint.updated', null,
      { operation: dto.operation, environment: dto.environment }, true);
    return { id: row.id.toString(), operation: row.operation };
  }

  /**
   * Connection test: configuration checks, then — when everything needed is
   * in place — one signed live request so the answer reflects the carrier's
   * opinion rather than ours.
   */
  @Post('carriers/:id/test-connection')
  @RequirePermission('courier.test_connection')
  async testConnection(@Param('id') id: string) {
    const exists = await this.prisma.courier.count({ where: { id: Number(id) } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    return this.gateway.testConnection(Number(id));
  }

  /**
   * Where to send the merchant to authorise us against their Daraz account.
   *
   * The APIs that move a parcel are seller-scoped: an app key alone gets
   * "InsufficientPermission" no matter how correct the signature is. This
   * returns the OAuth URL to open; the seller logs in, Daraz redirects to the
   * callback registered on the app console with `?code=…`, and that code is
   * posted back to the endpoint below.
   *
   * `redirectUri` has to match the console entry character for character, so
   * it is supplied by whoever set the app up rather than guessed here.
   */
  @Get('carriers/:id/authorisation')
  @RequirePermission('courier_credential.read')
  async authorisation(@Param('id') id: string, @Query('redirectUri') redirectUri?: string) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({
      where: { id: courierId },
      select: { id: true, name: true, environment: true, endpoints: { select: { baseUrl: true }, take: 1 }, credentials: true },
    });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const cred = courier.credentials.find((c) => c.environment === courier.environment);
    const appKey = cred?.apiKeyEnc ? decryptSecret(cred.apiKeyEnc) : null;
    const baseUrl = courier.endpoints[0]?.baseUrl ?? null;
    const extra = readTokenExtra(cred?.extraEnc ?? null);

    const expiresAt = cred?.tokenExpiresAt ?? null;
    const state = expiresAt == null ? 'NEVER_AUTHORISED'
      : expiresAt.getTime() < Date.now() ? (extra.refreshExpiresAt && extra.refreshExpiresAt.getTime() > Date.now() ? 'EXPIRED_RENEWABLE' : 'EXPIRED')
      : 'ACTIVE';

    return {
      courier: courier.name,
      environment: courier.environment,
      app_key_stored: Boolean(appKey),
      app_secret_stored: hasSecret(cred?.apiSecretEnc),
      state,
      access_token_expires_at: expiresAt,
      refresh_token_expires_at: extra.refreshExpiresAt,
      // Which Daraz account the token belongs to. A token bound to the wrong
      // seller fails in a way that reads like a permission problem.
      seller: extra.account ? { account: extra.account, seller_id: extra.sellerId, short_code: extra.shortCode, country: extra.country } : null,
      authorise_url: appKey && baseUrl && redirectUri
        ? LazopAdapter.authorizeUrl(baseUrl, appKey, redirectUri, `courier-${courier.id}`)
        : null,
      hint: !appKey ? 'Store the app key and secret first.'
        : !redirectUri ? 'Pass ?redirectUri= — it must match the callback URL registered on the Daraz app console exactly.'
        : 'Open the URL, sign in as the merchant, then paste the code from the callback address bar below.',
    };
  }

  /**
   * Exchanges the authorisation code for a seller token and stores it.
   *
   * The refresh token is stored alongside, so the gateway renews the access
   * token on its own from here on — a merchant should authorise once, not
   * every week.
   */
  @Post('carriers/:id/authorisation')
  @RequirePermission('courier_credential.write')
  async authorise(@Param('id') id: string, @Body() dto: OauthCodeDto, @CurrentUser() principal: Principal) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const cred = courier.credentials.find((c) => c.environment === courier.environment);
    if (!cred?.apiKeyEnc || !cred.apiSecretEnc || !hasSecret(cred.apiKeyEnc) || !hasSecret(cred.apiSecretEnc)) {
      throw new BadRequestException({ code: 'NO_APP_CREDENTIALS', message: 'Store the app key and secret before authorising a seller.' });
    }

    const code = dto.code?.trim();
    const pasted = dto.accessToken?.trim();
    if (!code && !pasted) {
      throw new BadRequestException({ code: 'NOTHING_TO_STORE', message: 'Send either the authorisation code from the callback, or an access token.' });
    }
    if (code && pasted) {
      throw new BadRequestException({ code: 'AMBIGUOUS', message: 'Send one or the other, not both.' });
    }

    const token = code
      ? await this.gateway.exchangeAuthorisationCode(courier.id, code)
      : await this.gateway.storePastedToken(courier.id, pasted!, dto.expiresInSeconds);

    await this.audit(principal, 'CourierCredential', courier.id, 'courier.seller_authorised', null,
      { environment: courier.environment, via: code ? 'oauth_code' : 'pasted_token', seller: token.account, seller_id: token.sellerId, expires_at: token.expiresAt }, true);
    return {
      state: 'ACTIVE',
      via: code ? 'oauth_code' : 'pasted_token',
      access_token_expires_at: token.expiresAt,
      refresh_token_expires_at: token.refreshExpiresAt,
      // A pasted token cannot renew itself, and the screen has to say so.
      renews_itself: token.refreshToken != null,
      seller: { account: token.account, seller_id: token.sellerId, short_code: token.shortCode, country: token.country },
    };
  }

  /**
   * Which of our branches this carrier knows about.
   *
   * A delivery company that treats us as one shipper needs each collection
   * point registered before a parcel can name it — so a branch that is not
   * here yet is a branch whose parcels go out against the default pickup
   * address, which is usually the wrong building.
   */
  @Get('carriers/:id/warehouses')
  @RequirePermission('courier.read')
  async warehouses(@Param('id') id: string) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, select: { name: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const rows = await this.gateway.warehouseState(courierId);
    return {
      courier: courier.name,
      summary: {
        branches: rows.length,
        registered: rows.filter((r) => r.syncedAt).length,
        failing: rows.filter((r) => !r.syncedAt && r.lastError).length,
        no_address: rows.filter((r) => !r.hasAddress).length,
      },
      warehouses: rows.map((r) => ({
        branch_id: r.branchId, seller: r.seller, branch: r.branch,
        external_code: r.externalCode, name: r.name,
        has_address: r.hasAddress, synced_at: r.syncedAt, last_error: r.lastError,
      })),
    };
  }

  /** Registers branches with the carrier. Each is attempted on its own. */
  @Post('carriers/:id/warehouses/sync')
  @RequirePermission('courier.manage')
  async syncWarehouses(@Param('id') id: string, @Body() dto: WarehouseSyncDto, @CurrentUser() principal: Principal) {
    const courierId = intId(id, 'id');
    const exists = await this.prisma.courier.count({ where: { id: courierId } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const result = await this.gateway.syncWarehouses(courierId, dto.branchIds, `admin-${principal.userId}`);
    await this.audit(principal, 'Courier', courierId, 'courier.warehouses_synced', null,
      { attempted: result.attempted, registered: result.registered }, false);
    return result;
  }

  /**
   * Our customer account at the carrier, and whether our shipper identity is
   * tied to it yet.
   *
   * The carrier's CRM id appears in no API call — it is the account on their
   * side that every parcel is billed and collected under — so this is the one
   * place that says which account that is and what they last answered.
   */
  @Get('carriers/:id/account-link')
  @RequirePermission('courier.read')
  async accountLink(@Param('id') id: string) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, select: { name: true, slug: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    if (courier.slug !== 'daraz-express') return { courier: courier.name, supported: false };
    const state = await this.gateway.accountLinkState();
    return {
      courier: courier.name,
      supported: true,
      crm_id: state.crmId,
      external_seller_id: state.externalSellerId,
      platform_name: state.platformName,
      last_attempt: state.last ? {
        at: state.last.at, ok: state.last.ok, code: state.last.code, message: state.last.message, trace_id: state.last.traceId,
        crm_id: state.last.crmId, external_seller_id: state.last.externalSellerId, platform_name: state.last.platformName,
      } : null,
    };
  }

  /** Links our shipper identity to the carrier account, with a one-time bundle code. */
  @Post('carriers/:id/account-link')
  @RequirePermission('courier_credential.write')
  async linkAccount(@Param('id') id: string, @Body() dto: AccountLinkDto, @CurrentUser() principal: Principal) {
    const courierId = intId(id, 'id');
    const exists = await this.prisma.courier.count({ where: { id: courierId } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const a = await this.gateway.linkAccount(courierId, dto.otp, `admin-${principal.userId}`);
    // The code itself is never recorded: it is a credential, and spent.
    await this.audit(principal, 'Courier', courierId, 'courier.account_linked', null,
      { ok: a.ok, code: a.code, trace_id: a.traceId, crm_id: a.crmId, external_seller_id: a.externalSellerId, platform_name: a.platformName }, true);
    return {
      ok: a.ok, code: a.code, message: a.message, trace_id: a.traceId,
      crm_id: a.crmId, external_seller_id: a.externalSellerId, platform_name: a.platformName, at: a.at,
    };
  }

  /**
   * The carrier's own prices, read into a draft rate card.
   *
   * Only for carriers whose API publishes a price (Magnum Xpress `/quote`).
   * The import runs in the background — a full destination × weight sweep is
   * paced under their rate limit and takes minutes — so this answers with the
   * progress, and the screen polls it.
   */
  @Get('carriers/:id/price-import')
  @RequirePermission('courier.read')
  async priceImport(@Param('id') id: string) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, select: { name: true, slug: true, integrationType: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    if (courier.integrationType !== 'API' || !adapterFeatures(courier.slug).priceImport) return { courier: courier.name, supported: false };
    return { courier: courier.name, supported: true, last: await this.gateway.priceImportState(courierId) };
  }

  @Post('carriers/:id/price-import')
  @RequirePermission('pricing_rule.write')
  async startPriceImport(@Param('id') id: string, @CurrentUser() principal: Principal) {
    const courierId = intId(id, 'id');
    const exists = await this.prisma.courier.count({ where: { id: courierId } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const state = await this.gateway.startPriceImport(courierId, BigInt(principal.userId));
    await this.audit(principal, 'Courier', courierId, 'courier.price_import_started', null, { started_at: state.startedAt }, false);
    return state;
  }

  /** Re-attempts an API booking now instead of waiting for the sync loop. */
  @Post('shipments/:trackingNumber/book')
  @RequirePermission('shipment.assign_awb')
  async bookNow(@Param('trackingNumber') trackingNumber: string, @CurrentUser() principal: Principal) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    await this.prisma.shipment.update({ where: { id: resolved.shipmentId }, data: { bookingAttempts: 0, bookingError: null, nextBookingAttemptAt: null } });
    const result = await this.gateway.bookShipment(resolved.shipmentId, `admin-${principal.userId}`);
    await this.audit(principal, 'Shipment', resolved.shipmentId, 'shipment.api_booking_requested', null, result);
    return { tracking_number: resolved.number, ...result };
  }

  /**
   * Sends parcels that are still waiting to the carrier's API, now.
   *
   * Everything here already has a tracking number, a price and a label — what
   * is missing is the carrier's own waybill. Normally the sync loop keeps
   * trying, but it backs off and gives up after five attempts, so a parcel
   * that failed while an API was misconfigured sits in the manual queue long
   * after the configuration was fixed. This is the "try them again now"
   * button, and it resets the attempt counter because the reason they failed
   * has presumably changed.
   *
   * Each parcel is attempted on its own and reports its own outcome: a bulk
   * result that says only "12 failed" is not something anyone can act on.
   */
  @Post('shipments/book-pending')
  @RequirePermission('shipment.assign_awb')
  async bookPending(@Body() dto: BookPendingDto, @CurrentUser() principal: Principal) {
    const limit = dto.limit ?? 50;
    const where: Record<string, unknown> = {
      bookingState: { in: ['PENDING', 'FAILED'] },
      status: { notIn: ['CANCELLED', 'DELIVERED', 'RETURNED'] },
      courierId: dto.courierId != null ? dto.courierId : { not: null },
    };
    if (dto.trackingNumbers?.length) {
      where.trackingNumber = { number: { in: dto.trackingNumbers.map((t) => t.trim()).filter(Boolean) } };
    }

    const shipments = await this.prisma.shipment.findMany({
      where, take: limit, orderBy: { id: 'asc' },
      select: { id: true, trackingNumber: { select: { number: true } }, courier: { select: { name: true, integrationType: true } } },
    });

    const results: { tracking_number: string; carrier: string; outcome: string; detail: string | null; awb?: string }[] = [];
    for (const s of shipments) {
      const number = s.trackingNumber?.number ?? String(s.id);
      if (s.courier?.integrationType !== 'API') {
        results.push({ tracking_number: number, carrier: s.courier?.name ?? '—', outcome: 'SKIPPED', detail: 'This carrier has no API — it is booked by a person' });
        continue;
      }
      // The attempt counter is what stopped the loop retrying; clearing it is
      // the whole point of asking again by hand.
      await this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: 0, bookingError: null, nextBookingAttemptAt: null } });
      const result = await this.gateway.bookShipment(s.id, `admin-${principal.userId}`);
      results.push({
        tracking_number: number, carrier: s.courier.name,
        outcome: result.outcome, detail: 'reason' in result ? (result.reason ?? null) : null,
        ...('awb' in result && result.awb ? { awb: result.awb } : {}),
      });
    }

    const booked = results.filter((r) => r.outcome === 'BOOKED').length;
    await this.audit(principal, 'Shipment', 0, 'shipment.bulk_api_booking', null,
      { attempted: results.length, booked, courierId: dto.courierId ?? null }, false);
    return { attempted: results.length, booked, results };
  }

  /**
   * How many parcels a "send them now" run would pick up, per carrier.
   * Read-only, so a screen can offer the button only when it would do
   * something.
   */
  @Get('shipments/pending-booking')
  @RequirePermission('shipment.read')
  async pendingBooking() {
    const rows = await this.prisma.shipment.groupBy({
      by: ['courierId'],
      where: {
        bookingState: { in: ['PENDING', 'FAILED'] },
        status: { notIn: ['CANCELLED', 'DELIVERED', 'RETURNED'] },
        courierId: { not: null },
      },
      _count: true,
    });
    if (rows.length === 0) return { total: 0, carriers: [] };
    const couriers = await this.prisma.courier.findMany({
      where: { id: { in: rows.map((r) => r.courierId!) } },
      select: { id: true, name: true, integrationType: true, isActive: true },
    });
    const carriers = rows.map((r) => {
      const c = couriers.find((x) => x.id === r.courierId);
      return {
        courier_id: r.courierId, courier: c?.name ?? `carrier ${r.courierId}`,
        integration_type: c?.integrationType ?? 'MANUAL',
        // Only an API carrier can be sent anything; the rest need a person.
        sendable: c?.integrationType === 'API' && c.isActive === true,
        waiting: r._count,
      };
    }).sort((a, b) => b.waiting - a.waiting);
    return { total: carriers.reduce((a, c) => a + c.waiting, 0), carriers };
  }

  /** Runs one pass of booking, event processing and tracking polls. */
  @Post('carriers/sync')
  @RequirePermission('courier.manage')
  async syncNow() {
    return this.gateway.tick();
  }

  // ── Logs, webhooks, health ──────────────────────────────────────────────

  @Get('api-logs')
  @RequirePermission('courier.api_log.read')
  async apiLogs(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.courier_id) where.courierId = Number(query.courier_id);
    if (query.operation) where.operation = query.operation;
    if (query.success === 'true') where.success = true;
    if (query.success === 'false') where.success = false;

    const [rows, total] = await Promise.all([
      this.prisma.courierApiLog.findMany({
        where, skip, take, orderBy: { at: 'desc' },
        include: { courier: { select: { name: true } } },
      }),
      this.prisma.courierApiLog.count({ where }),
    ]);
    return paged(rows.map((l) => ({
      id: l.id.toString(), courier: l.courier.name, operation: l.operation,
      shipment_id: l.shipmentId?.toString() ?? null,
      http_status: l.httpStatus, success: l.success,
      latency_ms: l.latencyMs, error_code: l.errorCode, error_message: l.errorMessage,
      attempt: l.attempt, trace_id: l.traceId, at: l.at,
    })), total, page, perPage);
  }

  /**
   * Is each delivery company we have added actually usable?
   *
   * Carrier health answers "is their API up". This answers the question that
   * comes before it and had no screen at all: a partner can be added, look
   * present in every list, and still be incapable of taking a single parcel —
   * no serviceability rows, no price for its services, credentials for the
   * wrong environment. Each finding names what is missing and what it stops,
   * because "misconfigured" is not something anyone can act on.
   */
  @Get('carrier-readiness')
  @RequirePermission('courier.read')
  async readiness() {
    const couriers = await this.prisma.courier.findMany({
      where: { archivedAt: null }, orderBy: { priority: 'asc' },
      include: {
        services: true,
        credentials: { select: { environment: true } },
        endpoints: { select: { operation: true, environment: true, isActive: true } },
        zones: { select: { id: true, _count: { select: { cities: true } } } },
        _count: { select: { statusMappings: true, shipments: true } },
      },
    });

    const rows = await Promise.all(couriers.map(async (c) => {
      const serviceIds = c.services.map((s) => s.id);
      const activeServices = c.services.filter((s) => s.isActive);
      // Zones and lanes are how a domestic service is routed; an international
      // one is routed by its country rate card alone, so an abroad-only
      // carrier is not faulted for having no Sri Lankan zones.
      const domestic = c.services.length === 0 || c.services.some((s) => s.scope === 'DOMESTIC');
      const [serviceability, pricingRules, unmapped] = await Promise.all([
        serviceIds.length ? this.prisma.courierServiceability.count({ where: { courierServiceId: { in: serviceIds }, isServiceable: true } }) : 0,
        serviceIds.length ? this.prisma.pricingRule.count({ where: { isActive: true, OR: [{ courierServiceId: { in: serviceIds } }, { rateCard: { courierId: c.id, status: 'PUBLISHED' } }] } }) : 0,
        this.prisma.rawCarrierEvent.count({ where: { courierId: c.id, mappedStatus: null } }).catch(() => 0),
      ]);

      // `blocking` stops parcels today; `warning` is something that will bite.
      const problems: { severity: 'blocking' | 'warning'; code: string; detail: string; fix: string }[] = [];
      const add = (severity: 'blocking' | 'warning', code: string, detail: string, fix: string) => problems.push({ severity, code, detail, fix });

      if (c.isDefault && !c.isActive) {
        add('blocking', 'DEFAULT_BUT_DISABLED',
          'This is the default carrier but it is switched off, so the fallback every unrouted parcel lands on cannot take one.',
          'Either enable it or make an active carrier the default.');
      }
      if (c.isActive && c.environment === 'SANDBOX') {
        add('blocking', 'LIVE_ON_SANDBOX',
          'Active and pointed at the sandbox — real parcels are being booked against test infrastructure, and the waybills will not exist.',
          'Switch the environment to production once production credentials are loaded.');
      }
      if (activeServices.length === 0) {
        add('blocking', 'NO_ACTIVE_SERVICE',
          'No active service, so this carrier can never appear in a quote.',
          'Add at least one service with its transit times.');
      }
      if (domestic && (c.zones.length === 0 || c.zones.every((z) => z._count.cities === 0))) {
        add('blocking', 'NO_ZONE_COVERAGE',
          'No zone has any city mapped to it, so no origin or destination resolves to this carrier.',
          'Import their zone list and map cities to it.');
      }
      if (domestic && serviceIds.length > 0 && serviceability === 0) {
        add('blocking', 'NO_SERVICEABILITY',
          'No serviceable origin-destination pair. Every quote will exclude this carrier no matter what it costs.',
          'Add serviceability rows for the lanes they actually run.');
      }
      if (serviceIds.length > 0 && pricingRules === 0) {
        add('blocking', 'NO_RATES',
          'No pricing rule references any of its services, so there is no cost to quote and nothing to book a margin on.',
          'Load their rate card in Pricing → rate matrix.');
      }
      if (c.integrationType === 'API') {
        if (!c.credentials.some((cr) => cr.environment === c.environment)) {
          add('blocking', 'NO_CREDENTIALS',
            `No credentials stored for ${c.environment.toLowerCase()}, so every call authenticates as nobody.`,
            'Add the API credentials for this environment.');
        }
        const live = c.endpoints.filter((e) => e.isActive && e.environment === c.environment);
        if (!live.some((e) => e.operation === 'CREATE_SHIPMENT')) {
          add('blocking', 'NO_BOOKING_ENDPOINT',
            'No create-shipment endpoint, so bookings fall to the manual queue instead of going to their API.',
            'Map the booking endpoint, or set the carrier to manual if that is intended.');
        }
        if (!live.some((e) => e.operation === 'TRACK')) {
          add('warning', 'NO_TRACKING_ENDPOINT',
            'No tracking endpoint or webhook, so parcels will sit on their last known status until someone updates them by hand.',
            'Map the tracking endpoint or configure their webhook.');
        }
      }
      if (c._count.statusMappings === 0) {
        add('warning', 'NO_STATUS_MAP',
          'None of their status codes are mapped, so their events land in the unmapped inbox rather than moving parcels.',
          'Add status mappings, or work the unmapped-event inbox once traffic starts.');
      }
      if (unmapped > 0) {
        add('warning', 'UNMAPPED_EVENTS',
          `${unmapped} carrier event(s) arrived with a code nobody has mapped, so those parcels did not move.`,
          'Map the codes in Delivery network → status mapping.');
      }
      if (c.remitsNetOfFreight === false && c._count.shipments > 0) {
        // Not a fault — just the setting most often left wrong, and the one
        // that makes every remittance import as a dispute when it is.
        add('warning', 'CHECK_REMITTANCE_MODE',
          'Recorded as paying us the full COD and invoicing freight separately. If they actually deduct freight before remitting, every import will look like a shortfall.',
          'Set "deducts freight before remitting" on the carrier if that is how they settle.');
      }

      const blocking = problems.filter((p) => p.severity === 'blocking').length;
      return {
        courier_id: c.id, courier: c.name, slug: c.slug,
        integration_type: c.integrationType, environment: c.environment,
        is_active: c.isActive, is_default: c.isDefault, shipments: c._count.shipments,
        services: c.services.length, active_services: activeServices.length,
        zones: c.zones.length, serviceable_lanes: serviceability, pricing_rules: pricingRules,
        status: blocking > 0 ? 'CANNOT_SHIP' : problems.length > 0 ? 'NEEDS_ATTENTION' : 'READY',
        problems,
      };
    }));

    return {
      carriers: rows,
      summary: {
        total: rows.length,
        ready: rows.filter((r) => r.status === 'READY').length,
        needs_attention: rows.filter((r) => r.status === 'NEEDS_ATTENTION').length,
        cannot_ship: rows.filter((r) => r.status === 'CANNOT_SHIP').length,
      },
    };
  }

  @Get('carrier-health')
  @RequirePermission('courier.read')
  async health() {
    const since = new Date(Date.now() - 24 * 3_600_000);
    const couriers = await this.prisma.courier.findMany({
      where: { archivedAt: null }, orderBy: { priority: 'asc' },
      select: { id: true, name: true, integrationType: true, isActive: true, breakerState: true, breakerFailures: true },
    });

    const results = await Promise.all(couriers.map(async (c) => {
      if (c.integrationType === 'MANUAL') {
        const openTasks = await this.prisma.manualBookingTask.count({
          where: { courierId: c.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        });
        const overdue = await this.prisma.manualBookingTask.count({
          where: { courierId: c.id, status: { in: ['OPEN', 'IN_PROGRESS'] }, slaDueAt: { lt: new Date() } },
        });
        return {
          courier_id: c.id, name: c.name, integration_type: c.integrationType,
          // A manual carrier's health is its queue, not an API. Reporting
          // "healthy" because there is nothing to call would hide a backlog.
          status: overdue > 0 ? 'WARNING' : 'HEALTHY',
          success_rate: null, avg_response_ms: null,
          requests_24h: 0, failures_24h: 0,
          last_success_at: null, last_failure_at: null,
          breaker_state: c.breakerState,
          detail: `${openTasks} booking(s) awaiting an operator${overdue > 0 ? `, ${overdue} past SLA` : ''}`,
        };
      }

      const [total, failures, lastSuccess, lastFailure, agg] = await Promise.all([
        this.prisma.courierApiLog.count({ where: { courierId: c.id, at: { gte: since } } }),
        this.prisma.courierApiLog.count({ where: { courierId: c.id, at: { gte: since }, success: false } }),
        this.prisma.courierApiLog.findFirst({ where: { courierId: c.id, success: true }, orderBy: { at: 'desc' }, select: { at: true } }),
        this.prisma.courierApiLog.findFirst({ where: { courierId: c.id, success: false }, orderBy: { at: 'desc' }, select: { at: true } }),
        this.prisma.courierApiLog.aggregate({ where: { courierId: c.id, at: { gte: since } }, _avg: { latencyMs: true } }),
      ]);

      const rate = total > 0 ? Math.round(((total - failures) / total) * 100) : null;
      let status: string;
      if (!c.isActive) status = 'OFFLINE';
      else if (c.breakerState === 'OPEN') status = 'CRITICAL';
      else if (total === 0) status = 'NO_TRAFFIC';
      else if (rate! < 80) status = 'CRITICAL';
      else if (rate! < 95) status = 'WARNING';
      else status = 'HEALTHY';

      return {
        courier_id: c.id, name: c.name, integration_type: c.integrationType, status,
        success_rate: rate, avg_response_ms: agg._avg.latencyMs ? Math.round(agg._avg.latencyMs) : null,
        requests_24h: total, failures_24h: failures,
        last_success_at: lastSuccess?.at ?? null, last_failure_at: lastFailure?.at ?? null,
        breaker_state: c.breakerState,
        detail: total === 0 ? 'No API traffic in the last 24 hours' : null,
      };
    }));

    return results;
  }

  @Get('webhooks')
  @RequirePermission('courier.read')
  async webhooks() {
    const couriers = await this.prisma.courier.findMany({
      where: { archivedAt: null },
      select: { id: true, name: true, slug: true, integrationType: true, isActive: true },
    });
    const appUrl = process.env.APP_URL ?? 'https://leoex.lk';

    return Promise.all(couriers.map(async (c) => {
      const [last, failed, unmapped, total] = await Promise.all([
        this.prisma.rawCarrierEvent.findFirst({
          where: { courierId: c.id, source: 'WEBHOOK' }, orderBy: { receivedAt: 'desc' },
          select: { receivedAt: true, processedAt: true, signatureOk: true },
        }),
        this.prisma.rawCarrierEvent.count({ where: { courierId: c.id, mapResult: 'SIGNATURE_FAILED' } }),
        this.prisma.rawCarrierEvent.count({ where: { courierId: c.id, mapResult: 'UNMAPPED' } }),
        this.prisma.rawCarrierEvent.count({ where: { courierId: c.id } }),
      ]);
      return {
        courier_id: c.id, courier: c.name,
        url: `${appUrl}/hooks/courier/${c.slug}`,
        integration_type: c.integrationType,
        is_active: c.isActive,
        events_total: total,
        last_received_at: last?.receivedAt ?? null,
        last_processed_at: last?.processedAt ?? null,
        signature_failures: failed,
        unmapped_events: unmapped,
        status: !c.isActive ? 'DISABLED'
          : failed > 0 ? 'SIGNATURE_FAILING'
          : total === 0 ? 'NEVER_RECEIVED'
          : 'RECEIVING',
      };
    }));
  }

  // ── Status mapping ──────────────────────────────────────────────────────

  @Get('status-mappings')
  @RequirePermission('status_mapping.manage')
  async mappings(@Query() query: { courier_id?: string }, @CurrentUser() principal: Principal) {
    // The full raw payload (PII, COD amounts) is Super Admin territory;
    // everyone else sees the status fields, which is all a mapping needs.
    const fullPayload = holdsPermission(principal, 'courier_credential.read').allowed;
    const where: Record<string, unknown> = {};
    if (query.courier_id) where.courierId = Number(query.courier_id);
    const [rows, unmapped] = await Promise.all([
      this.prisma.courierStatusMap.findMany({
        where, orderBy: [{ courierId: 'asc' }, { priority: 'desc' }],
        include: { courier: { select: { name: true } } },
      }),
      this.prisma.rawCarrierEvent.findMany({
        where: { mapResult: 'UNMAPPED' }, orderBy: { receivedAt: 'desc' }, take: 50,
        include: { courier: { select: { id: true, name: true } } },
      }),
    ]);
    return {
      statuses: SHIPMENT_STATUSES,
      mappings: rows.map((m) => ({
        id: m.id.toString(), courier_id: m.courierId,
        courier: m.courier?.name ?? 'Any carrier',
        raw_code: m.rawCode, raw_text_pattern: m.rawTextPattern,
        internal_status: m.internalStatus, is_terminal: m.isTerminal, priority: m.priority,
      })),
      unmapped: unmapped.map((e) => ({
        id: e.id.toString(), courier_id: e.courier.id, courier: e.courier.name,
        awb: e.awb, payload: fullPayload ? e.payload : redactEventPayload(e.payload) ?? {}, received_at: e.receivedAt,
      })),
    };
  }

  @Post('carriers/:id/status-mappings')
  @RequirePermission('status_mapping.manage')
  async addMapping(@Param('id') id: string, @Body() dto: MappingDto, @CurrentUser() principal: Principal) {
    if (!dto.rawCode && !dto.rawTextPattern) {
      throw new BadRequestException({
        code: 'MAPPING_EMPTY',
        message: 'Give either a carrier status code or a text pattern to match on',
      });
    }
    if (dto.rawTextPattern) assertSafePattern(dto.rawTextPattern.trim());
    const row = await this.prisma.courierStatusMap.create({
      data: {
        courierId: Number(id), rawCode: dto.rawCode?.trim().toUpperCase() ?? null,
        rawTextPattern: dto.rawTextPattern?.trim() ?? null,
        internalStatus: dto.internalStatus,
        isTerminal: ['DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED'].includes(dto.internalStatus),
        priority: dto.priority ?? 100, createdBy: BigInt(principal.userId),
      },
    });
    await this.audit(principal, 'CourierStatusMap', Number(id), 'status_mapping.created', null,
      { rawCode: dto.rawCode, internalStatus: dto.internalStatus });
    return { id: row.id.toString(), internal_status: row.internalStatus };
  }

  @Delete('status-mappings/:id')
  @RequirePermission('status_mapping.manage')
  async removeMapping(@Param('id') id: string, @CurrentUser() principal: Principal) {
    await this.prisma.courierStatusMap.delete({ where: { id: BigInt(id) } });
    await this.audit(principal, 'CourierStatusMap', 0, 'status_mapping.deleted', { id }, null);
    return { deleted: true };
  }

  private async audit(
    principal: Principal, entityType: string, entityId: number | bigint,
    action: string, oldValue: unknown, newValue: unknown, sensitive = false,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(principal.userId),
        actorRole: principal.roleSlugs.join(','),
        entityType, entityId: String(entityId), action,
        oldValue: (oldValue ?? undefined) as never, newValue: (newValue ?? undefined) as never,
        isSensitive: sensitive,
      },
    });
  }
}
