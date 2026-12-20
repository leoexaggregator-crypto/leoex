/**
 * Who LEOEX is, to Daraz.
 *
 * A delivery company does not see a courier aggregator the way the aggregator
 * sees itself. To DEX, LEOEX is **one shipper account** — `externalSellerId` —
 * with **many collection points**, and every branch we pick up from is a
 * "warehouse" on their side. These four values are agreed with DEX at
 * onboarding and then have to be sent back identically on every single call:
 * a booking whose `shipper` block disagrees with what they registered is
 * rejected, and a warehouse code we invent on the fly belongs to nobody.
 *
 * That is why they are settings rather than constants. They are decided by the
 * carrier, not by us, and the day DEX says "your platformName is X" nobody
 * should have to deploy.
 */
export const DEX_IDENTITY_KEYS = {
  externalSellerId: 'carriers.dex.externalSellerId',
  partnerName: 'carriers.dex.partnerName',
  platformName: 'carriers.dex.platformName',
  solutionCodes: 'carriers.dex.solutionCodes',
  crmId: 'carriers.dex.crmId',
} as const;

/** Where the outcome of the last account-link attempt is kept, for the screen. */
export const DEX_ACCOUNT_LINK_KEY = 'carriers.dex.accountLink';

export interface DexIdentity {
  /** Our single shipper account at DEX. Every parcel is shipped under it. */
  readonly externalSellerId: string | null;
  /** Our business name, sent as the drop-shipping origin partner. */
  readonly partnerName: string;
  /** The platform identifier **Daraz assigns us** — not one we choose. */
  readonly platformName: string;
  /** Daraz solution codes for warehouse registration; they publish the usable values. */
  readonly solutionCodes: readonly string[];
  /**
   * Our customer account in DEX's own CRM (e.g. `L1000002TR`). No EPIS call
   * carries it — it is the account on *their* side that our
   * `externalSellerId` has to be linked to before a booking is attributed to
   * anybody, and the number their support asks for.
   */
  readonly crmId?: string | null;
}

export interface SettingReader {
  systemSetting: {
    findMany(args: { where: { companyId: number; key: { in: string[] } }; select: { key: true; value: true } }):
      Promise<{ key: string; value: unknown }[]>;
  };
}

const text = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/^"|"$/g, '').trim();
  return s === '' ? null : s;
};

export async function readDexIdentity(prisma: SettingReader): Promise<DexIdentity> {
  const rows = await prisma.systemSetting.findMany({
    where: { companyId: 1, key: { in: Object.values(DEX_IDENTITY_KEYS) } },
    select: { key: true, value: true },
  });
  const by = new Map(rows.map((r) => [r.key, r.value]));
  const codes = text(by.get(DEX_IDENTITY_KEYS.solutionCodes));
  return {
    externalSellerId: text(by.get(DEX_IDENTITY_KEYS.externalSellerId)),
    partnerName: text(by.get(DEX_IDENTITY_KEYS.partnerName)) ?? 'LEOEX',
    platformName: text(by.get(DEX_IDENTITY_KEYS.platformName)) ?? 'LEOEX',
    solutionCodes: codes ? codes.split(',').map((c) => c.trim()).filter(Boolean) : [],
    crmId: text(by.get(DEX_IDENTITY_KEYS.crmId)),
  };
}

/**
 * The warehouse code for a branch, as the carrier sees it.
 *
 * A branch's own `code` is only unique per seller — every shop's main branch
 * is called "MAIN" — while the carrier has one namespace across all of LEOEX.
 * The branch id is what makes it unique, and it never changes, so a branch
 * renamed or moved keeps the same warehouse on the carrier's side.
 */
export const warehouseCodeFor = (branchId: number): string => `LEOEX-B${branchId}`;

/**
 * What the carrier's staff see in a list: "Magnum Xpress - Gampaha Branch".
 * The shop first, because that is what they recognise; a plain hyphen, because
 * that is the format DEX asked for (2026-09-23) and what their list uses.
 */
export const warehouseNameFor = (businessName: string, branchName: string): string => {
  const tidy = (v: string) => v.replace(/\s+/g, ' ').trim();
  return `${tidy(businessName)} - ${tidy(branchName)}`.slice(0, 110);
};

/**
 * Warehouse names that are unique across LEOEX, as DEX requires.
 *
 * Two shops can share a name and a town (two "K luxe super - Ragama Branch"
 * accounts exist). The oldest branch keeps the plain name and every later one
 * gets its short code appended — "(B51)" — so a name, once sent, never changes
 * when a newer look-alike arrives. Compared case-insensitively, since a person
 * reading their list cannot tell "DEEPIKA STORES" from "Deepika Stores" apart.
 */
export function uniqueWarehouseNames(branches: readonly { id: number; businessName: string; branchName: string }[]): Map<number, string> {
  const out = new Map<number, string>();
  const taken = new Set<string>();
  for (const b of [...branches].sort((x, y) => x.id - y.id)) {
    const base = warehouseNameFor(b.businessName, b.branchName);
    const name = taken.has(base.toLowerCase()) ? `${base} (B${b.id})` : base;
    taken.add(name.toLowerCase());
    out.set(b.id, name);
  }
  return out;
}

/**
 * Why a parcel must not be consigned to DEX over the API yet, or null if it may.
 *
 * EPIS accepts a package that names no collection point and still hands back a
 * tracking number — but DEX then has nowhere to collect it from, and the
 * parcel never reaches their OMS. That is what happened to the first live
 * bookings (2026-10-01). Until the parcel's branch is registered as a DEX
 * warehouse it goes to the manual queue, where it is booked on DEX's own
 * portal like any other. (The account itself is linked in the Daraz app
 * console, not by us, so it is not checked here.)
 */
export function dexBookingBlocker(state: {
  readonly branchName: string | null;
  readonly warehouseSynced: boolean;
}): string | null {
  if (state.warehouseSynced) return null;
  const which = state.branchName ? `Branch "${state.branchName}"` : 'This parcel\'s branch';
  return `${which} is not registered with DEX as a collection point (carrier API tab → Collection points) — book this parcel on the DEX portal and record the AWB.`;
}
