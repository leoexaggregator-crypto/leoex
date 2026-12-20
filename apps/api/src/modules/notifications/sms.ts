/**
 * SMS gateway client — pure, fetch injected, no Nest.
 *
 * The platform sends through fitsms.lk (`/api/v4/sms/send`, Bearer token,
 * JSON) since 2026-09-17. text.lk is still accepted because the gateway URL
 * is a database setting and the two providers speak almost the same dialect:
 * a JSON POST with a Bearer token, except for text.lk's legacy HTTP endpoint
 * (`/api/http/sms/send`), which takes the token as a query parameter. Which
 * shape is used follows from the configured endpoint URL, so moving between
 * them is a settings change rather than a deployment.
 */
export interface SmsConfig {
  readonly endpoint: string;
  readonly apiToken: string;
  readonly senderId: string;
  readonly timeoutMs?: number;
}

export interface SmsResult {
  readonly ok: boolean;
  readonly providerRef: string | null;
  readonly httpStatus: number | null;
  readonly error: string | null;
  readonly raw: unknown;
}

export type SmsFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * Sri Lankan numbers in every shape people type them — 0771234567,
 * +94 77 123 4567, 94771234567 — become 94771234567. Anything else is kept
 * as digits with the country code the caller supplied.
 */
export function normaliseMsisdn(input: string, defaultCountryCode = '94'): string | null {
  const digits = (input ?? '').replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (!digits) return null;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith(defaultCountryCode) && digits.length >= 11) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `${defaultCountryCode}${digits.slice(1)}`;
  if (digits.length === 9 && defaultCountryCode === '94') return `${defaultCountryCode}${digits}`;
  return digits.length >= 10 ? digits : null;
}

export const DEFAULT_SMS_ENDPOINT = 'https://app.fitsms.lk/api/v4/sms/send';

/** The only hosts the API token may be handed to. */
export const ALLOWED_SMS_HOSTS = ['app.fitsms.lk', 'app.text.lk'] as const;

/**
 * The gateway URL is an admin setting, and the API token travels with every
 * request to it, so pointing the setting anywhere else hands the token to that
 * host. Only the known gateways, over TLS, are accepted; anything else falls
 * back to the default so a bad setting costs a warning rather than the token.
 */
export function allowedSmsEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && (ALLOWED_SMS_HOSTS as readonly string[]).includes(url.host) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isLegacyEndpoint(endpoint: string): boolean {
  return /\/api\/http\//.test(endpoint);
}

export async function sendSms(config: SmsConfig, recipient: string, message: string, fetchImpl: SmsFetch): Promise<SmsResult> {
  const to = normaliseMsisdn(recipient);
  if (!to) return { ok: false, providerRef: null, httpStatus: null, error: 'Invalid phone number', raw: null };
  if (!config.apiToken) return { ok: false, providerRef: null, httpStatus: null, error: 'SMS API token is not configured', raw: null };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 10_000);
  try {
    let status: number;
    let text: string;
    if (isLegacyEndpoint(config.endpoint)) {
      const url = `${config.endpoint}?${new URLSearchParams({ recipient: to, sender_id: config.senderId, type: 'plain', message, api_token: config.apiToken })}`;
      const res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal });
      status = res.status; text = await res.text();
    } else {
      const res = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiToken}` },
        body: JSON.stringify({ recipient: to, sender_id: config.senderId, type: 'plain', message }),
        signal: controller.signal,
      });
      status = res.status; text = await res.text();
    }
    let raw: unknown = text;
    try { raw = JSON.parse(text); } catch { /* non-JSON body */ }
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const statusWord = String(body.status ?? '').toLowerCase();
    const ok = status >= 200 && status < 300 && (statusWord === '' || statusWord === 'success' || statusWord === 'ok');
    const data = (typeof body.data === 'object' && body.data !== null ? body.data : {}) as Record<string, unknown>;
    // fitsms calls it `ruid` and it is what `GET /api/v4/sms/{ruid}` takes back.
    const providerRef = [data.ruid, data.uid, data.id, data.message_id, body.ruid, body.uid, body.id].find((v) => v != null);
    return {
      ok,
      providerRef: providerRef != null ? String(providerRef) : null,
      httpStatus: status,
      error: ok ? null : String(body.message ?? body.error ?? `HTTP ${status}`),
      raw,
    };
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    return { ok: false, providerRef: null, httpStatus: null, error: aborted ? 'SMS gateway timed out' : String((err as Error)?.message ?? err), raw: null };
  } finally {
    clearTimeout(timer);
  }
}
