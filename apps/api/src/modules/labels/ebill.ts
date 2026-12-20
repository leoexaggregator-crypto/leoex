import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The e-bill link: the counter receipt, with the photos taken at the counter,
 * on a page the customer opens from a text message.
 *
 * The page carries names, phone numbers and an address, and tracking numbers
 * run in sequence — so the number alone must never be enough to open one.
 * The link carries a signature of the number made with a secret only the
 * server holds. Nothing is stored: the same number always signs to the same
 * link, so a bill texted twice is the same bill.
 */

function secret(): string {
  // Its own secret when one is set. Otherwise the OTP pepper, which exists on
  // every install and is rotated far less often than the token secrets —
  // rotating whichever is used turns every link already sent into a 404.
  return process.env.EBILL_SECRET ?? process.env.OTP_PEPPER ?? process.env.JWT_ACCESS_SECRET ?? 'change-me-ebill';
}

function canonical(trackingNumber: string): string {
  return trackingNumber.trim().toUpperCase();
}

/** 16 url-safe characters — 96 bits, which nobody guesses through a rate limit. */
export function ebillToken(trackingNumber: string): string {
  return createHmac('sha256', secret()).update(`ebill:v1:${canonical(trackingNumber)}`).digest('base64url').slice(0, 16);
}

export function ebillTokenMatches(trackingNumber: string, token: string): boolean {
  const want = Buffer.from(ebillToken(trackingNumber));
  const got = Buffer.from(String(token ?? ''));
  return got.length === want.length && timingSafeEqual(got, want);
}

export function ebillUrl(trackingNumber: string): string {
  const tn = canonical(trackingNumber);
  return `https://leoex.lk/v1/public/bill/${encodeURIComponent(tn)}/${ebillToken(tn)}`;
}

/** Where the page finds one of its photos. Relative, so it follows the page. */
export function ebillPhotoPath(trackingNumber: string, fileId: bigint | string): string {
  const tn = canonical(trackingNumber);
  return `/v1/public/bill/${encodeURIComponent(tn)}/${ebillToken(tn)}/photo/${fileId}`;
}

/** A shop takes one or two. More than that is a gallery, not a bill. */
export const MAX_PARCEL_PHOTOS = 2;

export const PARCEL_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** What a page that is only ever a bill is allowed to do: show itself. */
export const EBILL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
