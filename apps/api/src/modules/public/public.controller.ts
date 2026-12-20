import { Query, BadRequestException, Body, Controller, Get, Header, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  IsEmail, IsInt, IsNotEmpty, IsOptional, IsPositive, IsString, MaxLength, MinLength,
} from 'class-validator';
import { Public } from '../../common/decorators.js';
import { publicBanner, readBanner } from '../admin/app-banner.js';
import { canonicalPhone, phoneVariants } from '../../common/phone.js';
import { PrismaService } from '../../common/prisma.service.js';
import { readMaintenance } from '../../common/maintenance.js';
import { encryptSecret } from '../../common/vault.js';
import { checkPolicy, hashPassword } from '../identity/password.js';
import { SYSTEM_ROLES } from '@avc/shared-types';

class RegisterSellerDto {
  @IsString() @IsNotEmpty() @MaxLength(160) businessName!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) ownerName!: string;
  @IsEmail() @MaxLength(160) email!: string;
  @IsString() @MinLength(9) @MaxLength(20) phone!: string;
  // Deliberately only length-bounded here. The real rules live in
  // checkPolicy(), which explains *why* a password was refused — a DTO
  // constraint would reject it first with a generic message.
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) addressLine1!: string;
  @IsInt() @IsPositive() cityId!: number;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @IsOptional() @IsString() @MaxLength(60) registrationNo?: string;
  @IsOptional() @IsString() @MaxLength(30) nic?: string;
  @IsOptional() @IsString() @MaxLength(160) bankName?: string;
  @IsOptional() @IsString() @MaxLength(40) accountNumber?: string;
  @IsOptional() @IsString() @MaxLength(120) accountHolder?: string;
}

/**
 * An App Store link, or nothing. The same reasoning as the APK link below:
 * every install follows it, so it is an allowlist and not a free-text field.
 */
export function appStoreUrl(custom: string): string {
  let parsed: URL;
  try { parsed = new URL(custom); } catch { return ''; }
  if (parsed.protocol !== 'https:') return '';
  if (parsed.hostname !== 'apps.apple.com' && parsed.hostname !== 'testflight.apple.com') return '';
  return parsed.toString();
}

/**
 * The same answer for an iPhone, from its own settings.
 *
 * An iPhone build reaches people through App Review, days after the Android
 * one is on Play, so it has its own version line: `ios_latest_version`,
 * `ios_update_required`, `ios_update_url`. An APK in the downloads folder
 * says nothing about what the App Store is offering, so nothing here is read
 * from it — and until somebody has set the iOS version and a link to the App
 * Store, an iPhone is never told to update to something it cannot get.
 */
export function iosConfig(input: { app: string; installed?: string; maintenance: unknown; get: (k: string) => string }) {
  const { app, installed, maintenance, get } = input;
  const latest = get('ios_latest_version') || null;
  const url = appStoreUrl(get('ios_update_url'));
  const behind = latest != null && installed ? compareVersions(installed, latest) < 0 : false;
  const required = get('ios_update_required') === 'true';
  return {
    app,
    platform: 'ios',
    maintenance,
    installed: installed ?? null,
    latest_version: latest,
    update_available: behind && url !== '',
    update_required: required,
    must_update: required && behind && url !== '',
    update_url: url,
    ios_update_url: url,
    update_message: get('ios_update_message') || get('update_message') || 'A new version of the app is ready. Please update to keep using it.',
  };
}

/** Where the LeoEx app is updated from. The link the owner shares; the listing id is what matters. */
export const PLAY_LISTING = 'https://play.google.com/store/apps/details?id=lk.leoex&pcampaignid=web_share';

