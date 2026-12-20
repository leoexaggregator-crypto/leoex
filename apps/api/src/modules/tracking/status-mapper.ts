import { createHash } from 'node:crypto';
import {
  ALLOWED_TRANSITIONS,
  STATUS_META,
  isShipmentStatus,
  type ShipmentStatus,
} from '@avc/shared-types';

/**
 * The status mapping engine.
 *
 * Carriers describe the same physical event in incompatible vocabularies —
 * "Shipment picked", "Collected", "Pickup complete", "3". All of them must
 * resolve to PICKED_UP. Mappings are database rows, not code, so a carrier
 * changing its vocabulary is an admin task rather than a deployment.
 */

export interface StatusMappingRow {
  readonly id: bigint | number;
  /** Null means the row is a carrier-agnostic fallback. */
  readonly courierId: number | null;
  readonly rawCode: string | null;
  readonly rawTextPattern: string | null;
  readonly internalStatus: ShipmentStatus;
  readonly priority: number;
}

export interface RawEventInput {
  readonly courierId: number;
  readonly rawCode?: string | null;
  readonly rawText?: string | null;
}

export type MappingOutcome =
  | { readonly kind: 'MAPPED'; readonly status: ShipmentStatus; readonly ruleId: bigint | number; readonly matchedBy: 'CODE' | 'PATTERN' | 'DEFAULT' }
  | { readonly kind: 'UNMAPPED'; readonly reason: string };

function normaliseCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Resolves one raw carrier event to a canonical status.
 *
 * Resolution order, highest confidence first:
 *   1. exact rawCode match for this carrier
 *   2. regex match on rawText for this carrier
 *   3. carrier-agnostic fallback rows (courierId null)
 *   4. UNMAPPED
 *
 * UNMAPPED is a workflow, not an error: the caller stores the raw event, leaves
 * the shipment status untouched, and drops the event into the admin inbox.
 */
export function mapCarrierStatus(
  event: RawEventInput,
  rows: readonly StatusMappingRow[],
): MappingOutcome {
  const carrierRows = rows.filter((r) => r.courierId === event.courierId);
  const globalRows = rows.filter((r) => r.courierId === null);
  const byPriority = (a: StatusMappingRow, b: StatusMappingRow) => b.priority - a.priority;

  const code = event.rawCode ? normaliseCode(event.rawCode) : null;
  const text = event.rawText?.trim() ?? null;

  if (code) {
    const hit = carrierRows
      .filter((r) => r.rawCode !== null && normaliseCode(r.rawCode) === code)
      .sort(byPriority)[0];
    if (hit) return { kind: 'MAPPED', status: hit.internalStatus, ruleId: hit.id, matchedBy: 'CODE' };
  }

  if (text) {
    const hit = carrierRows
      .filter((r) => r.rawTextPattern !== null && matchesPattern(text, r.rawTextPattern!))
      .sort(byPriority)[0];
    if (hit) return { kind: 'MAPPED', status: hit.internalStatus, ruleId: hit.id, matchedBy: 'PATTERN' };
  }

  for (const row of globalRows.sort(byPriority)) {
    if (code && row.rawCode && normaliseCode(row.rawCode) === code) {
      return { kind: 'MAPPED', status: row.internalStatus, ruleId: row.id, matchedBy: 'DEFAULT' };
    }
    if (text && row.rawTextPattern && matchesPattern(text, row.rawTextPattern)) {
      return { kind: 'MAPPED', status: row.internalStatus, ruleId: row.id, matchedBy: 'DEFAULT' };
    }
  }

  return {
    kind: 'UNMAPPED',
    reason: `No mapping for courier ${event.courierId} code="${event.rawCode ?? ''}" text="${event.rawText ?? ''}"`,
  };
}

/** Carrier text beyond this is never meaningful for matching, and a regex over an unbounded string is a CPU hazard. */
export const MAX_MATCH_TEXT = 500;
/** Enforced at save time too (admin-network.controller); here it is the last line of defence against a row edited by hand. */
export const MAX_PATTERN_LENGTH = 200;
const PATTERN_CACHE_LIMIT = 1_000;

/** `null` remembers that a pattern failed to compile, so it is not retried on every event. */
const compiled = new Map<string, RegExp | null>();

function compilePattern(pattern: string): RegExp | null {
  const cached = compiled.get(pattern);
  if (cached !== undefined) return cached;
  const literal = /^\/(.+)\/([gimsuy]*)$/.exec(pattern);
  let re: RegExp | null = null;
  if (literal) {
    try { re = new RegExp(literal[1]!, literal[2]!.replace('g', '')); } catch { re = null; }
  }
  if (compiled.size >= PATTERN_CACHE_LIMIT) compiled.clear();
  compiled.set(pattern, re);
  return re;
}

/**
 * Pattern rows accept either a plain string (case-insensitive substring) or a
 * `/regex/flags` literal. A malformed regex must never break ingestion, so a
 * compile failure degrades to a substring test. The text is truncated and
 * over-long patterns are treated as plain substrings, so a pathological
 * pattern cannot stall the event loop.
 */
