/**
 * Matching a delivery town typed at the counter to a town on the list.
 *
 * The list holds the Sri Lanka Post spelling ("Ratnapura", "Kegalle",
 * "Puttalam"); the counter types the spelling people use ("rathnapura",
 * "Kegalla", "Puththalama"). An exact compare missed every one of those, and
 * each miss became a pending booking that staff had to finish by hand —
 * PND-1 to PND-6 were all this.
 *
 * `townKey` folds the usual romanised-Sinhala variations onto one spelling:
 * aspirated consonants (th/dh/kh/gh/bh/ph → t/d/k/g/b/p), w/v, long vowels
 * (aa/ee/ii/oo/uu), doubled letters, and the closing vowel (Kegalla/Kegalle,
 * Puttalam/Puttalama). Two towns that fold to the same key are never picked
 * for the counter: the match has to be unique, otherwise both come back as
 * suggestions and a person chooses.
 *
 * Copies of this file live in apps/web/src/components/town-match.ts and the
 * seller app's app.js (`townKey`). Change all three together; the tests here
 * are the reference.
 */

export interface TownOption { id: number; name: string; district?: string | null }

export function townKey(raw: string): string {
  // Digits stay: "Colombo 3" and "Colombo 13" are different towns. A leading
  // zero does not ("Colombo 03").
  let s = raw.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').replace(/(^|[^0-9])0+(?=[0-9])/g, '$1');
  s = s.replace(/([tdkgbp])h/g, '$1')
    .replace(/w/g, 'v')
    .replace(/ee/g, 'i').replace(/oo/g, 'u')
    .replace(/([a-z])\1+/g, '$1');
  // The closing vowel is the part people spell most freely. Keep at least
  // four letters, so a half-typed "Gal" never stands for "Galle".
  const trimmed = s.replace(/[aeiou]+$/, '');
  return trimmed.length >= 4 ? trimmed : s;
}

/** Edit distance, stopping early once it passes `max`. */
function within(a: string, b: string, max: number): number | null {
  if (Math.abs(a.length - b.length) > max) return null;
  let prev = Int32Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Int32Array(b.length + 1);
    cur[0] = i;
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur[j] = v;
      if (v < best) best = v;
    }
    if (best > max) return null;
    prev = cur;
  }
  const d = prev[b.length]!;
  return d <= max ? d : null;
}

export interface TownMatch<T extends TownOption> {
  /** The one town the text means. Set only when nothing else could be meant. */
  town: T | null;
  /** Towns a person should choose from, closest first. Empty when `town` is set. */
  suggestions: T[];
}

/**
 * `typed` may carry the picker's district suffix ("Kandy — Kandy"); only the
 * part before the dash is the town.
 */
export function matchTown<T extends TownOption>(typed: string, towns: readonly T[], limit = 5): TownMatch<T> {
  const text = (typed.split(' — ')[0] ?? '').trim();
  if (text.length < 2) return { town: null, suggestions: [] };

  const lower = text.toLowerCase();
  const exact = towns.filter((t) => t.name.toLowerCase() === lower);
  if (exact.length === 1) return { town: exact[0]!, suggestions: [] };
  if (exact.length > 1) return { town: null, suggestions: exact.slice(0, limit) };

  const key = townKey(text);
  const same = towns.filter((t) => townKey(t.name) === key);
  if (same.length === 1) return { town: same[0]!, suggestions: [] };
  if (same.length > 1) return { town: null, suggestions: same.slice(0, limit) };

  // Nothing the text clearly means: offer near spellings and offer nothing
  // when the name is too short for a distance to say anything.
  if (key.length < 4) return { town: null, suggestions: [] };
  const max = key.length >= 8 ? 2 : 1;
  const near: { t: T; d: number }[] = [];
  for (const t of towns) {
    const d = within(key, townKey(t.name), max);
    if (d !== null) near.push({ t, d });
  }
  near.sort((a, b) => a.d - b.d || a.t.name.localeCompare(b.t.name));
  return { town: null, suggestions: near.slice(0, limit).map((n) => n.t) };
}
