import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { persistUpload } from '../../common/file-store.js';
import { decryptSecret, encryptSecret, hasSecret, maskSecret } from '../../common/vault.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { contentHash, mapCarrierStatus } from '../tracking/status-mapper.js';
import { applyShipmentStatus } from '../tracking/status-apply.js';
import { CarrierError, type CarrierAdapter, type CreateShipmentRequest, type PartyDetails, type RawTrackingEvent } from './adapter.contract.js';
import { canAttempt, decideRetry, recordFailure, recordSuccess, tick as breakerTick, type BreakerSnapshot } from './circuit-breaker.js';
import { redactSecrets } from './field-map.js';
import { LazopAdapter, type LazopCallLog, type LazopEndpoint, type LazopToken } from './adapters/lazop.adapter.js';
import { adapterFeatures, adapterForSlug } from './adapters/registry.js';
import { MagnumXpressAdapter } from './adapters/magnum-xpress.adapter.js';
import { computeSpecificity } from '../pricing/specificity.js';
import { DexEpisAdapter } from './adapters/dex-epis.adapter.js';
import { DEX_ACCOUNT_LINK_KEY, dexBookingBlocker, readDexIdentity, uniqueWarehouseNames, warehouseCodeFor } from './adapters/dex-identity.js';
/** The carrier slug served by the EPIS adapter (see adapters/registry.ts). */
const NATIVE_DEX_SLUG = 'daraz-express';

type CourierWithConfig = Prisma.CourierGetPayload<{ include: { endpoints: true; credentials: true } }>;

const MAX_BOOKING_ATTEMPTS = 5;
/** Statuses a parcel can be booked with the carrier in — before anyone has collected it. */
const BOOKABLE_STATUSES: readonly ShipmentStatus[] = ['CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'];
/** How long one booking attempt holds the parcel before another may try. */
const BOOKING_LEASE_MS = 5 * 60_000;
/** Renew a seller authorisation this long before it lapses. */
const TOKEN_RENEW_MARGIN_MS = 30 * 60_000;
const POLL_EVERY_MS = 10 * 60_000;
const POLL_STALE_MS = 10 * 60_000;
const TERMINAL: ShipmentStatus[] = (Object.keys(STATUS_META) as ShipmentStatus[]).filter((s) => STATUS_META[s].isTerminal);

/**
 * The runtime behind the carrier adapters.
 *
 * Three loops, one service: book shipments that are waiting on an API
 * carrier, turn stored raw carrier events into shipment status changes, and
 * poll tracking for carriers that do not push. Everything is idempotent and
 * re-entrant — a crash mid-loop leaves rows that the next tick picks up — so
 * no queue infrastructure is needed to be correct, only to be fast.
 */

/**
 * A branch a carrier should know about: open, and belonging to an approved
 * shop. A suspended or pending shop's counter is not somewhere a rider should
 * be sent, and DEX asked for the approved list only.
 */
/** One attempt at linking our shipper identity to our DEX customer account. */
export interface AccountLinkAttempt {
  readonly at: string;
  readonly ok: boolean;
  readonly code: string | null;
  readonly message: string;
  /** DEX's reference for the call — the value their support can look up. */
  readonly traceId: string | null;
  readonly crmId: string | null;
  readonly externalSellerId: string | null;
  readonly platformName: string;
}

/** Progress of a carrier price import, as kept in system settings. */
export interface PriceImportState {
  readonly state: 'RUNNING' | 'DONE' | 'FAILED';
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  rateCardId: string | null;
  done: number;
  total: number;
  written: number;
  failed: number;
  unknownCountries: string[];
  errors: string[];
  message: string;
}

const priceImportKey = (slug: string) => `carriers.${slug}.priceImport`;

const COLLECTION_POINT = { companyId: 1, isActive: true, deletedAt: null, seller: { status: 'APPROVED' as const, deletedAt: null } };

