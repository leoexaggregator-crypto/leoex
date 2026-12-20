import type { PrismaService } from '../../common/prisma.service.js';
import type { ImageSize } from '../../common/image-size.js';

/**
 * The hero banner on the app's home screen.
 *
 * One picture, put there by a Super Admin, shown at the top of home in the
 * phone app and the web app. Every client lays it out in the same box, so the
 * shape is fixed here and an upload of the wrong shape is refused with the
 * size it should have been — a banner that crops the offer text off the side
 * is worse than no banner.
 */
export const BANNER_SPEC = {
  /** The size to design at. */
  width: 1200,
  height: 500,
  /** Shown as "12 : 5". */
  ratio: '12 : 5',
  minWidth: 900,
  maxBytes: 1_500_000,
  formats: ['JPG', 'PNG', 'WEBP'],
  /** Keep words and logos inside this much of the middle; the corners are rounded on phones. */
  safeMarginPx: 60,
} as const;

/** How far the picture's shape may be from 12:5 before it is refused. */
const RATIO_TOLERANCE = 0.06;

export const BANNER_AUDIENCES = ['all', 'seller', 'customer'] as const;
export type BannerAudience = (typeof BANNER_AUDIENCES)[number];

/** Why this picture cannot be the banner, in words the uploader can act on. Null when it fits. */
export function bannerProblem(size: ImageSize | null, bytes: number): string | null {
  const want = `${BANNER_SPEC.width} × ${BANNER_SPEC.height} px`;
  if (!size) return `That file is not a readable JPG, PNG or WEBP picture. The banner must be ${want}.`;
  if (bytes > BANNER_SPEC.maxBytes) return `The picture is ${(bytes / 1_000_000).toFixed(1)} MB. Keep the banner under ${(BANNER_SPEC.maxBytes / 1_000_000).toFixed(1)} MB so it opens quickly on a phone — save it as JPG or WEBP.`;
  if (size.width < BANNER_SPEC.minWidth) return `The picture is ${size.width} × ${size.height} px — too small, it would look blurred. Make it ${want}.`;
  const target = BANNER_SPEC.width / BANNER_SPEC.height;
  const ratio = size.width / size.height;
  if (Math.abs(ratio - target) / target > RATIO_TOLERANCE) {
    return `The picture is ${size.width} × ${size.height} px, which is the wrong shape — the sides or the top would be cut off. Make it ${want} (${BANNER_SPEC.ratio}).`;
  }
  return null;
}

/**
 * Where a tap on the banner may go: our own site, or a WhatsApp chat. Every
 * install follows this link, so it is an allowlist rather than free text.
 */
export function bannerLink(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  return ['leoex.lk', 'www.leoex.lk', 'qr.leoex.lk', 'wa.me'].includes(url.hostname) ? url.toString() : null;
}

export interface BannerConfig {
  readonly enabled: boolean;
  readonly fileId: string | null;
  readonly audience: BannerAudience;
  readonly link: string | null;
  readonly alt: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly updatedAt: Date | null;
}

const KEYS = ['enabled', 'fileId', 'audience', 'link', 'alt', 'width', 'height'] as const;
const key = (k: (typeof KEYS)[number]) => `apps.hero.${k}`;

export async function readBanner(prisma: PrismaService): Promise<BannerConfig> {
  const rows = await prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: KEYS.map(key) } } });
  const get = (k: (typeof KEYS)[number]) => { const r = rows.find((x) => x.key === key(k)); return r?.value == null ? '' : String(r.value).trim(); };
  const audience = (BANNER_AUDIENCES as readonly string[]).includes(get('audience')) ? get('audience') as BannerAudience : 'all';
  const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : null);
  return {
    enabled: get('enabled') === 'true', fileId: /^\d+$/.test(get('fileId')) ? get('fileId') : null, audience,
    link: bannerLink(get('link')), alt: get('alt'), width: num(get('width')), height: num(get('height')),
    updatedAt: rows.reduce<Date | null>((a, r) => (!a || r.updatedAt > a ? r.updatedAt : a), null),
  };
}

export async function writeBanner(prisma: PrismaService, values: Partial<Record<(typeof KEYS)[number], string>>, actorUserId: bigint): Promise<void> {
  await prisma.$transaction(Object.entries(values).map(([k, value]) => prisma.systemSetting.upsert({
    where: { companyId_key: { companyId: 1, key: key(k as (typeof KEYS)[number]) } },
    create: { companyId: 1, key: key(k as (typeof KEYS)[number]), value: value!, valueType: 'string', description: 'App home banner', updatedBy: actorUserId },
    update: { value: value!, updatedBy: actorUserId },
  })));
}

export const bannerImageUrl = (fileId: string) => `https://leoex.lk/v1/public/media/${fileId}`;

/** What an app is given: the picture to show, or nothing. */
export function publicBanner(c: BannerConfig, app: 'seller' | 'customer') {
  if (!c.enabled || !c.fileId) return null;
  if (c.audience !== 'all' && c.audience !== app) return null;
  return { image_url: bannerImageUrl(c.fileId), link: c.link, alt: c.alt || 'LEOEX', width: c.width ?? BANNER_SPEC.width, height: c.height ?? BANNER_SPEC.height };
}
