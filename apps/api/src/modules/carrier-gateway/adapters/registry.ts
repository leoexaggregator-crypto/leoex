import { DexEpisAdapter } from './dex-epis.adapter.js';
import { MagnumXpressAdapter } from './magnum-xpress.adapter.js';
import { LazopAdapter, type LazopCallLog, type LazopCredentials, type LazopEndpoint, type FetchLike } from './lazop.adapter.js';

/**
 * Which adapter speaks for which carrier.
 *
 * The gateway must never branch on a carrier's name — that is the rule that
 * keeps the order pipeline, the pricing engine and the ledger free of courier
 * specifics. So the one place that does know a name is here, in the adapters
 * directory, and it answers exactly one question: given a slug, which class?
 *
 * Anything not listed gets the generic Lazada-protocol adapter, which is
 * driven entirely by `courier_endpoints` configuration. A carrier only earns
 * an entry in this table when its API has real structure — a nested body, a
 * multi-step lifecycle — that no field map can express.
 */
export interface AdapterDeps {
  readonly fetch: FetchLike;
  readonly log: (entry: LazopCallLog) => Promise<void> | void;
  readonly now?: () => Date;
}

type AdapterFactory = (
  slug: string,
  endpoints: readonly LazopEndpoint[],
  credentials: LazopCredentials,
  deps: AdapterDeps,
) => LazopAdapter;

const BY_SLUG: Readonly<Record<string, AdapterFactory>> = {
  // Daraz Express, over the Daraz Open Platform's EPIS logistics API.
  'daraz-express': (slug, endpoints, credentials, deps) => new DexEpisAdapter(slug, endpoints, credentials, deps),
  // Magnum Xpress, international, over their bearer-key JSON Partner API.
  'magnum-xpress': (slug, endpoints, credentials, deps) => new MagnumXpressAdapter(slug, endpoints, credentials, deps),
};

/**
 * Which carrier-side set-up steps a slug's API has, for the admin screen to
 * show only the panels that mean something for that carrier. Anything not
 * listed is a Lazada-protocol carrier and gets all of them.
 */
export interface AdapterFeatures {
  /** OAuth seller sign-in (Daraz Open Platform). */
  readonly sellerAuthorisation: boolean;
  /** Branches registered with the carrier ahead of booking. */
  readonly collectionPoints: boolean;
  /** Prices can be read from the carrier's API into a rate card. */
  readonly priceImport: boolean;
}

const LAZOP_FEATURES: AdapterFeatures = { sellerAuthorisation: true, collectionPoints: true, priceImport: false };
const FEATURES: Readonly<Record<string, AdapterFeatures>> = {
  // A branch registers itself with the first order that names it, and the
  // key alone authorises every call.
  'magnum-xpress': { sellerAuthorisation: false, collectionPoints: false, priceImport: true },
};

export function adapterFeatures(slug: string): AdapterFeatures {
  return FEATURES[slug] ?? LAZOP_FEATURES;
}

export function adapterForSlug(
  slug: string,
  endpoints: readonly LazopEndpoint[],
  credentials: LazopCredentials,
  deps: AdapterDeps,
): LazopAdapter {
  const factory = BY_SLUG[slug];
  return factory
    ? factory(slug, endpoints, credentials, deps)
    : new LazopAdapter(slug, endpoints, credentials, deps);
}

/** Slugs with a purpose-written adapter, for the admin surface to label them. */
export const NATIVE_ADAPTER_SLUGS: readonly string[] = Object.keys(BY_SLUG);