export function matchesPattern(text: string, pattern: string): boolean {
  const subject = text.length > MAX_MATCH_TEXT ? text.slice(0, MAX_MATCH_TEXT) : text;
  const re = pattern.length <= MAX_PATTERN_LENGTH ? compilePattern(pattern) : null;
  if (re) {
    try { return re.test(subject); } catch { /* fall through to substring */ }
  }
  return subject.toLowerCase().includes(pattern.toLowerCase());
}

// ─── State machine ─────────────────────────────────────────────────────────

export interface CurrentState {
  readonly status: ShipmentStatus;
  readonly statusRank: number;
  readonly lastEventAt: Date | null;
}

export interface ProposedEvent {
  readonly status: ShipmentStatus;
  readonly occurredAt: Date;
}

export type TransitionDecision =
  | { readonly kind: 'APPLY'; readonly status: ShipmentStatus; readonly rank: number }
  | { readonly kind: 'RECORD_ONLY'; readonly reason: string }
  | { readonly kind: 'ANOMALY'; readonly reason: string };

/**
 * Decides what a proposed status change does to a shipment.
 *
 * Three outcomes, and the distinction matters operationally:
 *   APPLY       — the shipment moves; the event is stored and notifications fire.
 *   RECORD_ONLY — the event is real but does not advance the shipment (a late
 *                 or duplicate scan). Stored for the timeline, status untouched.
 *   ANOMALY     — the transition is illegal. Stored and raised to an operator
 *                 rather than silently applied, because silently applying it is
 *                 how a delivered parcel ends up back "in transit".
 *
 * `force` is the admin override path: always permitted, always audited.
 */
export function decideTransition(
  current: CurrentState,
  proposed: ProposedEvent,
  options: { readonly force?: boolean } = {},
): TransitionDecision {
  if (!isShipmentStatus(proposed.status)) {
    return { kind: 'ANOMALY', reason: `Unknown status "${proposed.status}"` };
  }

  const proposedRank = STATUS_META[proposed.status].rank;

  if (options.force) {
    return { kind: 'APPLY', status: proposed.status, rank: proposedRank };
  }

  if (proposed.status === current.status) {
    return { kind: 'RECORD_ONLY', reason: 'Duplicate of the current status' };
  }

  if (STATUS_META[current.status].isTerminal && !ALLOWED_TRANSITIONS[current.status].includes(proposed.status)) {
    return {
      kind: 'RECORD_ONLY',
      reason: `Shipment is terminal at ${current.status}; event recorded for the timeline only`,
    };
  }

  // A late-arriving event with a lower rank must never move the shipment
  // backwards. This single guard is what makes out-of-order carrier webhooks
  // harmless rather than corrupting.
  //
  // Some real moves do go down the ladder — a failed parcel starting its
  // return, a redelivery after an attempt, a parcel sent back to the hub. Those
  // are listed in ALLOWED_TRANSITIONS and apply when the event is genuinely
  // newer than what we already hold; a stale one is still only recorded.
  const listed = ALLOWED_TRANSITIONS[current.status].includes(proposed.status);
  const newer = !current.lastEventAt || proposed.occurredAt > current.lastEventAt;
  if (proposedRank < current.statusRank && listed && newer) {
    return { kind: 'APPLY', status: proposed.status, rank: proposedRank };
  }
  if (proposedRank < current.statusRank) {
    return {
      kind: 'RECORD_ONLY',
      reason: `Out-of-order event: ${proposed.status} (rank ${proposedRank}) is behind ${current.status} (rank ${current.statusRank})`,
    };
  }

  if (!ALLOWED_TRANSITIONS[current.status].includes(proposed.status)) {
    return {
      kind: 'ANOMALY',
      reason: `Illegal transition ${current.status} → ${proposed.status}`,
    };
  }

  if (current.lastEventAt && proposed.occurredAt < current.lastEventAt && proposedRank === current.statusRank) {
    return { kind: 'RECORD_ONLY', reason: 'Event predates the current state at the same rank' };
  }

  return { kind: 'APPLY', status: proposed.status, rank: proposedRank };
}

/** JSON with keys sorted at every depth and nothing dropped — `JSON.stringify(v, keys)` would filter nested objects by the top-level key list. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v as Record<string, unknown>).sort()
        .reduce<Record<string, unknown>>((acc, k) => { acc[k] = (v as Record<string, unknown>)[k]; return acc; }, {});
    }
    return typeof v === 'bigint' ? v.toString() : v;
  });
}

/**
 * Stable hash for duplicate detection on raw carrier payloads.
 *
 * Given the raw request body string it hashes exactly the bytes the carrier
 * sent; given an object it hashes a canonical serialisation. SHA-256 so two
 * distinct payloads cannot collide and silently drop a real status change.
 */
export function contentHash(courierId: number, payload: unknown): string {
  const canonical = typeof payload === 'string' ? payload : canonicalJson(payload);
  return createHash('sha256').update(`${courierId}\n`).update(canonical).digest('hex');
}
