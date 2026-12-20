import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Inbound carrier webhook verification.
 *
 * An unverified webhook endpoint lets anyone mark any parcel delivered, which
 * releases COD into settlement. Every carrier signs differently, so the scheme
 * is configuration on the courier row rather than code.
 */

export type SignatureScheme = 'HMAC_SHA256_HEX' | 'HMAC_SHA256_BASE64' | 'HMAC_SHA1_HEX' | 'SHARED_SECRET' | 'NONE';

export interface SignatureConfig {
  readonly scheme: SignatureScheme;
  readonly header: string;
  readonly secret: string;
  /** Header carrying the timestamp, when the carrier sends one. */
  readonly timestampHeader?: string | null;
  /** Reject anything older than this, to blunt replay. */
  readonly toleranceSeconds?: number;
  /**
   * Template for the string that gets signed, e.g. `{timestamp}.{body}` or —
   * Daraz's shape — `{app_key}{body}`. Tokens: `{body}`, `{timestamp}`,
   * `{app_key}`.
   */
  readonly payloadTemplate?: string | null;
  /**
   * The application key, for carriers that sign over it rather than over a
   * timestamp. Not a secret — it identifies the app, it does not authenticate
   * it — but it has to be in the signed string or the HMAC never matches.
   */
  readonly appKey?: string | null;
}

export type VerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly code: 'MISSING' | 'MISMATCH' | 'STALE' | 'UNCONFIGURED' };

function lowerKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function computeSignature(config: SignatureConfig, rawBody: string, timestamp?: string): string {
  // `{body}` is substituted last: a body that happens to contain the literal
  // text "{app_key}" must not then have its own contents rewritten.
  const payload = config.payloadTemplate
    ? config.payloadTemplate
        .replace('{timestamp}', timestamp ?? '')
        .replace('{app_key}', config.appKey ?? '')
        .replace('{body}', rawBody)
    : rawBody;

  switch (config.scheme) {
    case 'HMAC_SHA256_HEX':
      return createHmac('sha256', config.secret).update(payload).digest('hex');
    case 'HMAC_SHA256_BASE64':
      return createHmac('sha256', config.secret).update(payload).digest('base64');
    case 'HMAC_SHA1_HEX':
      return createHmac('sha1', config.secret).update(payload).digest('hex');
    case 'SHARED_SECRET':
      return config.secret;
    case 'NONE':
      return '';
  }
}

/**
 * Verifies a webhook.
 *
 * The signature is computed over the *raw* body, never over a re-serialised
 * object — key ordering and whitespace differ after a JSON round trip and the
 * HMAC would never match.
 */
export function verifySignature(
  config: SignatureConfig,
  headers: Record<string, string>,
  rawBody: string,
  now: Date,
): VerificationResult {
  if (config.scheme === 'NONE') {
    // Explicit configuration, not an accident: some carriers offer no signing.
    // Those endpoints must be protected by IP allow-list instead, and the raw
    // event is still stored for audit either way.
    return { ok: true };
  }
  if (!config.secret) {
    return { ok: false, code: 'UNCONFIGURED', reason: 'No webhook secret configured for this carrier' };
  }

  const lower = lowerKeys(headers);
  const provided = lower[config.header.toLowerCase()];
  if (!provided) {
    return { ok: false, code: 'MISSING', reason: `Missing "${config.header}" header` };
  }

  let timestamp: string | undefined;
  if (config.timestampHeader) {
    timestamp = lower[config.timestampHeader.toLowerCase()];
    if (!timestamp) {
      return { ok: false, code: 'MISSING', reason: `Missing "${config.timestampHeader}" header` };
    }
    const tolerance = config.toleranceSeconds ?? 300;
    const sent = Number(timestamp) * (timestamp.length > 11 ? 1 : 1000);
    if (!Number.isFinite(sent)) {
      return { ok: false, code: 'STALE', reason: 'Timestamp header is not a number' };
    }
    const driftSeconds = Math.abs(now.getTime() - sent) / 1000;
    if (driftSeconds > tolerance) {
      return {
        ok: false, code: 'STALE',
        reason: `Timestamp is ${Math.round(driftSeconds)}s from now, tolerance is ${tolerance}s`,
      };
    }
  }

  const expected = computeSignature(config, rawBody, timestamp);
  // Some carriers prefix the scheme, e.g. "sha256=abc…".
  const normalised = provided.includes('=') && !provided.endsWith('=')
    ? provided.slice(provided.indexOf('=') + 1)
    : provided;

  if (!safeEqualStrings(normalised, expected) && !safeEqualStrings(provided, expected)) {
    return { ok: false, code: 'MISMATCH', reason: 'Signature does not match' };
  }
  return { ok: true };
}

/** Outbound signature for seller-configured callback URLs. */
export function signOutbound(secret: string, rawBody: string, timestamp: number): string {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}
