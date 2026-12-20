/**
 * Bulk SMS to sellers — the pure half: who matches a filter, what each of
 * them is sent, and how many SMS that costs. No Nest, no Prisma, so the rules
 * the Super Admin relies on ("never booked", "idle 30 days") are tested.
 */
import { canonicalPhone, isSriLankanMobile } from '../../common/phone.js';

/** The GSM 03.38 basic set plus its extension table (extension chars cost two). */
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';

export interface SmsSize { readonly unicode: boolean; readonly units: number; readonly segments: number; readonly perSegment: number }

/**
 * What the network bills: 160 GSM characters (153 once split), or 70 / 67 as
 * soon as a single character is outside GSM — any Sinhala or Tamil letter,
 * and also curly quotes or an emoji pasted from a phone.
 */
export function smsSize(text: string): SmsSize {
  const chars = [...text];
  const unicode = chars.some((c) => !GSM_BASIC.includes(c) && !GSM_EXT.includes(c));
  if (unicode) {
    // UCS-2 counts UTF-16 code units, so an emoji is two.
    const units = text.length;
    return { unicode, units, segments: units === 0 ? 0 : units <= 70 ? 1 : Math.ceil(units / 67), perSegment: units <= 70 ? 70 : 67 };
  }
  const units = chars.reduce((n, c) => n + (GSM_EXT.includes(c) ? 2 : 1), 0);
  return { unicode, units, segments: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153), perSegment: units <= 160 ? 160 : 153 };
}

export interface SellerFacts {
  readonly id: number;
  readonly businessName: string;
  readonly ownerName: string;
  readonly phone: string;
  readonly status: string;
  readonly isTest: boolean;
  readonly createdAt: Date;
  readonly districts: readonly string[];
  /** Confirmed (booked) orders, drafts and cancellations excluded. */
  readonly orders: number;
  readonly lastOrderAt: Date | null;
}

export type Activity = 'ANY' | 'NEVER' | 'BOOKED' | 'ACTIVE' | 'IDLE';

export interface SellerFilter {
  readonly statuses?: readonly string[];
  readonly districts?: readonly string[];
  readonly joinedFrom?: Date | null;
  /** Inclusive: the whole of that day. */
  readonly joinedTo?: Date | null;
  readonly activity?: Activity;
  /** Window for ACTIVE (booked within) and IDLE (booked before, nothing within). */
  readonly days?: number;
  readonly q?: string;
  readonly includeTest?: boolean;
}

const DAY = 86_400_000;

export function matchesFilter(s: SellerFacts, f: SellerFilter, now: Date): boolean {
  if (!f.includeTest && s.isTest) return false;
  if (f.statuses?.length && !f.statuses.includes(s.status)) return false;
  if (f.districts?.length && !s.districts.some((d) => f.districts!.includes(d))) return false;
  if (f.joinedFrom && s.createdAt < f.joinedFrom) return false;
  if (f.joinedTo && s.createdAt.getTime() >= f.joinedTo.getTime() + DAY) return false;
  const since = new Date(now.getTime() - Math.max(1, f.days ?? 30) * DAY);
  switch (f.activity ?? 'ANY') {
    case 'NEVER': if (s.orders > 0) return false; break;
    case 'BOOKED': if (s.orders === 0) return false; break;
    case 'ACTIVE': if (!s.lastOrderAt || s.lastOrderAt < since) return false; break;
    case 'IDLE': if (!s.lastOrderAt || s.lastOrderAt >= since) return false; break;
    default: break;
  }
  const q = f.q?.trim().toLowerCase();
  if (q) {
    const hay = `${s.businessName} ${s.ownerName} ${s.phone} #${s.id}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

/** `{business}` and `{owner}` (any case) become the seller's own names. */
export function renderSellerSms(template: string, s: Pick<SellerFacts, 'businessName' | 'ownerName'>): string {
  const clean = (v: string) => v.replace(/\s+/g, ' ').trim();
  return template
    .replace(/\{\s*business\s*\}/gi, clean(s.businessName))
    .replace(/\{\s*owner\s*\}/gi, clean(s.ownerName));
}

export interface PlannedSms { readonly sellerId: number; readonly phone: string; readonly body: string; readonly segments: number }

export interface SmsPlan {
  readonly send: PlannedSms[];
  /** Sellers whose registered phone is not a Sri Lankan mobile. */
  readonly invalid: { sellerId: number; businessName: string; phone: string }[];
  /** Same number and the very same words already in the list — the second copy is dropped. */
  readonly duplicates: number;
}

/**
 * Two shops on one phone still get one message each when the words differ
 * (their own `{business}`); only a word-for-word repeat to the same number
 * is dropped, because that is a charge for nothing.
 */
export function planSellerSms(sellers: readonly SellerFacts[], template: string): SmsPlan {
  const send: PlannedSms[] = [];
  const invalid: SmsPlan['invalid'] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const s of sellers) {
    const phone = canonicalPhone(s.phone);
    if (!phone || !isSriLankanMobile(phone)) { invalid.push({ sellerId: s.id, businessName: s.businessName, phone: s.phone }); continue; }
    const body = renderSellerSms(template, s);
    const key = `${phone}\u0000${body}`;
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    send.push({ sellerId: s.id, phone, body, segments: smsSize(body).segments });
  }
  return { send, invalid, duplicates };
}