@Controller('v1/public')
export class PublicSiteController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Content the marketing site renders.
   *
   * Statistics are read from the database rather than written into the page, so
   * the homepage cannot drift into claiming numbers that were true once. Where a
   * real count exists it is used; where an operator has set an override (for
   * launch, when real counts are honestly small) that wins, and the override is
   * an explicit editorial decision recorded in settings rather than a hardcoded
   * lie in the markup.
   */
  /**
   * What the mobile shells poll to decide whether to block themselves.
   *
   * The newest version is read from the APKs actually published in
   * public/downloads (or an admin override), so publishing a build is all it
   * takes; the app sends its own version and the server answers whether that
   * one is behind. The admin switch `update_required` turns the block on; an
   * app that is already on the newest version is never blocked, which is what
   * makes an "I have updated" button unnecessary.
   */
  /**
   * The home-screen banner a Super Admin set, for the app asking. `banner` is
   * null when there is none — the apps then show their home as it always was.
   */
  @Public()
  @Header('Cache-Control', 'public, max-age=120')
  @Get('app-banner')
  async appBanner(@Query('app') app?: string) {
    return { banner: publicBanner(await readBanner(this.prisma), app === 'customer' ? 'customer' : 'seller') };
  }

  @Public()
  @Header('Cache-Control', 'no-store')
  @Get('app-config')
  async appConfig(@Query('app') appRaw?: string, @Query('version') installed?: string, @Query('platform') platform?: string) {
    const app: 'seller' | 'customer' | 'staff' = appRaw === 'seller' ? 'seller' : appRaw === 'staff' ? 'staff' : 'customer';
    const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { startsWith: `apps.${app}.` }, isSecret: false } });
    const get = (k: string) => { const r = rows.find((x) => x.key === `apps.${app}.${k}`); return r?.value == null ? '' : String(r.value).trim(); };
    if (platform === 'ios') {
      return iosConfig({ app, installed, maintenance: await readMaintenance(this.prisma), get });
    }
    const latest = get('latest_version') || newestPublished(app);
    const behind = latest != null && installed ? compareVersions(installed, latest) < 0 : false;
    const maintenance = await readMaintenance(this.prisma);
    return {
      app,
      // Full-screen "we'll be back soon" wall in the app while on; checked with
      // the same poll as the update wall so it appears and clears within minutes.
      maintenance,
      installed: installed ?? null,
      latest_version: latest,
      update_available: behind,
      // Hard block only while the switch is on AND this install is behind.
      update_required: get('update_required') === 'true',
      must_update: get('update_required') === 'true' && behind,
      // Every app install follows this URL to fetch an APK, so it is an
      // allowlist, not a free-text field: only our own host is accepted. A
      // configured link on our downloads folder is regenerated to the newest
      // build (so a version typed in once never goes stale), any other
      // leoex.lk link is honoured as typed, and anything off-host is ignored
      // in favour of the generated link rather than shipped to every device.
      update_url: (() => {
        // The LeoEx app (customers and sellers) lives on Google Play, and a
        // phone that got it there can only update it there — so its update
        // link is the Play listing, whatever was typed into the setting. The
        // side-loaded seller and staff apps still fetch an APK from us.
        if (app === 'customer') return PLAY_LISTING;
        const fallback = latest ? `https://leoex.lk/downloads/leoex-${app}-${latest}.apk` : `https://leoex.lk/downloads/leoex-${app}.apk`;
        const custom = get('update_url');
        if (!custom) return fallback;
        let parsed: URL;
        try { parsed = new URL(custom); } catch { return fallback; }
        if (parsed.protocol !== 'https:') return fallback;
        if (parsed.hostname !== 'leoex.lk' && parsed.hostname !== 'www.leoex.lk') return fallback;
        const versioned = new RegExp(`^/downloads/leoex-${app}(-[\\d.]+)?\\.apk$`);
        return versioned.test(parsed.pathname) ? fallback : parsed.toString();
      })(),
      update_message: get('update_message') || 'A new version of the app is ready. Please update to keep using it.',
    };
  }

  /** What the website polls to show or clear its maintenance page. */
  @Public()
  @Header('Cache-Control', 'no-store')
  @Get('maintenance')
  maintenance() {
    return readMaintenance(this.prisma);
  }

  @Public()
  @Header('Cache-Control', 'public, max-age=300')
  @Get('site')
  async site() {
    // Counted once a minute, not per visitor: shipment.count() is a full scan
    // and this is the most-hit unauthenticated endpoint.
    const hit = PublicSiteController.siteCache;
    if (hit && Date.now() - hit.at < 60_000) return hit.body;
    const body = await this.buildSite();
    PublicSiteController.siteCache = { at: Date.now(), body };
    return body;
  }
  private static siteCache: { at: number; body: unknown } | null = null;

  private async buildSite() {
    const [settings, sellers, shipments, couriers, countries] = await Promise.all([
      this.prisma.systemSetting.findMany({
        where: { companyId: 1, key: { startsWith: 'site.' }, isSecret: false },
      }),
      this.prisma.seller.count({ where: { status: 'APPROVED' } }),
      this.prisma.shipment.count(),
      this.prisma.courier.count({ where: { isActive: true, archivedAt: null } }),
      this.prisma.country.count({ where: { isActive: true } }),
    ]);

    const setting = (key: string): string | null => {
      const row = settings.find((s) => s.key === `site.${key}`);
      return row?.value == null ? null : String(row.value);
    };

    return {
      company: {
        name: setting('company_name') ?? 'LEOEX',
        tagline: setting('tagline') ?? 'One platform. Every courier. Local and worldwide.',
        email: setting('email') ?? 'hello@leoex.lk',
        phone: setting('phone') ?? '',
        address: setting('address') ?? '',
        whatsapp: setting('whatsapp') ?? '',
        facebook: setting('facebook') ?? '',
        instagram: setting('instagram') ?? '',
        linkedin: setting('linkedin') ?? '',
      },
      stats: {
        couriers: Number(setting('stat_couriers') ?? couriers),
        shipments: Number(setting('stat_shipments') ?? shipments),
        sellers: Number(setting('stat_sellers') ?? sellers),
        countries: Number(setting('stat_countries') ?? countries),
      },
    };
  }

  /**
   * Seller self-registration.
   *
   * Creates the seller, its first branch, a pickup location and the owner login
   * in one transaction, in PENDING status. Nothing here approves anything —
   * a human reviews it in the admin queue, and until then the account can sign
   * in but cannot create a shipment.
   */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Post('seller-applications')
  async register(@Body() dto: RegisterSellerDto) {
    const policy = checkPolicy(dto.password);
    if (!policy.ok) {
      throw new BadRequestException({
        code: 'WEAK_PASSWORD',
        message: policy.problems[0] ?? 'Choose a stronger password',
        details: policy.problems,
      });
    }

    const email = dto.email.trim().toLowerCase();
    // Stored in one canonical form so the same handset cannot end up as two
    // logins ("+94771234567" and "0771234567") that phone sign-in then
    // resolves arbitrarily.
    const phone = canonicalPhone(dto.phone);
    if (!phone) throw new BadRequestException({ code: 'INVALID_PHONE', message: 'Enter a valid mobile number' });

    const [existingUser, existingSeller, city] = await Promise.all([
      this.prisma.user.findFirst({ where: { companyId: 1, OR: [{ email }, { phone: { in: phoneVariants(phone) } }] } }),
      this.prisma.seller.findFirst({ where: { companyId: 1, OR: [{ email }, { phone: { in: phoneVariants(phone) } }] } }),
      this.prisma.city.findUnique({ where: { id: dto.cityId } }),
    ]);

    // A duplicate is reported plainly. Obscuring it here would only produce a
    // registration that silently fails, and the address is already known to
    // whoever is typing it.
    if (existingUser || existingSeller) {
      throw new BadRequestException({
        code: 'ALREADY_REGISTERED',
        message: 'An account already exists with this email or phone number. Sign in instead.',
      });
    }
    if (!city) {
      throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'Select a valid city' });
    }

    const passwordHash = await hashPassword(dto.password);

    const result = await this.prisma.$transaction(async (tx) => {
      const seller = await tx.seller.create({
        data: {
          companyId: 1,
          businessName: dto.businessName.trim(),
          ownerName: dto.ownerName.trim(),
          phone, email,
          registrationNo: dto.registrationNo?.trim() || null,
          nic: dto.nic?.trim() || null,
          status: 'PENDING',
          codMode: 'COD_INCLUSIVE',
          settlementCycle: 'WEEKLY',
          currency: 'LKR',
        },
      });

      const address = await tx.address.create({
        data: {
          companyId: 1,
          line1: dto.addressLine1.trim(),
          cityId: city.id, cityName: city.name, district: city.district,
          postalCode: dto.postalCode?.trim() || null,
          countryId: city.countryId,
          contactName: dto.ownerName.trim(), contactPhone: phone,
        },
      });

      const branch = await tx.branch.create({
        data: {
          companyId: 1, sellerId: seller.id,
          name: `${city.name} Branch`, code: 'MAIN',
          phone, email, addressId: address.id, isActive: true,
        },
      });

      await tx.pickupLocation.create({
        data: {
          branchId: branch.id, label: 'Main pickup', addressId: address.id,
          contactName: dto.ownerName.trim(), contactPhone: phone, isActive: true,
        },
      });

      if (dto.accountNumber && dto.bankName) {
        const digits = dto.accountNumber.replace(/\D/g, '');
        await tx.sellerBankAccount.create({
          data: {
            sellerId: seller.id,
            bankName: dto.bankName.trim(),
            // Encrypted at rest; the last four are stored separately so
            // support can confirm an account without ever reading the whole
            // number.
            accountNoEnc: encryptSecret(digits),
            accountNoLast4: digits.slice(-4),
            holderName: dto.accountHolder?.trim() || dto.ownerName.trim(),
            isPrimary: true,
          },
        });
      }

      const user = await tx.user.create({
        data: {
          companyId: 1, type: 'SELLER_USER', status: 'ACTIVE',
          name: dto.ownerName.trim(), email, phone, passwordHash,
        },
      });

      const role = await tx.role.findUniqueOrThrow({
        where: { companyId_slug: { companyId: 1, slug: SYSTEM_ROLES.SELLER_OWNER } },
      });
      await tx.userRole.create({
        data: { userId: user.id, roleId: role.id, scopeType: 'SELLER', scopeId: BigInt(seller.id) },
      });
      await tx.branchStaff.create({
        data: { branchId: branch.id, userId: user.id, roleId: role.id, isActive: true },
      });

      await tx.auditLog.create({
        data: {
          companyId: 1, actorType: 'PUBLIC',
          entityType: 'Seller', entityId: String(seller.id),
          action: 'seller.self_registered',
          newValue: { businessName: seller.businessName, email, phone },
        },
      });

      return { seller, user };
    });

    return {
      seller_id: result.seller.id,
      status: 'PENDING',
      message:
        'Application received. You can sign in now, but you will not be able to book ' +
        'deliveries until we have reviewed your account — usually within one business day.',
    };
  }
}

/** "1.4.0" vs "1.10.0" — numeric per segment; missing segments count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0); const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d !== 0) return d < 0 ? -1 : 1; }
  return 0;
}

/** Highest `leoex-<app>-<version>.apk` in the site's public/downloads, or null when none is published. */
export function newestPublished(app: 'seller' | 'customer' | 'staff', dir = resolve(process.cwd(), '../../public/downloads')): string | null {
  let files: string[] = [];
  try { files = readdirSync(dir); } catch { return null; }
  const re = new RegExp(`^leoex-${app}-(\\d+(?:\\.\\d+)*)\\.apk$`);
  const versions = files.map((f) => re.exec(f)?.[1]).filter((v): v is string => Boolean(v));
  return versions.sort(compareVersions).at(-1) ?? null;
}
