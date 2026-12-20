/**
 * Phone number shapes.
 *
 * People type Sri Lankan numbers as 0771234567, +94 77 123 4567, 94771234567
 * or even 771234567, and sellers type recipients' numbers the same way. Rows
 * created before any normalisation exist in every one of those shapes, so a
 * lookup by phone has to try all of them rather than trust one canonical form.
 */

/** The form new rows are stored in: `0771234567`. Null when it is not a usable number. */
export function canonicalPhone(input: string): string | null {
  const digits = (input ?? '').replace(/[^\d]/g, '');
  if (!digits) return null;
  let local: string;
  if (digits.startsWith('0094') && digits.length === 13) local = `0${digits.slice(4)}`;
  // `+94 0766060771` — the country code typed in front of the local number,
  // zero and all. Rare, but rows in this shape exist and a lookup that does not
  // understand it never finds them.
  else if (digits.startsWith('940') && digits.length === 12) local = digits.slice(2);
  else if (digits.startsWith('94') && digits.length === 11) local = `0${digits.slice(2)}`;
  else if (digits.startsWith('0') && digits.length === 10) local = digits;
  else if (digits.length === 9) local = `0${digits}`;
  else return null;
  return /^0\d{9}$/.test(local) ? local : null;
}

/** True for a Sri Lankan mobile number (07X…), which is what SMS and riders need. */
export function isSriLankanMobile(canonical: string): boolean {
  return /^07\d{8}$/.test(canonical);
}

/** Every shape the same number may have been stored in, for `phone IN (…)` lookups. */
export function phoneVariants(input: string): string[] {
  const raw = (input ?? '').trim();
  const canonical = canonicalPhone(raw);
  const set = new Set<string>();
  if (raw) set.add(raw);
  if (canonical) {
    const rest = canonical.slice(1);
    set.add(canonical);
    set.add(rest);
    set.add(`94${rest}`);
    set.add(`+94${rest}`);
    set.add(`0094${rest}`);
    // The country code in front of the leading zero, both ways it gets typed.
    set.add(`94${canonical}`);
    set.add(`+94${canonical}`);
  }
  return [...set];
}

/**
 * `0771234567` → `077•••4567`. For logs and ops screens.
 *
 * A phone number is the one piece of customer data that is both an identifier
 * and a contact detail, so it does not belong in a log line in full — but a
 * truncated one is still enough to recognise the right parcel in a support
 * call.
 */
export function maskPhone(input: string | null | undefined): string {
  const raw = (input ?? '').trim();
  if (!raw) return '—';
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 7) return '•'.repeat(digits.length || raw.length);
  return `${digits.slice(0, 3)}•••${digits.slice(-4)}`;
}
