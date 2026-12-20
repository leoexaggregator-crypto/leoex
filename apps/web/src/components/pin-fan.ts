/**
 * Fanning out map pins that share one coordinate.
 *
 * No branch on the platform carries its own coordinates — onboarding captures a
 * street line and a city — so every pin is placed at its city centre, and four
 * Colombo branches resolve to the identical point. Drawing them as one marker
 * with a count hid three partners behind the fourth; the desk reads the map by
 * counting dots, so every branch gets a dot.
 *
 * The offsets are in *screen pixels*, applied through the icon's anchor rather
 * than by nudging the latitude: a geographic nudge is invisible at island zoom
 * and a kilometre wide at street zoom, and it would invent a precision the data
 * does not have. A pixel fan stays the same size at every zoom level and every
 * pin in it still points at the one coordinate the branches actually share.
 */

/** Pin diameter (20px) plus a hair, so neighbours in a ring never touch. */
const GAP = 22;
/** Nobody sits closer to the shared point than this. */
const MIN_RADIUS = 14;
/** Pins per ring: 8, then 14, then 20 … */
const RING_CAPACITY = (ring: number) => 8 + ring * 6;

/**
 * Pixel offsets for `n` pins sharing a coordinate, in the order the pins are
 * drawn. A lone pin is not moved at all.
 */
export function fanOffsets(n: number): [number, number][] {
  if (n <= 1) return [[0, 0]];

  const out: [number, number][] = [];
  let inner = MIN_RADIUS - GAP;   // so the first ring is held at MIN_RADIUS only
  for (let ring = 0, placed = 0; placed < n; ring++) {
    const capacity = RING_CAPACITY(ring);
    const count = Math.min(capacity, n - placed);
    // A part-full outer ring keeps the spacing of a full one, so the last two
    // pins of a ring of fourteen do not end up on opposite sides of the map.
    const spread = Math.max(2, placed + count < n ? capacity : count);
    // Two constraints: neighbours along the ring, and the ring inside this one.
    // Taking the larger is what stops a lone ninth pin from landing 9px above
    // the ring of eight it was pushed out of.
    const radius = Math.max(
      inner + GAP,
      MIN_RADIUS,
      Math.round((GAP / 2) / Math.sin(Math.PI / spread)),
    );
    inner = radius;
    for (let i = 0; i < count; i++) {
      // Start at twelve o'clock: the first branch of a pair sits above the city
      // name on the tile, not on top of it.
      const angle = (2 * Math.PI * i) / spread - Math.PI / 2;
      out.push([Math.round(Math.cos(angle) * radius), Math.round(Math.sin(angle) * radius)]);
    }
    placed += count;
  }
  return out;
}
