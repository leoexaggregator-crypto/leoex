/**
 * WhatsApp bridge configuration.
 *
 * Both tokens are secrets and live in the environment, never in the database
 * and never in the repository — the same treatment the JWT secrets and the
 * vault key get. The names follow the WhatsApp service's own documentation so
 * that the two sides can be read side by side:
 *
 *   WHATSAPP_OUTBOUND_TOKEN — the bearer the service presents to *our* four
 *   read-only endpoints. On the service it is `DELIVERY_API_TOKEN`.
 *
 *   WHATSAPP_INBOUND_TOKEN — the bearer *we* present when we call the service.
 *
 * Missing configuration is not an error at boot: the platform runs perfectly
 * well without WhatsApp, so the queue simply holds and every lookup answers
 * 401 until the tokens are set.
 */
export interface WhatsAppConfig {
  readonly baseUrl: string;
  /** Token we present to the service. Empty when not configured. */
  readonly inboundToken: string;
  /** Token the service must present to us. Empty when not configured. */
  readonly outboundToken: string;
  readonly timeoutMs: number;
  /** False when the switch is off or the service is not configured at all. */
  readonly enabled: boolean;
}

export const DEFAULT_WHATSAPP_BASE_URL = 'https://webchat.lk';

/**
 * Only https, no credentials in the URL, no trailing slash. The inbound token
 * travels with every request, so a mistyped base URL would hand it to whatever
 * host was typed; an unusable value falls back to the documented default
 * rather than reaching out to it.
 */
export function safeBaseUrl(value: string | undefined): string {
  const candidate = (value ?? '').trim();
  if (!candidate) return DEFAULT_WHATSAPP_BASE_URL;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.username || url.password) return DEFAULT_WHATSAPP_BASE_URL;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return DEFAULT_WHATSAPP_BASE_URL;
  }
}

export function readWhatsAppConfig(env: NodeJS.ProcessEnv = process.env): WhatsAppConfig {
  const inboundToken = (env.WHATSAPP_INBOUND_TOKEN ?? '').trim();
  const outboundToken = (env.WHATSAPP_OUTBOUND_TOKEN ?? '').trim();
  // Unset means "on if it is configured" — the switch exists to turn a working
  // integration off during an incident, not to have to remember to turn it on.
  const switchedOff = (env.WHATSAPP_ENABLED ?? '').trim().toLowerCase() === 'false';
  return {
    baseUrl: safeBaseUrl(env.WHATSAPP_SERVICE_URL),
    inboundToken,
    outboundToken,
    timeoutMs: Number(env.WHATSAPP_TIMEOUT_MS ?? 15_000),
    enabled: !switchedOff && inboundToken.length > 0,
  };
}