@Injectable()
export class CarrierGatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CarrierGatewayService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private eventsBusy = false;
  private eventsQueued = false;

  /**
   * Runs the raw-event loop at most once at a time. A webhook arriving while
   * a loop is running queues one more pass rather than spawning a concurrent
   * loop — two loops could apply two events for the same shipment in the
   * wrong order.
   */
  async processRawEventsSerial(limit: number): Promise<number> {
    if (this.eventsBusy) { this.eventsQueued = true; return 0; }
    this.eventsBusy = true;
    try {
      let n = await this.processRawEvents(limit);
      while (this.eventsQueued) { this.eventsQueued = false; n += await this.processRawEvents(limit); }
      return n;
    } finally { this.eventsBusy = false; }
  }
  private lastPollAt = 0;

  constructor(private readonly prisma: PrismaService, private readonly ledger: LedgerService, private readonly notifications: NotificationsService) {}

  onModuleInit(): void {
    const every = Number(process.env.CARRIER_SYNC_INTERVAL_MS ?? 60_000);
    if (!every || process.env.NODE_ENV === 'test') return;
    void this.reclaimOrphanedEvents();
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref();
    this.logger.log(`Carrier sync every ${every} ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass of every loop. Safe to call from anywhere; overlapping calls coalesce. */
  async tick(): Promise<{ booked: number; processed: number; polled: number }> {
    if (this.busy) return { booked: 0, processed: 0, polled: 0 };
    this.busy = true;
    try {
      const booked = await this.bookPending(20);
      let polled = 0;
      if (Date.now() - this.lastPollAt > POLL_EVERY_MS) {
        this.lastPollAt = Date.now();
        polled = await this.pollTracking(100);
      }
      const processed = await this.processRawEventsSerial(200);
      return { booked, processed, polled };
    } catch (err) {
      this.logger.error(`Carrier sync failed: ${(err as Error)?.message ?? err}`);
      return { booked: 0, processed: 0, polled: 0 };
    } finally {
      this.busy = false;
    }
  }

  /**
   * A row left in PROCESSING belongs to a worker that died mid-event. This
   * process is the only worker, so anything PROCESSING at start-up is an
   * orphan and goes back to the queue.
   */
  private async reclaimOrphanedEvents(): Promise<void> {
    try {
      const { count } = await this.prisma.rawCarrierEvent.updateMany({ where: { mapResult: 'PROCESSING' }, data: { mapResult: 'PENDING' } });
      if (count > 0) this.logger.warn(`Re-queued ${count} raw event(s) orphaned in PROCESSING`);
    } catch (err) {
      this.logger.warn(`orphan reclaim failed: ${(err as Error)?.message ?? err}`);
    }
  }

  // ═══ Adapters ═══════════════════════════════════════════════════════════

  async adapterFor(courier: CourierWithConfig, traceId = 'sync'): Promise<{ adapter: CarrierAdapter & { probe?: LazopAdapter['probe'] }; ctx: { courierId: number; environment: 'SANDBOX' | 'PRODUCTION'; traceId: string } }> {
    const env = courier.environment;
    const cred = courier.credentials.find((c) => c.environment === env);
    const endpoints: LazopEndpoint[] = courier.endpoints
      .filter((e) => e.environment === env && e.isActive)
      .map((e) => ({
        operation: e.operation, baseUrl: e.baseUrl.replace(/\/$/, ''), path: e.path, method: e.method,
        headers: e.headers as Record<string, unknown> | null,
        requestMap: e.requestMap as Record<string, string> | null,
        responseMap: e.responseMap as Record<string, string> | null,
        timeoutMs: e.timeoutMs,
      }));
    // Credentials are encrypted at rest; decryptSecret also accepts rows written before that was true.
    const secret = (v: string | null | undefined) => (v ? decryptSecret(v) : null);
    // A seller authorisation expires — Daraz issues an access token good for
    // days, not months. Renewing it here, on the way to building the adapter,
    // is what keeps a working integration working without anyone re-pasting a
    // code every week; a failure is logged and the old token still tried,
    // because a stale token that might work beats no call at all.
    const accessToken = cred ? await this.freshAccessToken(courier, cred, endpoints, traceId) : null;
    // Which class speaks for this carrier is decided in the adapters registry,
    // never here: the gateway does not know one courier's name from another's.
    const adapter = adapterForSlug(courier.slug, endpoints, {
      appKey: secret(cred?.apiKeyEnc), appSecret: secret(cred?.apiSecretEnc),
      integrationCode: secret(cred?.accountIdEnc), accessToken,
    }, {
      fetch: (url, init) => fetch(url, init),
      log: (entry) => this.logCall(courier.id, entry, traceId),
    });
    // Who we are to this carrier — the shipper account and platform name they
    // registered for us. Carried on the adapter rather than passed to every
    // call, because every call needs it and forgetting it once produces a
    // booking the carrier attributes to nobody.
    if (adapter instanceof DexEpisAdapter) adapter.withIdentity(await readDexIdentity(this.prisma));
    if (cred) {
      await this.prisma.courierCredential.update({ where: { id: cred.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return { adapter, ctx: { courierId: courier.id, environment: env, traceId } };
  }

  /**
   * A usable access token for this carrier, refreshed if it is about to lapse.
   *
   * The refresh token and the seller it belongs to live in `extraEnc` as
   * encrypted JSON: they are as sensitive as the access token itself, and
   * keeping them beside it means one row describes the whole authorisation.
   */
  private async freshAccessToken(
    courier: CourierWithConfig,
    cred: CourierWithConfig['credentials'][number],
    endpoints: LazopEndpoint[],
    traceId: string,
  ): Promise<string | null> {
    const current = cred.tokenCache ? decryptSecret(cred.tokenCache) : null;
    const extra = readTokenExtra(cred.extraEnc);
    if (!current && !extra.refreshToken) return null;

    // Renew a little early. A token that expires between this check and the
    // carrier call would fail the whole booking for the sake of seconds.
    const stillGood = cred.tokenExpiresAt != null && cred.tokenExpiresAt.getTime() - Date.now() > TOKEN_RENEW_MARGIN_MS;
    if (stillGood || !extra.refreshToken) return current;
    if (extra.refreshExpiresAt && extra.refreshExpiresAt.getTime() < Date.now()) {
      this.logger.warn(`${courier.slug}: the seller authorisation has fully expired — someone must authorise the app again`);
      return current;
    }

    try {
      const refresher = adapterForSlug(courier.slug, endpoints, {
        appKey: cred.apiKeyEnc ? decryptSecret(cred.apiKeyEnc) : null,
        appSecret: cred.apiSecretEnc ? decryptSecret(cred.apiSecretEnc) : null,
        integrationCode: null, accessToken: null,
      }, { fetch: (url, init) => fetch(url, init), log: (entry) => this.logCall(courier.id, entry, traceId) });
      const token = await refresher.refreshAccessToken(extra.refreshToken, { courierId: courier.id, environment: courier.environment, traceId });
      await this.storeToken(cred.id, token);
      this.logger.log(`${courier.slug}: seller authorisation renewed, valid until ${token.expiresAt.toISOString()}`);
      return token.accessToken;
    } catch (err) {
      this.logger.warn(`${courier.slug}: could not renew the seller authorisation — ${(err as Error)?.message ?? err}`);
      return current;
    }
  }

  /**
   * Turns the authorisation code a seller's login produced into a stored token.
   *
   * Separate from `adapterFor` because it is the one moment there is no token
   * yet: the call is signed with the app credentials alone.
   */
  async exchangeAuthorisationCode(courierId: number, code: string): Promise<LazopToken> {
    const courier = await this.prisma.courier.findUniqueOrThrow({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    const cred = courier.credentials.find((c) => c.environment === courier.environment);
    if (!cred?.apiKeyEnc || !cred.apiSecretEnc || !hasSecret(cred.apiKeyEnc) || !hasSecret(cred.apiSecretEnc)) {
      throw new CarrierError('The app key and secret are not stored for this environment', 'AUTH_FAILED', false);
    }
    const endpoints: LazopEndpoint[] = courier.endpoints
      .filter((e) => e.environment === courier.environment && e.isActive)
      .map((e) => ({ operation: e.operation, baseUrl: e.baseUrl.replace(/\/$/, ''), path: e.path, method: e.method, headers: null, requestMap: null, responseMap: null, timeoutMs: e.timeoutMs }));
    if (endpoints.length === 0) {
      throw new CarrierError('This carrier has no endpoints configured, so there is no host to authorise against', 'NOT_SUPPORTED', false);
    }
    const adapter = adapterForSlug(courier.slug, endpoints, {
      appKey: decryptSecret(cred.apiKeyEnc), appSecret: decryptSecret(cred.apiSecretEnc),
      integrationCode: null, accessToken: null,
    }, { fetch: (url, init) => fetch(url, init), log: (entry) => this.logCall(courier.id, entry, 'authorise') });

    const token = await adapter.exchangeAuthCode(code, { courierId: courier.id, environment: courier.environment, traceId: 'authorise' });
    await this.storeToken(cred.id, token);
    this.logger.log(`${courier.slug}: authorised by ${token.account ?? 'a seller'}, token valid until ${token.expiresAt.toISOString()}`);
    return token;
  }

  // ═══ Collection points ══════════════════════════════════════════════════

  /**
   * Every branch this carrier should know about, and whether it does.
   *
   * The row is created here rather than when a branch is — a branch belongs to
   * LEOEX whether or not any carrier has heard of it, and inventing carrier
   * rows for a carrier that will never be used is noise. Codes are derived,
   * never chosen: `LEOEX-B<branchId>` is stable across a rename and unique
   * across every seller, which a branch's own "MAIN" is not.
   */
  /** Unique carrier-facing names for every collection point, oldest branch first. */
  private async warehouseNames(): Promise<Map<number, string>> {
    const all = await this.prisma.branch.findMany({
      where: COLLECTION_POINT,
      select: { id: true, name: true, seller: { select: { businessName: true } } },
    });
    return uniqueWarehouseNames(all.map((b) => ({ id: b.id, businessName: b.seller.businessName, branchName: b.name })));
  }

  async warehouseState(courierId: number): Promise<{
    branchId: number; seller: string; branch: string; externalCode: string; name: string;
    hasAddress: boolean; syncedAt: Date | null; lastError: string | null;
  }[]> {
    const [branches, rows, names] = await Promise.all([
      this.prisma.branch.findMany({
        where: COLLECTION_POINT,
        include: { seller: { select: { businessName: true } }, address: true },
        orderBy: { id: 'asc' },
      }),
      this.prisma.carrierWarehouse.findMany({ where: { courierId } }),
      this.warehouseNames(),
    ]);
    const by = new Map(rows.map((r) => [r.branchId, r]));
    return branches.map((b) => {
      const row = by.get(b.id);
      return {
        branchId: b.id,
        seller: b.seller.businessName,
        branch: b.name,
        externalCode: row?.externalCode ?? warehouseCodeFor(b.id),
        // What will be sent on the next sync, not what was sent last time —
        // the screen shows the name DEX is about to receive.
        name: names.get(b.id) ?? row?.name ?? '',
        // A collection point with no address cannot be registered anywhere.
        hasAddress: b.address != null,
        syncedAt: row?.syncedAt ?? null,
        lastError: row?.lastError ?? null,
      };
    });
  }

  /**
   * Registers branches with a carrier, and records what came back.
   *
   * Each branch is attempted on its own: one bad address must not stop the
   * other nine from being registered, and the failure is stored on that row so
   * the screen can say which branch and why rather than "sync failed".
   */
  async syncWarehouses(courierId: number, branchIds?: readonly number[], traceId = 'warehouse-sync'): Promise<{
    attempted: number; registered: number;
    results: { branchId: number; code: string; ok: boolean; detail: string }[];
  }> {
    const courier = await this.prisma.courier.findUniqueOrThrow({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    const { adapter, ctx } = await this.adapterFor(courier, traceId);
    if (!(adapter instanceof DexEpisAdapter)) {
      throw new CarrierError(`${courier.name} does not register collection points over its API`, 'NOT_SUPPORTED', false);
    }

    // Names are made unique across every collection point, not just the ones
    // being synced now, or syncing one branch could reuse another's name.
    const names = await this.warehouseNames();
    const branches = await this.prisma.branch.findMany({
      where: { ...COLLECTION_POINT, ...(branchIds?.length ? { id: { in: [...branchIds] } } : {}) },
      include: { seller: { select: { businessName: true } }, address: { include: { country: { select: { iso2: true } } } }, pickupLocations: { where: { isActive: true }, take: 1 } },
      orderBy: { id: 'asc' },
    });

    const results: { branchId: number; code: string; ok: boolean; detail: string }[] = [];
    for (const b of branches) {
      const code = warehouseCodeFor(b.id);
      const name = names.get(b.id) ?? b.name;
      const address = b.address;
      if (!address) {
        results.push({ branchId: b.id, code, ok: false, detail: 'The branch has no address, so there is nothing to register' });
        continue;
      }
      const pickup = b.pickupLocations[0];
      const existing = await this.prisma.carrierWarehouse.findUnique({ where: { courierId_branchId: { courierId, branchId: b.id } } });
      try {
        const result = await adapter.upsertWarehouse({
          code, name, type: 'NORMAL',
          carrierAddressId: existing?.carrierAddressId ?? null,
          contact: {
            name: pickup?.contactName ?? b.name,
            phone: pickup?.contactPhone ?? b.phone ?? '',
            email: b.email,
            line1: address.line1, line2: address.line2, city: address.cityName,
            district: address.district, postalCode: address.postalCode,
            countryIso2: address.country.iso2,
            latitude: address.latitude, longitude: address.longitude,
          },
        }, ctx);
        await this.prisma.carrierWarehouse.upsert({
          where: { courierId_branchId: { courierId, branchId: b.id } },
          update: { name, carrierAddressId: result.carrierAddressId ?? existing?.carrierAddressId ?? null, syncedAt: new Date(), lastError: null },
          create: { companyId: 1, courierId, branchId: b.id, externalCode: code, name, carrierAddressId: result.carrierAddressId, syncedAt: new Date() },
        });
        results.push({ branchId: b.id, code, ok: true, detail: result.carrierAddressId ? `Registered; they resolved the address to ${result.carrierAddressId}` : 'Registered' });
      } catch (err) {
        const detail = (err as Error)?.message ?? String(err);
        await this.prisma.carrierWarehouse.upsert({
          where: { courierId_branchId: { courierId, branchId: b.id } },
          update: { name, lastError: detail.slice(0, 500) },
          create: { companyId: 1, courierId, branchId: b.id, externalCode: code, name, lastError: detail.slice(0, 500) },
        });
        results.push({ branchId: b.id, code, ok: false, detail });
      }
    }
    return { attempted: results.length, registered: results.filter((r) => r.ok).length, results };
  }

  /**
   * Where the link between our shipper identity and our DEX customer account
   * stands: who we say we are, which CRM account that should resolve to, and
   * what DEX said the last time someone tried to tie the two together.
   */
  async accountLinkState(): Promise<{
    crmId: string | null; externalSellerId: string | null; platformName: string;
    last: AccountLinkAttempt | null;
  }> {
    const [identity, row] = await Promise.all([
      readDexIdentity(this.prisma),
      this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: DEX_ACCOUNT_LINK_KEY } }, select: { value: true } }),
    ]);
    const v = row?.value;
    const last = v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as AccountLinkAttempt) : null;
    return { crmId: identity.crmId ?? null, externalSellerId: identity.externalSellerId, platformName: identity.platformName, last };
  }

  /**
   * Ties our `externalSellerId` to our DEX customer account with a bundle code.
   *
   * The outcome is kept either way. A refusal is the more useful of the two to
   * keep: it carries DEX's own trace id, which is the one thing their support
   * can look up, and the api-log has no operation to file this call under.
   */
  async linkAccount(courierId: number, otp: string, traceId = 'account-link'): Promise<AccountLinkAttempt> {
    const courier = await this.prisma.courier.findUniqueOrThrow({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    const { adapter, ctx } = await this.adapterFor(courier, traceId);
    if (!(adapter instanceof DexEpisAdapter)) {
      throw new CarrierError(`${courier.name} does not link an account over its API`, 'NOT_SUPPORTED', false);
    }
    const identity = await readDexIdentity(this.prisma);
    const base = { at: new Date().toISOString(), crmId: identity.crmId ?? null, externalSellerId: identity.externalSellerId, platformName: identity.platformName };
    let attempt: AccountLinkAttempt;
    try {
      const result = await adapter.linkAccount(otp, ctx);
      attempt = { ...base, ok: true, code: null, message: 'DEX linked the account', traceId: result.traceId };
    } catch (err) {
      if (!(err instanceof CarrierError)) throw err;
      const raw = err.raw as Record<string, unknown> | undefined;
      const trace = raw && typeof raw === 'object' ? (raw.traceId ?? raw._trace_id_ ?? raw.request_id) : null;
      attempt = { ...base, ok: false, code: String((raw && typeof raw === 'object' ? (raw.errorCode ?? raw.code) : null) ?? err.code), message: err.message.slice(0, 500), traceId: trace ? String(trace) : null };
    }
    await this.prisma.systemSetting.upsert({
      where: { companyId_key: { companyId: 1, key: DEX_ACCOUNT_LINK_KEY } },
      update: { value: attempt as never },
      create: {
        companyId: 1, key: DEX_ACCOUNT_LINK_KEY, value: attempt as never, valueType: 'json',
        description: 'What Daraz Express answered the last time our shipper identity was linked to our DEX customer account. Written by the carrier API tab — not edited by hand.',
      },
    });
    return attempt;
  }

  /**
   * Stores an access token someone obtained elsewhere — the Daraz console's
   * API Explorer, typically.
   *
   * Deliberately kept as a second-class path. There is no refresh token with
   * it, so nothing can renew it and it will simply stop working in a few days;
   * `renews_itself: false` on the response is what the screen warns on. It
   * exists because it is the fastest way to prove an integration works before
   * the callback round-trip has been set up, and proving it works is worth
   * more than insisting on the tidy route first.
   */
  async storePastedToken(courierId: number, accessToken: string, expiresInSeconds?: number): Promise<LazopToken> {
    const courier = await this.prisma.courier.findUniqueOrThrow({ where: { id: courierId }, include: { credentials: true } });
    const cred = courier.credentials.find((c) => c.environment === courier.environment);
    if (!cred) throw new CarrierError('This carrier has no credential row for its current environment', 'AUTH_FAILED', false);
    // Daraz issues about seven days; erring short only means an earlier retry,
    // while erring long means calls that fail for a reason nobody can see.
    const token: LazopToken = {
      accessToken,
      expiresAt: new Date(Date.now() + (expiresInSeconds ?? 7 * 24 * 3600) * 1000),
      refreshToken: null, refreshExpiresAt: null,
      account: null, sellerId: null, shortCode: null, country: null,
    };
    await this.storeToken(cred.id, token);
    this.logger.warn(`${courier.slug}: an access token was pasted in — it cannot renew itself and will need replacing by ${token.expiresAt.toISOString()}`);
    return token;
  }

  /** Writes a token bundle onto the credential row, every secret encrypted. */
  async storeToken(credentialId: bigint, token: LazopToken): Promise<void> {
    await this.prisma.courierCredential.update({
      where: { id: credentialId },
      data: {
        tokenCache: encryptSecret(token.accessToken),
        tokenExpiresAt: token.expiresAt,
        extraEnc: encryptSecret(JSON.stringify({
          refresh_token: token.refreshToken,
          refresh_expires_at: token.refreshExpiresAt?.toISOString() ?? null,
          account: token.account, seller_id: token.sellerId,
          short_code: token.shortCode, country: token.country,
        })),
        rotatedAt: new Date(),
      },
    });
  }

  private async logCall(courierId: number, entry: LazopCallLog, traceId: string, shipmentId: bigint | null = null): Promise<void> {
    const clip = (v: unknown) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v ?? null);
      return s.length > 20_000 ? { truncated: true, head: s.slice(0, 20_000) } : v;
    };
    await this.prisma.courierApiLog.create({
      data: {
        courierId, operation: entry.operation as never, shipmentId,
        requestRedacted: redactSecrets({ url: entry.url, params: entry.request }) as never,
        responseBody: clip(redactSecrets(entry.response)) as never,
        httpStatus: entry.httpStatus, latencyMs: entry.latencyMs, success: entry.success,
        errorCode: entry.errorCode ?? null, errorMessage: entry.errorMessage ?? null, traceId,
      },
    }).catch((err) => this.logger.warn(`api log write failed: ${(err as Error).message}`));
  }

  private breakerOf(c: { breakerState: string; breakerFailures: number; breakerOpenedAt: Date | null }): BreakerSnapshot {
    return { state: c.breakerState as BreakerSnapshot['state'], failures: c.breakerFailures, successes: 0, openedAt: c.breakerOpenedAt };
  }

  private async saveBreaker(courierId: number, snap: BreakerSnapshot): Promise<void> {
    await this.prisma.courier.update({
      where: { id: courierId },
      data: { breakerState: snap.state, breakerFailures: snap.failures, breakerOpenedAt: snap.openedAt },
    });
  }

  // ═══ Booking ════════════════════════════════════════════════════════════

  /** Books every shipment waiting on an API carrier, oldest first. */
  async bookPending(limit: number): Promise<number> {
    const rows = await this.prisma.shipment.findMany({
      where: { bookingState: 'PENDING', bookingAttempts: { lt: MAX_BOOKING_ATTEMPTS }, OR: [{ nextBookingAttemptAt: null }, { nextBookingAttemptAt: { lte: new Date() } }], courier: { integrationType: 'API', isActive: true, archivedAt: null }, status: { notIn: ['CANCELLED'] } },
      orderBy: { createdAt: 'asc' }, take: limit, select: { id: true },
    });
    let booked = 0;
    for (const r of rows) {
      const result = await this.bookShipment(r.id).catch((err) => { this.logger.error(`book ${r.id}: ${(err as Error).message}`); return { outcome: 'ERROR' as const }; });
      if (result.outcome === 'BOOKED') booked++;
    }
    return booked;
  }

  async bookShipment(shipmentId: bigint, traceId = 'sync'): Promise<{ outcome: 'BOOKED' | 'SKIPPED' | 'DEFERRED' | 'FAILED' | 'ERROR'; awb?: string; reason?: string }> {
    const s = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: {
        order: { include: { seller: true, branch: { include: { address: true } } } },
        destAddress: true, service: true, trackingNumber: true,
        courier: { include: { endpoints: true, credentials: true } },
        pickupLocation: { include: { address: true } },
        externalRefs: { where: { isActive: true, type: 'AWB' } },
      },
    });
    if (!s || !s.courier || !s.trackingNumber) return { outcome: 'SKIPPED', reason: 'No shipment, courier or tracking number' };
    if (s.bookingState !== 'PENDING' || s.externalRefs.length > 0) return { outcome: 'SKIPPED', reason: `Already ${s.bookingState}` };
    if (s.courier.integrationType !== 'API') return { outcome: 'SKIPPED', reason: 'Manual carrier' };
    // Only a parcel still waiting for collection can be booked. One that is
    // already moving was handed to the carrier by hand; booking it again over
    // the API would open a second order at the carrier for the same parcel.
    if (!BOOKABLE_STATUSES.includes(s.status)) {
      return { outcome: 'SKIPPED', reason: `Parcel is ${s.status} — it is already with the carrier; record its waybill by hand` };
    }

    // A carrier whose API is not set up yet (no active create-shipment endpoint,
    // or no app key/secret) can never book over the wire. Route it to the manual
    // queue and stop retrying, rather than calling an endpoint that always fails
    // and trips the circuit breaker — which would then hide the carrier from
    // every quote. This is what keeps DEX (integration pending) quotable and
    // simply booked by hand.
    const env = s.courier.environment;
    const cred = s.courier.credentials.find((c) => c.environment === env);
    const canBookByApi = s.courier.endpoints.some((e) => e.operation === 'CREATE_SHIPMENT' && e.environment === env && e.isActive) && hasSecret(cred?.apiKeyEnc) && hasSecret(cred?.apiSecretEnc);
    if (!canBookByApi) {
      await this.prisma.$transaction([
        this.prisma.manualBookingTask.upsert({
          where: { shipmentId: s.id },
          update: { status: 'OPEN' },
          create: { companyId: 1, shipmentId: s.id, courierId: s.courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: `${s.courier.name} API is not configured yet — book this parcel on the carrier's portal and record the AWB.` },
        }),
        this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: MAX_BOOKING_ATTEMPTS, bookingError: 'Carrier API not configured — sent to the manual queue' } }),
      ]);
      return { outcome: 'SKIPPED', reason: 'API not configured — manual queue' };
    }

    // A test shop's parcel does not exist. Sent to a live carrier it becomes a
    // real consignment the carrier will try to collect (2026-11-21: parcel 260,
    // Avishka Store, booked with DEX and not cancellable over the API). Sandbox
    // stays open for testing the integration.
    const testBlock = liveTestShopBlocker({ isTest: s.order.seller.isTest, environment: env, courierName: s.courier.name });
    if (testBlock) {
      await this.prisma.$transaction([
        this.prisma.manualBookingTask.upsert({
          where: { shipmentId: s.id },
          update: { status: 'OPEN', notes: testBlock },
          create: { companyId: 1, shipmentId: s.id, courierId: s.courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: testBlock },
        }),
        this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: MAX_BOOKING_ATTEMPTS, bookingError: testBlock.slice(0, 500) } }),
      ]);
      return { outcome: 'SKIPPED', reason: testBlock };
    }

    // DEX takes a package from an unregistered branch and still returns a
    // tracking number — for a parcel it has nowhere to collect.
    if (NATIVE_DEX_SLUG === s.courier.slug) {
      const wh = s.order.branchId != null
        ? await this.prisma.carrierWarehouse.findUnique({ where: { courierId_branchId: { courierId: s.courier.id, branchId: s.order.branchId } }, select: { syncedAt: true } })
        : null;
      const blocker = dexBookingBlocker({ branchName: s.order.branch?.name ?? null, warehouseSynced: Boolean(wh?.syncedAt) });
      if (blocker) {
        await this.prisma.$transaction([
          this.prisma.manualBookingTask.upsert({
            where: { shipmentId: s.id },
            update: { status: 'OPEN', notes: blocker },
            create: { companyId: 1, shipmentId: s.id, courierId: s.courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: blocker },
          }),
          this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: MAX_BOOKING_ATTEMPTS, bookingError: blocker.slice(0, 500) } }),
        ]);
        return { outcome: 'SKIPPED', reason: blocker };
      }
    }

    const now = new Date();
    const breaker = breakerTick(this.breakerOf(s.courier), now);
    if (!canAttempt(breaker, now)) return { outcome: 'DEFERRED', reason: `Circuit breaker ${breaker.state}` };

    const origin = s.pickupLocation?.address ?? s.order.branch?.address ?? null;
    if (!origin) {
      await this.prisma.shipment.update({ where: { id: s.id }, data: { bookingError: 'No pickup address on the branch' } });
      return { outcome: 'FAILED', reason: 'No pickup address' };
    }
    const [countries, warehouse] = await Promise.all([
      this.prisma.country.findMany({ where: { id: { in: [origin.countryId, s.destAddress.countryId] } }, select: { id: true, iso2: true } }),
      s.order.branchId != null
        ? this.prisma.carrierWarehouse.findUnique({ where: { courierId_branchId: { courierId: s.courier.id, branchId: s.order.branchId } } })
        : Promise.resolve(null),
    ]);
    const iso = (id: number) => countries.find((c) => c.id === id)?.iso2 ?? 'LK';
    const partyOf = (a: typeof origin, name: string, phone: string, email: string | null): PartyDetails => ({
      name, phone, email,
      line1: a.line1, line2: a.line2, city: a.cityName, district: a.district, postalCode: a.postalCode,
      countryIso2: iso(a.countryId), latitude: a.latitude, longitude: a.longitude,
    });
    const req: CreateShipmentRequest = {
      trackingNumber: s.trackingNumber.number,
      serviceCode: s.service?.code ?? 'STD',
      weightGrams: s.weightGrams, lengthCm: s.lengthCm, widthCm: s.widthCm, heightCm: s.heightCm,
      pieces: s.pieces,
      codAmountMinor: s.codAmountMinor, declaredValueMinor: s.declaredValueMinor, currency: s.currency,
      sender: partyOf(origin, s.pickupLocation?.contactName ?? s.order.seller.businessName, s.pickupLocation?.contactPhone ?? s.order.branch?.phone ?? s.order.seller.phone, s.order.seller.email),
      recipient: partyOf(s.destAddress, s.destAddress.contactName ?? '', s.destAddress.contactPhone ?? '', null),
      description: s.parcelType, handlingNotes: s.handlingNotes ?? s.order.notes,
      // Only a warehouse the carrier has actually accepted is named. Sending a
      // code they do not hold is rejected outright, and sending none lets the
      // parcel go out against the shipper's default collection point — the
      // lesser of the two failures while a branch is still being registered.
      ...(warehouse?.syncedAt ? { warehouseCode: warehouse.externalCode, warehouseName: warehouse.name } : {}),
      branch: s.order.branch ? { code: warehouseCodeFor(s.order.branch.id), name: s.order.branch.name, phone: s.order.branch.phone } : null,
      merchant: { code: `LEOEX-S${s.order.seller.id}`, businessName: s.order.seller.businessName, contactName: s.order.seller.ownerName, phone: s.order.seller.phone, email: s.order.seller.email },
    };

    // Claim the parcel before calling the carrier. The booking right after
    // order create, the timer and the admin buttons can all reach the same
    // PENDING row at once, and the carrier does not de-duplicate for us: two
    // calls are two orders at the carrier. The lease lapses on its own if
    // this process dies mid-call.
    const claimed = await this.prisma.shipment.updateMany({
      where: {
        id: s.id, bookingState: 'PENDING', status: { in: [...BOOKABLE_STATUSES] },
        OR: [{ nextBookingAttemptAt: null }, { nextBookingAttemptAt: { lte: now } }],
      },
      data: { nextBookingAttemptAt: new Date(now.getTime() + BOOKING_LEASE_MS) },
    });
    if (claimed.count === 0) return { outcome: 'SKIPPED', reason: 'Another booking attempt for this parcel is already running' };

    const { adapter, ctx } = await this.adapterFor(s.courier, traceId);
    try {
      const result = await adapter.createShipment(req, `leoex-${s.trackingNumber.number}`, ctx);
      const awb = result.awb;
      if (!awb) {
        await this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: { increment: 1 }, bookingError: 'Carrier returned no AWB' } });
        return { outcome: 'FAILED', reason: 'No AWB' };
      }
      let labelFileId: bigint | null = null;
      if (result.labelBase64) {
        try {
          const buf = Buffer.from(result.labelBase64, 'base64');
          const stored = await persistUpload('labels', { buffer: buf, originalname: `${awb}.pdf`, mimetype: 'application/pdf', size: buf.length });
          const f = await this.prisma.fileObject.create({ data: { companyId: 1, bucket: 'labels', objectKey: stored.objectKey, filename: stored.filename, mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum, ownerType: 'Shipment', ownerId: s.id } });
          labelFileId = f.id;
        } catch (err) { this.logger.warn(`label store failed for ${awb}: ${(err as Error).message}`); }
      }
      const stillWanted = await this.prisma.$transaction(async (tx) => {
        // Conditional: if the parcel was cancelled while the carrier call was
        // in flight, it must not come back as BOOKED.
        const marked = await tx.shipment.updateMany({
          where: { id: s.id, bookingState: 'PENDING', status: { not: 'CANCELLED' } },
          data: { bookingState: 'BOOKED', bookingError: null, bookingAttempts: { increment: 1 }, nextBookingAttemptAt: null },
        });
        if (marked.count === 0) return false;
        await tx.externalTrackingNumber.create({
          data: { shipmentId: s.id, courierId: s.courier!.id, awb, type: 'AWB', isActive: true, labelFileId, rawResponse: redactSecrets(result.raw) as never },
        });
        await tx.trackingEvent.create({
          data: {
            companyId: 1, shipmentId: s.id, internalStatus: s.status, rank: s.statusRank,
            description: `Booked with ${s.courier!.name}`, occurredAt: new Date(), source: 'SYSTEM', isCustomerVisible: false,
          },
        });
        await tx.manualBookingTask.updateMany({ where: { shipmentId: s.id, status: { in: ['OPEN', 'IN_PROGRESS'] } }, data: { status: 'DONE', completedAt: new Date() } });
        return true;
      });
      await this.saveBreaker(s.courier.id, recordSuccess(breaker));
      if (!stillWanted) {
        // Cancelled mid-call: the carrier now holds an order nobody wants.
        await this.cancelOrphanBooking(s.id, s.courier, awb, ctx, adapter);
        return { outcome: 'SKIPPED', reason: 'Parcel was cancelled while the booking was in flight — the carrier order was cancelled' };
      }
      return { outcome: 'BOOKED', awb };
    } catch (err) {
      const code = err instanceof CarrierError ? err.code : 'UPSTREAM_ERROR';
      const message = (err as Error)?.message ?? String(err);
      const attempts = s.bookingAttempts + 1;
      const retry = decideRetry(code, attempts, { maxAttempts: MAX_BOOKING_ATTEMPTS });
      // The jittered delay from decideRetry is honoured: a five-minute carrier
      // outage no longer burns every attempt on the first five ticks.
      // A failure that will not succeed on retry (bad data, bad credentials)
      // uses up the attempts, or the timer would send it again every minute —
      // five more refusals, five more breaker strikes, and the manual task
      // reset each time.
      await this.prisma.shipment.update({ where: { id: s.id }, data: { bookingAttempts: retry.retry ? attempts : Math.max(attempts, MAX_BOOKING_ATTEMPTS), bookingError: `${code}: ${message}`.slice(0, 500), nextBookingAttemptAt: retry.retry ? new Date(Date.now() + Math.max(60_000, retry.delayMs ?? 60_000)) : null } });
      if (code === 'AUTH_FAILED' || code === 'TIMEOUT' || code === 'UPSTREAM_ERROR' || code === 'RATE_LIMITED') {
        await this.saveBreaker(s.courier.id, recordFailure(breaker, new Date()));
      }
      if (!retry.retry) {
        // Hand it to a person rather than let it sit: the seller already has a
        // tracking number and a label, so a manual booking keeps the promise.
        // A task someone is already working on keeps its state and notes.
        const existing = await this.prisma.manualBookingTask.findUnique({ where: { shipmentId: s.id }, select: { status: true } });
        if (existing?.status !== 'IN_PROGRESS') await this.prisma.manualBookingTask.upsert({
          where: { shipmentId: s.id },
          update: { status: 'OPEN', notes: `API booking failed after ${attempts} attempt(s): ${message}`.slice(0, 1000) },
          create: { companyId: 1, shipmentId: s.id, courierId: s.courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: `API booking failed: ${message}`.slice(0, 1000) },
        });
      }
      this.logger.warn(`Booking ${s.trackingNumber.number} with ${s.courier.slug} failed (${code}, attempt ${attempts}): ${message}`);
      return { outcome: 'FAILED', reason: message };
    }
  }

  /** Cancels a carrier order that landed after our parcel was cancelled; a person gets it if the carrier refuses. */
  private async cancelOrphanBooking(
    shipmentId: bigint, courier: { id: number; name: string }, awb: string,
    ctx: Parameters<CarrierAdapter['cancelShipment']>[1], adapter: CarrierAdapter,
  ): Promise<void> {
    let ok = false;
    try { ok = (await adapter.cancelShipment(awb, ctx)).cancelled; } catch (err) { this.logger.warn(`orphan cancel ${awb}: ${(err as Error).message}`); }
    if (ok) return;
    await this.prisma.manualBookingTask.upsert({
      where: { shipmentId },
      update: { status: 'OPEN', notes: `Parcel was cancelled while ${courier.name} was booking it. Cancel waybill ${awb} on the carrier's portal.` },
      create: { companyId: 1, shipmentId, courierId: courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: `Parcel was cancelled while ${courier.name} was booking it. Cancel waybill ${awb} on the carrier's portal.` },
    });
  }

  /**
   * Cancels the order a parcel had with its previous carrier after it was
   * moved to another one. Best effort: if the old carrier cannot be reached,
   * the parcel's manual task says which waybill to cancel by hand.
   */
  async cancelPreviousBooking(shipmentId: bigint, courierId: number, awb: string): Promise<boolean> {
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    if (!courier || courier.integrationType !== 'API') return false;
    let ok = false;
    try {
      const { adapter, ctx } = await this.adapterFor(courier, `rebook-cancel-${shipmentId}`);
      ok = (await adapter.cancelShipment(awb, ctx)).cancelled;
    } catch (err) { this.logger.warn(`cancel previous booking ${awb}: ${(err as Error).message}`); }
    if (ok) return true;
    const note = `Parcel moved off ${courier.name} — cancel their waybill ${awb} on the carrier's portal.`;
    const task = await this.prisma.manualBookingTask.findUnique({ where: { shipmentId }, select: { notes: true } });
    await this.prisma.manualBookingTask.upsert({
      where: { shipmentId },
      update: { status: 'OPEN', notes: [task?.notes, note].filter(Boolean).join('\n').slice(0, 1000) },
      create: { companyId: 1, shipmentId, courierId, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), notes: note },
    });
    return false;
  }

  /**
   * Tells the carrier a booked parcel is cancelled and closes our booking.
   * Called after our own status is already CANCELLED, so a carrier that is
   * down cannot un-cancel the parcel: the failure becomes a manual task for
   * operations instead.
   */
  async cancelWithCarrier(shipmentId: bigint): Promise<'CANCELLED' | 'MANUAL' | 'NOT_BOOKED'> {
    const s = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: { courier: { include: { endpoints: true, credentials: true } }, externalRefs: { where: { isActive: true, type: 'AWB' }, take: 1 }, trackingNumber: { select: { number: true } } },
    });
    if (!s) return 'NOT_BOOKED';
    const awb = s.externalRefs[0]?.awb;
    if (s.bookingState !== 'BOOKED' || !s.courier || s.courier.integrationType !== 'API' || !awb) {
      await this.prisma.shipment.update({ where: { id: s.id }, data: { bookingState: 'CANCELLED' } });
      return 'NOT_BOOKED';
    }
    try {
      const { adapter, ctx } = await this.adapterFor(s.courier, `cancel-${s.id}`);
      const result = await adapter.cancelShipment(awb, ctx);
      if (!result.cancelled) throw new Error('Carrier did not confirm the cancellation');
      await this.prisma.$transaction([
        this.prisma.shipment.update({ where: { id: s.id }, data: { bookingState: 'CANCELLED' } }),
        this.prisma.externalTrackingNumber.updateMany({ where: { shipmentId: s.id, isActive: true }, data: { isActive: false } }),
      ]);
      return 'CANCELLED';
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      this.logger.warn(`Cancel ${s.trackingNumber?.number ?? s.id} with ${s.courier.slug} failed: ${message}`);
      await this.prisma.manualBookingTask.upsert({
        where: { shipmentId: s.id },
        update: { status: 'OPEN', notes: `Cancel with the carrier by hand (AWB ${awb}): ${message}`.slice(0, 1000) },
        create: { companyId: 1, shipmentId: s.id, courierId: s.courier.id, status: 'OPEN', slaDueAt: new Date(Date.now() + 2 * 3_600_000), notes: `Cancel with the carrier by hand (AWB ${awb}): ${message}`.slice(0, 1000) },
      });
      return 'MANUAL';
    }
  }

  // ═══ Raw events → shipment status ═══════════════════════════════════════

  async processRawEvents(limit: number): Promise<number> {
    const rows = await this.prisma.rawCarrierEvent.findMany({
      where: { mapResult: 'PENDING', processedAt: null, attempts: { lt: 5 } },
      orderBy: { receivedAt: 'asc' }, take: limit,
      include: { courier: { include: { endpoints: true, credentials: true } } },
    });
    if (rows.length === 0) return 0;
    const courierIds = [...new Set(rows.map((r) => r.courierId))];
    const mappings = await this.prisma.courierStatusMap.findMany({ where: { OR: [{ courierId: { in: courierIds } }, { courierId: null }] } });
    const adapters = new Map<number, CarrierAdapter>();
    let processed = 0;

    for (const row of rows) {
      // Claim before touching anything: the timer and a webhook's setImmediate
      // both call this, and applying one event twice can double a ledger effect.
      const claimed = await this.prisma.rawCarrierEvent.updateMany({
        where: { id: row.id, mapResult: 'PENDING', processedAt: null },
        data: { mapResult: 'PROCESSING' },
      });
      if (claimed.count === 0) continue;
      try {
        if (!adapters.has(row.courierId)) adapters.set(row.courierId, (await this.adapterFor(row.courier, 'events')).adapter);
        const adapter = adapters.get(row.courierId)!;
        const events: RawTrackingEvent[] = row.source === 'POLL'
          ? [normalisedFromPayload(row.payload)]
          : adapter.parseWebhook({}, row.payload);

        if (events.length === 0) {
          // A carrier's own connectivity probe is not a failure to parse. Left
          // as UNPARSEABLE it sits in the unmapped-event inbox forever, and an
          // inbox with a permanent false entry is one nobody reads.
          const probe = isCarrierTestMessage(row.payload);
          await this.prisma.rawCarrierEvent.update({
            where: { id: row.id },
            data: {
              mapResult: probe ? 'TEST_MESSAGE' : 'UNPARSEABLE',
              processedAt: new Date(), attempts: { increment: 1 },
              errorMessage: probe ? 'Carrier connectivity test — nothing to apply' : 'No tracking event found in payload',
            },
          });
          continue;
        }

        let last: { result: string; status: ShipmentStatus | null; shipmentId: bigint | null; error: string | null } = { result: 'NO_SHIPMENT', status: null, shipmentId: null, error: null };
        for (const ev of events) {
          const ref = row.shipmentId
            ? { shipmentId: row.shipmentId }
            : await this.prisma.externalTrackingNumber.findFirst({ where: { courierId: row.courierId, awb: ev.awb, isActive: true }, select: { shipmentId: true } });
          if (!ref) { last = { result: 'NO_SHIPMENT', status: null, shipmentId: null, error: `No shipment with AWB ${ev.awb}` }; continue; }

          const outcome = mapCarrierStatus({ courierId: row.courierId, rawCode: ev.rawCode, rawText: ev.rawText }, mappings);
          if (outcome.kind === 'UNMAPPED') { last = { result: 'UNMAPPED', status: null, shipmentId: ref.shipmentId, error: outcome.reason }; continue; }

          const decision = await this.prisma.$transaction(async (tx) => {
            // Row lock: two events for one shipment apply strictly one after the other.
            await tx.$executeRaw`SELECT id FROM shipments WHERE id = ${ref.shipmentId} FOR UPDATE`;
            const shipment = await tx.shipment.findUniqueOrThrow({ where: { id: ref.shipmentId } });
            return applyShipmentStatus(tx, this.ledger, {
              shipment, status: outcome.status, occurredAt: ev.occurredAt,
              description: ev.rawText ?? STATUS_META[outcome.status].label,
              locationText: ev.locationText ?? null,
              source: row.source === 'POLL' ? 'POLL' : 'WEBHOOK', rawEventId: row.id,
            });
          });
          if (decision.kind === 'APPLY') this.notifications.shipmentStatus(ref.shipmentId, outcome.status).catch((e) => this.logger.warn(`notify ${ref.shipmentId}: ${(e as Error).message}`));
          last = { result: decision.kind === 'APPLY' ? 'APPLIED' : decision.kind, status: outcome.status, shipmentId: ref.shipmentId, error: 'reason' in decision ? decision.reason : null };
        }
        await this.prisma.rawCarrierEvent.update({
          where: { id: row.id },
          data: { mapResult: last.result, mappedStatus: last.status, shipmentId: last.shipmentId, processedAt: new Date(), attempts: { increment: 1 }, errorMessage: last.error },
        });
        processed++;
      } catch (err) {
        // Back to PENDING so the next pass retries; once the cap is reached the
        // row is dead-lettered as FAILED so it shows in the events inbox instead
        // of sitting invisibly as PENDING forever.
        await this.prisma.rawCarrierEvent.update({ where: { id: row.id }, data: { mapResult: row.attempts + 1 >= 5 ? 'FAILED' : 'PENDING', attempts: { increment: 1 }, errorMessage: String((err as Error)?.message ?? err).slice(0, 500) } }).catch(() => undefined);
        this.logger.error(`raw event ${row.id}: ${(err as Error)?.message ?? err}`);
      }
    }
    return processed;
  }

  // ═══ Tracking poll ══════════════════════════════════════════════════════

  async pollTracking(limit: number): Promise<number> {
    const couriers = await this.prisma.courier.findMany({
      where: { integrationType: 'API', isActive: true, archivedAt: null },
      include: { endpoints: true, credentials: true },
    });
    let polled = 0;
    for (const courier of couriers) {
      if (!courier.endpoints.some((e) => e.operation === 'TRACK' && e.environment === courier.environment && e.isActive)) continue;
      const stale = new Date(Date.now() - POLL_STALE_MS);
      const shipments = await this.prisma.shipment.findMany({
        where: {
          courierId: courier.id, bookingState: 'BOOKED', status: { notIn: TERMINAL },
          AND: [
            { OR: [{ lastEventAt: null }, { lastEventAt: { lt: stale } }] },
            { OR: [{ lastPolledAt: null }, { lastPolledAt: { lt: stale } }] },
            // A parcel with no movement for 30 days is not going to move because we keep asking.
            { OR: [{ lastEventAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }, { AND: [{ lastEventAt: null }, { createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }] }] },
          ],
        },
        orderBy: { lastPolledAt: { sort: 'asc', nulls: 'first' } }, take: limit,
        include: { externalRefs: { where: { isActive: true, type: 'AWB' }, take: 1 }, trackingNumber: { select: { number: true } } },
      });
      if (shipments.length === 0) continue;
      const { adapter, ctx } = await this.adapterFor(courier, 'poll');
      for (const s of shipments) {
        const awb = s.externalRefs[0]?.awb;
        if (!awb) continue;
        // Marked before the call so a carrier that errors does not keep the
        // same shipment at the front of the queue.
        await this.prisma.shipment.update({ where: { id: s.id }, data: { lastPolledAt: new Date() } }).catch(() => undefined);
        try {
          const events = await adapter.fetchTracking(awb, ctx, s.trackingNumber?.number ?? null);
          for (const ev of events) {
            const payload = { awb: ev.awb, code: ev.rawCode, text: ev.rawText, time: ev.occurredAt.toISOString(), location: ev.locationText, raw: ev.payload };
            await this.prisma.rawCarrierEvent.upsert({
              where: { courierId_contentHash: { courierId: courier.id, contentHash: contentHash(courier.id, { awb: ev.awb, code: ev.rawCode, text: ev.rawText, time: ev.occurredAt.toISOString() }) } },
              update: {},
              create: { courierId: courier.id, shipmentId: s.id, awb: ev.awb, payload: payload as never, contentHash: contentHash(courier.id, { awb: ev.awb, code: ev.rawCode, text: ev.rawText, time: ev.occurredAt.toISOString() }), signatureOk: true, source: 'POLL', mapResult: 'PENDING' },
            });
          }
          polled++;
        } catch (err) {
          this.logger.warn(`poll ${awb} (${courier.slug}): ${(err as Error)?.message ?? err}`);
          if (err instanceof CarrierError && (err.code === 'AUTH_FAILED' || err.code === 'RATE_LIMITED')) break;
        }
      }
    }
    return polled;
  }

  // ═══ Carrier price import ═══════════════════════════════════════════════

  /** Where the last (or running) price import for a carrier stands. */
  async priceImportState(courierId: number): Promise<PriceImportState | null> {
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, select: { slug: true } });
    if (!courier) return null;
    const row = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: priceImportKey(courier.slug) } }, select: { value: true } });
    const v = row?.value;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as PriceImportState) : null;
  }

  /**
   * Reads the carrier's own price for every destination × weight slab into a
   * DRAFT rate card, as cost. Nothing a customer pays changes until someone
   * reviews that card on the international rates page and publishes it.
   *
   * Paced under the carrier's rate limit, so a full run takes minutes; it runs
   * in the background and writes its progress to a system setting, which every
   * API worker can read — an in-memory flag would be invisible to the other
   * five.
   */
  async startPriceImport(courierId: number, userId: bigint): Promise<PriceImportState> {
    const courier = await this.prisma.courier.findUniqueOrThrow({ where: { id: courierId }, include: { endpoints: true, credentials: true } });
    if (!adapterFeatures(courier.slug).priceImport) {
      throw new CarrierError(`${courier.name} does not publish prices over its API`, 'NOT_SUPPORTED', false);
    }
    const current = await this.priceImportState(courierId);
    // A run that has not written progress for ten minutes died with its worker.
    if (current?.state === 'RUNNING' && Date.now() - new Date(current.updatedAt).getTime() < 10 * 60_000) {
      throw new CarrierError('A price import for this carrier is already running', 'VALIDATION', false);
    }
    const { adapter, ctx } = await this.adapterFor(courier, `price-import-${userId}`);
    if (!(adapter instanceof MagnumXpressAdapter)) {
      throw new CarrierError(`${courier.name} does not publish prices over its API`, 'NOT_SUPPORTED', false);
    }
    const state: PriceImportState = {
      state: 'RUNNING', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null,
      rateCardId: null, done: 0, total: 0, written: 0, failed: 0, unknownCountries: [], errors: [], message: 'Reading their destination list…',
    };
    await this.savePriceImport(courier.slug, state);
    void this.runPriceImport(courier, adapter, ctx, state, userId).catch(async (err) => {
      this.logger.error(`price import ${courier.slug}: ${(err as Error)?.message ?? err}`);
      await this.savePriceImport(courier.slug, { ...state, state: 'FAILED', finishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), message: String((err as Error)?.message ?? err).slice(0, 500) });
    });
    return state;
  }

  private async runPriceImport(
    courier: CourierWithConfig, adapter: MagnumXpressAdapter,
    ctx: { courierId: number; environment: 'SANDBOX' | 'PRODUCTION'; traceId: string },
    state: PriceImportState, userId: bigint,
  ): Promise<void> {
    const PACE_MS = 600; // 100 a minute against their 120
    const pause = () => new Promise((r) => setTimeout(r, PACE_MS));
    const destinations = await adapter.countries(ctx);
    const [ours, slabs, home] = await Promise.all([
      this.prisma.country.findMany({ select: { id: true, iso2: true } }),
      this.prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: [{ sort: 'asc' }, { fromGrams: 'asc' }] }),
      this.prisma.country.findFirst({ where: { iso2: 'LK' }, select: { id: true } }),
    ]);
    const byIso = new Map(ours.map((c) => [c.iso2.toUpperCase(), c.id]));
    state.unknownCountries = destinations.filter((d) => !byIso.has(d.iso2)).map((d) => `${d.iso2} ${d.name}`);
    const topSlab = slabs[slabs.length - 1];

    // One cell per (country, slab) the carrier covers. The cost of a slab is
    // their price at its heaviest weight — what a parcel at the top of the slab
    // will cost us — and the top slab also carries a per-kilo rate above its floor.
    const jobs: { countryId: number; iso2: string; slab: (typeof slabs)[number]; top: boolean }[] = [];
    for (const d of destinations) {
      const countryId = byIso.get(d.iso2);
      if (countryId == null || countryId === home?.id) continue;
      for (const slab of slabs) {
        const top = slab.id === topSlab?.id && slabs.length > 1;
        const priceAt = top ? slab.fromGrams - 1 : slab.toGrams;
        if (d.maxWeightKg > 0 && priceAt / 1000 > d.maxWeightKg) continue;
        if (!top && d.minWeightKg > 0 && slab.toGrams / 1000 < d.minWeightKg) continue;
        jobs.push({ countryId, iso2: d.iso2, slab, top });
      }
    }
    state.total = jobs.length;
    if (jobs.length === 0) {
      await this.savePriceImport(courier.slug, { ...state, state: 'DONE', finishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), message: 'They listed no destination we know — nothing to import.' });
      return;
    }

    // Always into a draft: an existing one is refreshed, otherwise a new version is made.
    const draft = await this.prisma.rateCard.findFirst({ where: { courierId: courier.id, status: 'DRAFT', planId: null }, orderBy: { id: 'desc' } });
    const card = draft ?? await this.prisma.rateCard.create({
      data: {
        companyId: 1, courierId: courier.id, planId: null, currency: 'LKR', status: 'DRAFT', effectiveFrom: new Date(),
        version: ((await this.prisma.rateCard.aggregate({ where: { courierId: courier.id, planId: null }, _max: { version: true } }))._max.version ?? 0) + 1,
        name: `${courier.name} — imported ${new Date().toISOString().slice(0, 10)}`,
      },
    });
    state.rateCardId = card.id.toString();
    state.message = `Reading ${jobs.length} prices into "${card.name}"…`;
    await this.savePriceImport(courier.slug, { ...state, updatedAt: new Date().toISOString() });

    for (const job of jobs) {
      try {
        let baseMinor: bigint;
        let perUnitMinor = 0n;
        let includedGrams: number | null = null;
        if (job.top) {
          // Floor of the top slab, and one more kilo to learn the per-kilo rate.
          const floorGrams = job.slab.fromGrams - 1;
          const floor = await adapter.quote(job.iso2, floorGrams, 'Cargo', ctx);
          await pause();
          const next = await adapter.quote(job.iso2, floorGrams + 1000, 'Cargo', ctx);
          baseMinor = floor.costMinor;
          perUnitMinor = next.costMinor > floor.costMinor ? next.costMinor - floor.costMinor : 0n;
          includedGrams = floorGrams;
        } else {
          baseMinor = (await adapter.quote(job.iso2, job.slab.toGrams, 'Cargo', ctx)).costMinor;
        }
        const dims = { sellerId: null, branchId: null, courierServiceId: null, zoneId: null, countryId: job.countryId, weightSlabId: job.slab.id, planId: null };
        const existing = await this.prisma.pricingRule.findFirst({ where: { rateCardId: card.id, isActive: true, ...dims } });
        const data = { baseMinor, perUnitMinor, unitGrams: 1000, includedGrams, fuelSurchargeBp: 0 };
        if (existing) await this.prisma.pricingRule.update({ where: { id: existing.id }, data });
        else await this.prisma.pricingRule.create({ data: { companyId: 1, rateCardId: card.id, ...dims, ...data, remoteAreaMinor: 0n, currency: card.currency, specificity: computeSpecificity(dims), isActive: true, createdBy: userId } });
        state.written++;
      } catch (err) {
        state.failed++;
        if (state.errors.length < 20) state.errors.push(`${job.iso2} ${job.slab.label}: ${(err as Error)?.message ?? err}`.slice(0, 300));
        // A dead key or a hard rate limit fails every remaining call the same way.
        if (err instanceof CarrierError && err.code === 'AUTH_FAILED') throw err;
        if (err instanceof CarrierError && err.code === 'RATE_LIMITED') await new Promise((r) => setTimeout(r, 30_000));
      }
      state.done++;
      if (state.done % 10 === 0) await this.savePriceImport(courier.slug, { ...state, updatedAt: new Date().toISOString() });
      await pause();
    }
    await this.savePriceImport(courier.slug, {
      ...state, state: 'DONE', finishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      message: `${state.written} price(s) written to the draft card "${card.name}"${state.failed ? `, ${state.failed} failed` : ''}. Review it under Pricing → International rates, then publish it from Rate cards.`,
    });
  }

  private async savePriceImport(slug: string, state: PriceImportState): Promise<void> {
    await this.prisma.systemSetting.upsert({
      where: { companyId_key: { companyId: 1, key: priceImportKey(slug) } },
      update: { value: state as never },
      create: { companyId: 1, key: priceImportKey(slug), value: state as never, valueType: 'json', description: 'Progress of the last carrier price import. Written by the carrier API tab — not edited by hand.' },
    });
  }

  // ═══ Connection test ════════════════════════════════════════════════════

  async testConnection(courierId: number): Promise<{ result: string; environment: string; message: string; checks: { name: string; ok: boolean; detail: string }[] }> {
    const courier = await this.prisma.courier.findUnique({ where: { id: courierId }, include: { credentials: true, endpoints: true } });
    if (!courier) throw new Error('Carrier not found');
    if (courier.integrationType === 'MANUAL') {
      return { result: 'NOT_APPLICABLE', environment: courier.environment, message: 'This carrier is booked by hand. There is no API to test.', checks: [] };
    }
    const env = courier.environment;
    const cred = courier.credentials.find((c) => c.environment === env);
    const endpoints = courier.endpoints.filter((e) => e.environment === env && e.isActive);
    // A Lazada-protocol carrier also needs the merchant's integration code; a
    // bearer-key carrier needs only the key (and the secret its webhooks are
    // signed with).
    const lazop = adapterFeatures(courier.slug).sellerAuthorisation;
    // Decrypted, not just "column set": an encrypted empty string passed the
    // old check and the live call then failed with "not configured".
    const hasKey = hasSecret(cred?.apiKeyEnc); const hasSec = hasSecret(cred?.apiSecretEnc); const hasCode = hasSecret(cred?.accountIdEnc);
    const prerequisites = [
      lazop
        ? { name: 'App key and secret', ok: hasKey && hasSec, detail: hasKey && hasSec ? `key ${cred?.maskedHint ?? 'set'}` : !hasKey ? 'App key missing — paste it from the Daraz app console' : 'App secret missing — paste it from the Daraz app console' }
        : { name: 'API key and webhook secret', ok: hasKey && hasSec, detail: hasKey && hasSec ? `key ${cred?.maskedHint ?? 'set'}` : !hasKey ? 'API key missing — request it from the carrier' : 'Webhook secret missing — store it as the API secret' },
      ...(lazop ? [{ name: 'Integration code', ok: hasCode, detail: hasCode ? (maskSecret(cred?.accountIdEnc) ?? 'set') : 'Not set — paste the code from the DEX merchant portal' }] : []),
      ...['CREATE_SHIPMENT', 'TRACK'].map((op) => {
        const e = endpoints.find((x) => x.operation === op);
        return { name: `${op.replace(/_/g, ' ').toLowerCase()} endpoint`, ok: Boolean(e), detail: e ? `${e.method} ${e.baseUrl}${e.path}` : 'Not configured' };
      }),
    ];
    const checks = [
      ...prerequisites,
      { name: 'Circuit breaker', ok: courier.breakerState === 'CLOSED', detail: courier.breakerState === 'CLOSED' ? 'Closed — carrier is being used' : `${courier.breakerState} — bookings are routing elsewhere` },
    ];
    if (prerequisites.every((c) => c.ok)) {
      const { adapter, ctx } = await this.adapterFor(courier, 'test');
      const probe = adapter.probe ? await adapter.probe(ctx) : { ok: false, detail: 'Adapter has no probe' };
      checks.push({ name: 'Live signed request', ok: probe.ok, detail: probe.detail });
    }
    const failed = checks.filter((c) => !c.ok);
    return {
      result: failed.length === 0 ? 'READY' : 'INCOMPLETE', environment: env,
      message: failed.length === 0 ? 'Connected. Bookings on this carrier go out over the API.' : `${failed.length} item(s) still need attention before this carrier can book over the API.`,
      checks,
    };
  }
}

