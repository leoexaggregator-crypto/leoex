/**
 * HTTP client for the WhatsApp notification service — pure, fetch injected,
 * no Nest, so every response shape it has to cope with is covered by tests.
 *
 * The service's contract, which the classifier below encodes:
 *
 *   202 {"ok":true,"queued":true,"message_id":123}  — a message is on its way.
 *   2xx {"queued":false,"reason":"..."}             — deliberately skipped:
 *       switched off, duplicate, rate-capped, no template, no phone number.
 *       Not a failure, and retrying it would only produce the same answer.
 *   404 — the service does not know this tracking number.
 *   422 — it rejected our payload.
 *   401 — our token is wrong. A configuration fault; retrying cannot fix it.
 *   429 / 5xx / network / timeout — retry with backoff.
 */
import type { DeliveryPayload } from './delivery-payload.js';
import type { ServiceStatus } from './whatsapp-status.js';
import type { WhatsAppConfig } from './whatsapp.config.js';

export type WhatsAppFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

/** What the dispatcher does with an answer. */
export type Outcome =
  | { readonly kind: 'SENT'; readonly messageId: string | null }
  | { readonly kind: 'SKIPPED'; readonly reason: string }
  | { readonly kind: 'FAILED'; readonly error: string }
  | { readonly kind: 'RETRY'; readonly error: string };

export interface RawResponse {
  readonly status: number | null;
  readonly body: unknown;
  /** Set when the request never produced a response at all. */
  readonly networkError?: string;
}

function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

function message(body: unknown, fallback: string): string {
  const record = asRecord(body);
  const text = record.message ?? record.error ?? record.reason;
  return typeof text === 'string' && text.trim() ? text.trim() : fallback;
}

export function classifyStatusResponse(response: RawResponse): Outcome {
  if (response.networkError || response.status == null) {
    return { kind: 'RETRY', error: response.networkError ?? 'No response from the WhatsApp service' };
  }
  const { status, body } = response;
  const record = asRecord(body);

  if (status >= 200 && status < 300) {
    // `queued` is the field that matters, not `ok`: a deliberate skip can
    // still be a perfectly successful request.
    if (record.queued === false) {
      return { kind: 'SKIPPED', reason: message(body, 'The service skipped this notification without saying why') };
    }
    const id = record.message_id ?? asRecord(record.data).message_id;
    return { kind: 'SENT', messageId: id == null ? null : String(id) };
  }
  if (status === 401 || status === 403) {
    return { kind: 'FAILED', error: `Rejected our token (HTTP ${status}) — check WHATSAPP_INBOUND_TOKEN` };
  }
  if (status === 404) {
    return { kind: 'FAILED', error: 'The WhatsApp service does not know this tracking number' };
  }
  if (status === 422 || status === 400) {
    return { kind: 'FAILED', error: `Payload rejected (HTTP ${status}): ${message(body, 'validation failed')}` };
  }
  // 429 is the shared 60-per-minute cap: the same request will be accepted
  // shortly, so it backs off rather than being thrown away.
  if (status === 429) return { kind: 'RETRY', error: 'Rate limited by the WhatsApp service' };
  if (status >= 500) return { kind: 'RETRY', error: `WhatsApp service error (HTTP ${status})` };
  return { kind: 'FAILED', error: `Unexpected response (HTTP ${status}): ${message(body, 'no detail')}` };
}

async function call(
  config: WhatsAppConfig,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
  fetchImpl: WhatsAppFetch,
): Promise<RawResponse> {
  if (!config.inboundToken) return { status: null, body: null, networkError: 'WHATSAPP_INBOUND_TOKEN is not set' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(`${config.baseUrl}${path}`, {
      method: init.method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${config.inboundToken}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: controller.signal,
    });
    const text = await response.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* keep the raw text */ }
    return { status: response.status, body };
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    return {
      status: null, body: null,
      networkError: aborted ? `The WhatsApp service did not answer within ${config.timeoutMs} ms` : String((err as Error)?.message ?? err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface StatusChangeBody {
  readonly tracking_number: string;
  readonly status: ServiceStatus;
  /** The full record, so the service never has to call back for it. */
  readonly delivery?: DeliveryPayload;
}

export function postStatusChange(config: WhatsAppConfig, body: StatusChangeBody, fetchImpl: WhatsAppFetch): Promise<RawResponse> {
  return call(config, '/api/delivery/status-changed', { method: 'POST', body }, fetchImpl);
}

export function postMessage(
  config: WhatsAppConfig,
  body: { phone: string; message: string; tracking_number?: string },
  fetchImpl: WhatsAppFetch,
): Promise<RawResponse> {
  return call(config, '/api/delivery/send-message', { method: 'POST', body }, fetchImpl);
}

export function getHealth(config: WhatsAppConfig, fetchImpl: WhatsAppFetch): Promise<RawResponse> {
  return call(config, '/api/delivery/health', { method: 'GET' }, fetchImpl);
}
