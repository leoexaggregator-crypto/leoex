/**
 * Where a partner's branch actually sits on a map.
 *
 * Nothing in onboarding asks a seller for coordinates — it captures a street
 * line and a city — so `branches.latitude` is null for every branch on the
 * platform today. The city table does carry coordinates for almost every city,
 * which is enough to draw the network: a branch is placed at its city centre
 * and the pin says so, rather than the screen pretending the network has no
 * geography at all.
 *
 * Order is exact-first: a coordinate somebody entered for this branch beats the
 * one on its address, which beats the city centre that four Colombo branches
 * all share.
 */

/** How precisely a pin is known — shown on the pin, never hidden. */
export type GeoPrecision = 'branch' | 'address' | 'city';

interface Coords { latitude: number | null; longitude: number | null }

/** The shape the resolver needs; every field optional so callers can select narrowly. */
export interface GeoSource extends Coords {
  address?: (Coords & { city?: Coords | null }) | null;
}

export interface GeoPoint { lat: number; lng: number; precision: GeoPrecision }

const point = (c: Coords | null | undefined, precision: GeoPrecision): GeoPoint | null =>
  c && c.latitude != null && c.longitude != null
    ? { lat: c.latitude, lng: c.longitude, precision }
    : null;

export function resolveBranchPoint(b: GeoSource): GeoPoint | null {
  return point(b, 'branch')
    ?? point(b.address, 'address')
    ?? point(b.address?.city, 'city');
}

/** Why a branch could not be placed, in words a desk can act on. */
export function missingGeoReason(b: GeoSource): string {
  return b.address ? 'City has no coordinates yet' : 'No pickup address on the branch';
}