/** Poll rows are stored in a normalised shape; read it back without a parser. */
function normalisedFromPayload(payload: unknown): RawTrackingEvent {
  const p = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
  const at = p.time ? new Date(String(p.time)) : new Date();
  return {
    awb: String(p.awb ?? ''), rawCode: p.code == null ? null : String(p.code), rawText: p.text == null ? null : String(p.text),
    occurredAt: Number.isNaN(at.getTime()) ? new Date() : at, locationText: p.location == null ? null : String(p.location), payload: p.raw ?? p,
  };
}

/**
 * The non-access half of a seller authorisation, as stored in `extraEnc`.
 * Unreadable or absent is not an error: it means this carrier was never
 * authorised, which is the normal state for a manual carrier.
 */
export function readTokenExtra(extraEnc: string | null): {
  refreshToken: string | null; refreshExpiresAt: Date | null;
  account: string | null; sellerId: string | null; shortCode: string | null; country: string | null;
} {
  const empty = { refreshToken: null, refreshExpiresAt: null, account: null, sellerId: null, shortCode: null, country: null };
  if (!extraEnc) return empty;
  try {
    const parsed = JSON.parse(decryptSecret(extraEnc)) as Record<string, unknown>;
    const text = (v: unknown) => (v == null || v === '' ? null : String(v));
    const at = text(parsed.refresh_expires_at);
    return {
      refreshToken: text(parsed.refresh_token),
      refreshExpiresAt: at ? new Date(at) : null,
      account: text(parsed.account), sellerId: text(parsed.seller_id),
      shortCode: text(parsed.short_code), country: text(parsed.country),
    };
  } catch { return empty; }
}

