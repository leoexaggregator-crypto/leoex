/**
 * Seller search, ranked.
 *
 * The list used to hand the typed text to a `contains` filter and sort by
 * join date. Three things went wrong with that:
 *
 *  - the text was one substring, so `Lanka foods` missed the shop stored as
 *    `Lanka  foods` (two spaces), `mobile hiru` missed `Hiru mobile`, and
 *    `krish mobile` missed `Krishmobile`;
 *  - a shop whose *owner* happened to carry the word sat above the shop whose
 *    *business name* was the word, because the newest row came first;
 *  - names are typed by the shops themselves (`stors`, `motaers`,
 *    `commiunication`), so the correct spelling found nothing.
 *
 * Here every typed word has to be found somewhere on the row, the business
 * name outranks everything else, and a near-miss spelling still matches — last.
 * It runs over the whole seller table in memory: that is a few thousand short
 * strings at most, and it keeps the ranking in one testable place.
 */

export interface SellerSearchRow {
  id: number;
  businessName: string;
  ownerName: string;
  phone: string;
  email: string | null;
}

/** Lower case, accents folded, everything that is not a letter or digit becomes one space. */
export function normaliseText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const squash = (value: string): string => value.replace(/ /g, '');

/** The national part of a number: `+94 77 123 4567`, `0771234567` and `771234567` are all `771234567`. */
function nationalDigits(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.startsWith('0094')) return digits.slice(4).replace(/^0/, '');
  if (digits.startsWith('94') && digits.length >= 11) return digits.slice(2).replace(/^0/, '');
  return digits.replace(/^0/, '');
}

/** How many wrong letters a word of this length is forgiven. Short words get none — `hiru` is not `hira`. */
function tolerance(length: number): number {
  if (length < 5) return 0;
  return length < 8 ? 1 : 2;
}

/** Edit distance, abandoned as soon as it is certain to pass `max`. */
function distanceWithin(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      // Two neighbouring letters swapped is one slip, not two.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, previous[j - 1]!);
      current.push(value);
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

/** True when `token` is a near-miss of one of the words, or of the start of one (half-typed). */
function nearWord(token: string, words: readonly string[]): boolean {
  const max = tolerance(token.length);
  if (!max) return false;
  return words.some((word) => {
    // The first letter is the one people get right; holding it fixed keeps `motors` away from `rotors`.
    if (word[0] !== token[0]) return false;
    if (distanceWithin(token, word, max) <= max) return true;
    for (let size = token.length - 1; size <= token.length + 1; size += 1) {
      if (size < word.length && size >= 4 && distanceWithin(token, word.slice(0, size), max) <= max) return true;
    }
    return false;
  });
}

interface Field { text: string; words: string[]; tight: string }

/** The words as typed — `R&B` is the one word `rb`, not an `r` and a `b` that match half the table. */
function typedWords(value: string | null | undefined): string[] {
  return (value ?? '').split(/\s+/).map((w) => squash(normaliseText(w))).filter(Boolean);
}

function field(value: string | null | undefined): Field {
  const text = normaliseText(value);
  // Both readings of `M.W Trading`: the words `m`, `w`, `trading` and the word `mw`.
  const words = [...new Set([...(text ? text.split(' ') : []), ...typedWords(value)])];
  return { text, words, tight: squash(text) };
}

const holds = (f: Field, token: string): boolean => f.tight.includes(token);

/**
 * Where a row stands for this query — lower is better, `null` is no match.
 *
 *  0 business name is the query            5 every word found, across name, owner, phone, email
 *  1 business name starts with it          6 found only by forgiving a spelling slip
 *  2 each word starts a word of the name
 *  3 each word is somewhere in the name
 *  4 owner name, phone or email
 */
export function sellerRank(row: SellerSearchRow, term: string): number | null {
  const query = normaliseText(term);
  if (!query) return null;
  const tokens = typedWords(term);
  const tight = squash(query);

  const business = field(row.businessName);
  const owner = field(row.ownerName);

  if (business.text === query || business.tight === tight) return 0;
  if (business.text.startsWith(query) || business.tight.startsWith(tight)) return 1;
  if (tokens.every((t) => business.words.some((w) => w.startsWith(t)))) return 2;
  if (business.tight.includes(tight) || tokens.every((t) => holds(business, t))) return 3;

  if (owner.tight.includes(tight) || tokens.every((t) => holds(owner, t))) return 4;

  const email = (row.email ?? '').toLowerCase();
  const typed = term.trim().toLowerCase();
  if (email && typed.length >= 3 && email.includes(typed)) return 4;

  const phone = nationalDigits(row.phone ?? '');
  const hasPhone = (token: string): boolean => {
    if (!/^\d{3,}$/.test(token)) return false;
    const wanted = nationalDigits(token);
    return wanted.length >= 3 && phone.includes(wanted);
  };
  // `077 123 4567` arrives as three words; as a number it is one.
  if (/^[\d\s+()-]+$/.test(term.trim()) && hasPhone(tight)) return 4;

  const anywhere = (t: string): boolean =>
    holds(business, t) || holds(owner, t) || hasPhone(t) || (t.length >= 3 && squash(normaliseText(email)).includes(t));
  if (tokens.every(anywhere)) return 5;

  const words = [...business.words, ...owner.words];
  if (tokens.every((t) => anywhere(t) || nearWord(t, words)) && tokens.some((t) => !/^\d+$/.test(t))) return 6;

  return null;
}

/** Ids of the rows that match, best first. Ties go to the shorter, then the alphabetically earlier, business name. */
export function rankSellers(rows: readonly SellerSearchRow[], term: string): number[] {
  const hits: { id: number; rank: number; name: string }[] = [];
  for (const row of rows) {
    const rank = sellerRank(row, term);
    if (rank !== null) hits.push({ id: row.id, rank, name: normaliseText(row.businessName) });
  }
  hits.sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || a.name.localeCompare(b.name) || a.id - b.id);
  return hits.map((h) => h.id);
}
