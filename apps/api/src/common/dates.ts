/** Start of today and of this month in Asia/Colombo (UTC+05:30, no DST), as UTC instants. */
export function colomboBoundaries(now = new Date()): { today: Date; monthStart: Date } {
  const offsetMs = 5.5 * 3_600_000;
  const local = new Date(now.getTime() + offsetMs);
  const today = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - offsetMs);
  const monthStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - offsetMs);
  return { today, monthStart };
}
/** Today's date in Colombo as YYYY-MM-DD. */
export function colomboDate(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** The Colombo calendar day a UTC instant falls on, as YYYY-MM-DD. */
export function colomboDayKey(at: Date): string {
  return new Date(at.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * The UTC instants that bound a range of Colombo calendar days, `from` and
 * `to` inclusive.
 *
 * A shop's day ends at midnight in Colombo, not in UTC. Bucketing on the raw
 * UTC date moves everything booked between 00:00 and 05:30 local into the
 * previous day's takings, which is exactly the window a morning counter is
 * busiest in.
 */
export function colomboRange(from: string, to: string): { gte: Date; lt: Date } {
  const offsetMs = 5.5 * 3_600_000;
  return {
    gte: new Date(Date.parse(`${from}T00:00:00Z`) - offsetMs),
    lt: new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000 - offsetMs),
  };
}

/** Every Colombo day from `from` to `to` inclusive, so a report can zero-fill. */
export function colomboDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}