/**
 * A carrier's "is this endpoint alive" push.
 *
 * Daraz's console Verify button sends one before it will let you subscribe:
 * a real envelope, correctly signed, carrying `"This is a test message"` and
 * an order id that belongs to nobody. It has to be told apart from a genuine
 * event we failed to read, because the two want opposite responses — one is
 * noise to file away, the other is a parser to fix.
 *
 * Matched on the carrier's own literal wording rather than on the placeholder
 * ids: a status field that says "test message" is never a real status, while
 * a seller id of 9999 conceivably is somebody's.
 */
export function isCarrierTestMessage(payload: unknown): boolean {
  if (payload == null || typeof payload !== 'object') return false;
  const data = (payload as Record<string, unknown>).data;
  const candidates = [
    (payload as Record<string, unknown>).status,
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>).status : null,
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>).order_status : null,
  ];
  return candidates.some((v) => typeof v === 'string' && /this is a test message/i.test(v));
}

/**
 * Why a parcel must not go to a carrier's live API, or null when it may: a
 * test shop's parcel is never real, so a production booking would send the
 * carrier to collect nothing. The sandbox is where integration tests belong.
 */
export function liveTestShopBlocker(p: { isTest: boolean; environment: string; courierName: string }): string | null {
  if (!p.isTest || p.environment !== 'PRODUCTION') return null;
  return `Test shop — not sent to ${p.courierName}'s live API, so the carrier is never asked to collect a parcel that does not exist. Cancel it, or book it by hand only if it is real.`;
}
