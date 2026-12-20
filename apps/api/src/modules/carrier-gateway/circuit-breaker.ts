/**
 * Per-carrier circuit breaker.
 *
 * Without this, one dead carrier API stalls the whole booking queue: every job
 * waits out its timeout, workers saturate, and shipments for healthy carriers
 * back up behind them. When the breaker opens, new bookings route to the backup
 * carrier, that carrier's quotes are hidden, and an admin alert fires.
 *
 * Pure state machine — the caller persists `breakerState`, `breakerFailures`
 * and `breakerOpenedAt` on the courier row.
 */

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerConfig {
  readonly failureThreshold: number;
  readonly openMs: number;
  /** Successes required in HALF_OPEN before the breaker closes again. */
  readonly halfOpenSuccesses: number;
}

export const DEFAULT_BREAKER: BreakerConfig = {
  failureThreshold: 5,
  openMs: 60_000,
  // Successes are not persisted between ticks, so a single good call closes the breaker.
  halfOpenSuccesses: 1,
};

export interface BreakerSnapshot {
  readonly state: BreakerState;
  readonly failures: number;
  readonly successes: number;
  readonly openedAt: Date | null;
}

export const CLOSED_BREAKER: BreakerSnapshot = {
  state: 'CLOSED', failures: 0, successes: 0, openedAt: null,
};

/** Whether a call may proceed, given the breaker state and the current time. */
export function canAttempt(snapshot: BreakerSnapshot, now: Date, config = DEFAULT_BREAKER): boolean {
  if (snapshot.state === 'CLOSED') return true;
  if (snapshot.state === 'HALF_OPEN') return true;
  if (!snapshot.openedAt) return true;
  return now.getTime() - snapshot.openedAt.getTime() >= config.openMs;
}

/** Moves OPEN → HALF_OPEN once the cooldown has elapsed. */
export function tick(snapshot: BreakerSnapshot, now: Date, config = DEFAULT_BREAKER): BreakerSnapshot {
  if (snapshot.state !== 'OPEN' || !snapshot.openedAt) return snapshot;
  if (now.getTime() - snapshot.openedAt.getTime() < config.openMs) return snapshot;
  return { ...snapshot, state: 'HALF_OPEN', successes: 0 };
}

export function recordSuccess(snapshot: BreakerSnapshot, config = DEFAULT_BREAKER): BreakerSnapshot {
  if (snapshot.state === 'HALF_OPEN') {
    const successes = snapshot.successes + 1;
    return successes >= config.halfOpenSuccesses
      ? CLOSED_BREAKER
      : { ...snapshot, successes };
  }
  return CLOSED_BREAKER;
}

export function recordFailure(snapshot: BreakerSnapshot, now: Date, config = DEFAULT_BREAKER): BreakerSnapshot {
  // A failure while probing sends the breaker straight back to OPEN — there is
  // no value in a slow ramp when the upstream is still down.
  if (snapshot.state === 'HALF_OPEN') {
    return { state: 'OPEN', failures: snapshot.failures + 1, successes: 0, openedAt: now };
  }
  const failures = snapshot.failures + 1;
  return failures >= config.failureThreshold
    ? { state: 'OPEN', failures, successes: 0, openedAt: now }
    : { state: 'CLOSED', failures, successes: 0, openedAt: null };
}

// ─── Retry policy ──────────────────────────────────────────────────────────

export interface RetryDecision {
  readonly retry: boolean;
  readonly delayMs: number;
  readonly reason: string;
}

/**
 * Exponential backoff with full jitter.
 *
 * Jitter is not cosmetic: without it, a carrier recovering from an outage is
 * hit by every queued job at the same instant and goes straight back down.
 * `random` is injected so the schedule is testable.
 */
export function decideRetry(
  errorCode: string,
  attempt: number,
  options: {
    readonly maxAttempts?: number;
    readonly baseMs?: number;
    readonly maxMs?: number;
    readonly retryAfterMs?: number | null;
    readonly random?: () => number;
  } = {},
): RetryDecision {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseMs = options.baseMs ?? 2_000;
  const maxMs = options.maxMs ?? 300_000;
  const random = options.random ?? Math.random;

  // A 4xx validation failure is deterministic. Retrying it burns quota and
  // delays the seller-facing error that would let them fix the address.
  if (errorCode === 'VALIDATION' || errorCode === 'NOT_SUPPORTED') {
    return { retry: false, delayMs: 0, reason: 'Deterministic failure — retrying cannot help' };
  }
  if (errorCode === 'AUTH_FAILED') {
    return attempt <= 1
      ? { retry: true, delayMs: 0, reason: 'Retry once after refreshing the token' }
      : { retry: false, delayMs: 0, reason: 'Credentials are wrong — alert Super Admin' };
  }
  if (attempt >= maxAttempts) {
    return { retry: false, delayMs: 0, reason: `Exhausted ${maxAttempts} attempts — dead-letter` };
  }
  if (errorCode === 'RATE_LIMITED' && options.retryAfterMs != null) {
    return { retry: true, delayMs: options.retryAfterMs, reason: 'Honouring Retry-After' };
  }

  const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return { retry: true, delayMs: Math.floor(random() * ceiling), reason: 'Exponential backoff with full jitter' };
}
