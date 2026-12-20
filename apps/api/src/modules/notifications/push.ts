/**
 * OneSignal push client — pure, fetch injected.
 *
 * Devices are addressed by *external id* (our user id, set by the app after
 * sign-in with `OneSignal.login(userId)`), so the server never stores player
 * ids to target a person. A message to an id with no subscribed device is a
 * no-op that OneSignal reports back, not an error.
 */
export interface PushConfig {
  readonly appId: string;
  readonly apiKey: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
}

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly data?: Record<string, unknown>;
  readonly url?: string | null;
  /** Public https URL of a picture shown in the notification (Uber-style rich push). */
  readonly imageUrl?: string | null;
}

export interface PushResult {
  readonly ok: boolean;
  readonly providerRef: string | null;
  readonly recipients: number | null;
  readonly httpStatus: number | null;
  readonly error: string | null;
  readonly raw: unknown;
}

export type PushFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

export type PushTarget = { readonly externalIds: readonly string[] } | { readonly subscriptionIds: readonly string[] };

export async function sendPush(config: PushConfig, externalIds: readonly string[], message: PushMessage, fetchImpl: PushFetch): Promise<PushResult> {
  return sendPushTo(config, { externalIds }, message, fetchImpl);
}

/** Targets either linked users (external ids) or raw subscription ids — the latter is the fallback for a device that subscribed before it signed in. */
export async function sendPushTo(config: PushConfig, target: PushTarget, message: PushMessage, fetchImpl: PushFetch): Promise<PushResult> {
  if (!config.appId || !config.apiKey) return { ok: false, providerRef: null, recipients: null, httpStatus: null, error: 'Push is not configured (app id / REST API key)', raw: null };
  const list = 'externalIds' in target ? target.externalIds : target.subscriptionIds;
  const ids = [...new Set(list.map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return { ok: false, providerRef: null, recipients: 0, httpStatus: null, error: 'No recipients', raw: null };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 10_000);
  try {
    const res = await fetchImpl(config.endpoint ?? 'https://api.onesignal.com/notifications', {
      method: 'POST',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        // Newer OneSignal keys use "Key …"; legacy REST keys use "Basic …". Both are accepted for the right kind.
        Authorization: config.apiKey.startsWith('os_') ? `Key ${config.apiKey}` : `Basic ${config.apiKey}`,
      },
      body: JSON.stringify({
        app_id: config.appId,
        target_channel: 'push',
        ...('externalIds' in target ? { include_aliases: { external_id: ids } } : { include_subscription_ids: ids }),
        headings: { en: message.title },
        contents: { en: message.body },
        data: { ...(message.data ?? {}), ...(message.imageUrl ? { image: message.imageUrl } : {}) },
        ...(message.url ? { url: message.url } : {}),
        ...(message.imageUrl ? { big_picture: message.imageUrl, huawei_big_picture: message.imageUrl, chrome_web_image: message.imageUrl, ios_attachments: { picture: message.imageUrl } } : {}),
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    let raw: unknown = text;
    try { raw = JSON.parse(text); } catch { /* non-JSON */ }
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const errors = Array.isArray(body.errors) ? body.errors.map(String) : typeof body.errors === 'object' && body.errors ? [JSON.stringify(body.errors)] : [];
    const id = body.id != null && String(body.id) !== '' ? String(body.id) : null;
    const ok = res.status >= 200 && res.status < 300 && id !== null;
    return {
      ok, providerRef: id, recipients: typeof body.recipients === 'number' ? body.recipients : null, httpStatus: res.status,
      error: ok ? null : (errors[0] ?? `HTTP ${res.status}`), raw,
    };
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    return { ok: false, providerRef: null, recipients: null, httpStatus: null, error: aborted ? 'Push gateway timed out' : String((err as Error)?.message ?? err), raw: null };
  } finally {
    clearTimeout(timer);
  }
}
