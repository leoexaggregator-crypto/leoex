/**
 * Notification template rendering.
 *
 * Templates are database rows Super Admin edits, so the renderer has to be
 * defensive in ways a compile-time template engine does not: a missing
 * variable, an unbalanced brace or a typo in a placeholder must produce a
 * legible message and a clear error, never `undefined` in an SMS to a customer.
 */

export type Channel = 'PUSH' | 'SMS' | 'EMAIL' | 'IN_APP' | 'WHATSAPP';
export type Audience = 'CUSTOMER' | 'SELLER' | 'ADMIN';

export interface TemplateRow {
  readonly event: string;
  readonly channel: Channel;
  readonly locale: string;
  readonly subject?: string | null;
  readonly body: string;
  readonly variables: readonly string[];
}

export type TemplateValues = Record<string, string | number | null | undefined>;

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

export class TemplateError extends Error {
  constructor(message: string, readonly problems: readonly string[] = []) {
    super(message);
    this.name = 'TemplateError';
  }
}

/** Every placeholder a template references, deduplicated and in order. */
export function extractPlaceholders(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(PLACEHOLDER)) found.add(match[1]!);
  return [...found];
}

/**
 * Validates a template at save time.
 *
 * A template referencing a variable the event does not publish cannot be
 * published — catching it here means an operator sees the error while editing,
 * rather than a customer receiving "Your parcel {{trackingNo}} is out for
 * delivery" verbatim.
 */
export function validateTemplate(
  template: Pick<TemplateRow, 'body' | 'subject' | 'variables' | 'channel'>,
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const declared = new Set(template.variables);
  const used = new Set([
    ...extractPlaceholders(template.body),
    ...extractPlaceholders(template.subject ?? ''),
  ]);

  for (const name of used) {
    if (!declared.has(name)) problems.push(`Uses "{{${name}}}" which this event does not provide`);
  }
  for (const name of declared) {
    if (!used.has(name)) problems.push(`Declares "${name}" but never uses it`);
  }

  // An unbalanced brace renders as literal text in the recipient's message.
  const opens = (template.body.match(/\{\{/g) ?? []).length;
  const closes = (template.body.match(/\}\}/g) ?? []).length;
  if (opens !== closes) problems.push('Unbalanced {{ }} braces');

  if (template.channel === 'SMS' && template.body.length > 480) {
    problems.push(`SMS body is ${template.body.length} characters — over 3 segments`);
  }
  if (template.channel === 'EMAIL' && !template.subject) {
    problems.push('Email templates need a subject');
  }
  if (template.channel === 'PUSH' && template.body.length > 178) {
    problems.push('Push body will be truncated by the device beyond ~178 characters');
  }

  return { ok: problems.length === 0, problems };
}

export interface RenderResult {
  readonly subject: string | null;
  readonly body: string;
  /** SMS billing segments — the largest variable operating cost in this market. */
  readonly segments: number;
  readonly missing: readonly string[];
}

export function render(template: TemplateRow, values: TemplateValues): RenderResult {
  const missing: string[] = [];

  const substitute = (input: string): string =>
    input.replace(PLACEHOLDER, (_match, name: string) => {
      const value = values[name];
      if (value === undefined || value === null || value === '') {
        missing.push(name);
        return '';
      }
      return String(value);
    });

  const body = substitute(template.body).replace(/[ \t]{2,}/g, ' ').trim();
  const subject = template.subject ? substitute(template.subject).trim() : null;

  // A missing variable renders as a gap and is reported in `missing` — the
  // message still goes out and the row is still written. Throwing here used
  // to drop the whole notification silently.
  return { subject, body, segments: smsSegments(body), missing };
}

/**
 * SMS segment count.
 *
 * Sinhala and Tamil force UCS-2 encoding, which drops a single message from 160
 * characters to 70 — so a Sinhala template costs more than twice as much to
 * send as the English one. Costing this correctly is what lets the COD fee
 * actually cover the notification spend.
 */
export function smsSegments(body: string): number {
  const isGsm7 = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà€]*$/.test(body);
  const length = [...body].length;
  if (length === 0) return 0;
  if (isGsm7) return length <= 160 ? 1 : Math.ceil(length / 153);
  return length <= 70 ? 1 : Math.ceil(length / 67);
}

// ─── Dispatch rules ────────────────────────────────────────────────────────

export interface DispatchRule {
  readonly event: string;
  readonly audience: Audience;
  readonly channel: Channel;
  readonly isEnabled: boolean;
  readonly throttleSeconds: number;
  readonly respectQuietHours: boolean;
}

export interface QuietHours {
  /** Local hour the quiet window opens, e.g. 21. */
  readonly from: number;
  readonly to: number;
}

export type DispatchDecision =
  | { readonly kind: 'SEND' }
  | { readonly kind: 'SUPPRESS'; readonly reason: string }
  | { readonly kind: 'DEFER'; readonly untilHour: number; readonly reason: string };

/** Events too important to hold for quiet hours or to let a user mute. */
export const ALWAYS_DELIVER: readonly string[] = [
  'shipment.out_for_delivery',
  'shipment.delivery_attempted',
  'seller.approved',
  'seller.rejected',
  'settlement.paid',
  'security.password_changed',
  'security.new_device_login',
];

export function decideDispatch(
  rule: DispatchRule,
  context: {
    readonly optedOut: boolean;
    readonly lastSentAt: Date | null;
    readonly now: Date;
    readonly localHour: number;
    readonly quietHours?: QuietHours | null;
  },
): DispatchDecision {
  if (!rule.isEnabled) {
    return { kind: 'SUPPRESS', reason: 'Channel disabled for this event' };
  }

  const critical = ALWAYS_DELIVER.includes(rule.event);

  if (context.optedOut && !critical) {
    return { kind: 'SUPPRESS', reason: 'Recipient opted out of this notification' };
  }

  // Throttling collapses a carrier replaying fifty transit scans into one
  // message. Without it a single re-push storm becomes fifty SMS charges and a
  // customer who mutes the app.
  if (rule.throttleSeconds > 0 && context.lastSentAt) {
    const elapsed = (context.now.getTime() - context.lastSentAt.getTime()) / 1000;
    if (elapsed < rule.throttleSeconds) {
      return {
        kind: 'SUPPRESS',
        reason: `Throttled — last sent ${Math.round(elapsed)}s ago, window is ${rule.throttleSeconds}s`,
      };
    }
  }

  if (rule.respectQuietHours && context.quietHours && !critical) {
    const { from, to } = context.quietHours;
    const inQuiet = from < to
      ? context.localHour >= from && context.localHour < to
      : context.localHour >= from || context.localHour < to;
    if (inQuiet) {
      return { kind: 'DEFER', untilHour: to, reason: 'Inside the recipient quiet hours' };
    }
  }

  return { kind: 'SEND' };
}
