import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Test shops (`sellers.isTest`) and the company-wide totals.
 *
 * A shop used for trying the system out books real rows — orders, charge
 * lines, COD, ledger postings — and every one of them would otherwise land in
 * the dashboard, the revenue chart, "owed to sellers", the payout run and the
 * carrier's bill. These filters keep them out of every *company-wide* figure.
 * A test shop's own pages (seller detail, its statement, its app) are not
 * filtered: that is where the testing happens.
 */

/**
 * For `seller` queries that feed a company total. Excludes test shops and
 * shops removed at the owner's/client's request (`deletedAt`), so a removed
 * merchant and its past parcels drop out of every report built on this.
 */
export const REAL_SELLER = { isTest: false, deletedAt: null } as const satisfies Prisma.SellerWhereInput;

/** For `shipment` queries. */
export const REAL_SHIPMENT = { order: { seller: REAL_SELLER } } as const satisfies Prisma.ShipmentWhereInput;

/** For `order` queries. */
export const REAL_ORDER = { seller: REAL_SELLER } as const satisfies Prisma.OrderWhereInput;

/** For `chargeLine` queries. */
export const REAL_CHARGE_LINE = { shipment: REAL_SHIPMENT } as const satisfies Prisma.ChargeLineWhereInput;

/** For `settlement` and `adjustment` queries (both carry `seller`). */
export const REAL_SELLER_ROW = { seller: REAL_SELLER } as const;

/** For `codTransaction` queries (no seller relation; through the parcel). */
export const REAL_COD = { shipment: REAL_SHIPMENT } as const satisfies Prisma.CodTransactionWhereInput;

type TestReader = Pick<PrismaClient, 'seller' | 'shipment' | 'codTransaction' | 'adjustment' | 'settlement'>;

/**
 * A `ledgerEntry` filter that leaves out every posting made for a test shop.
 *
 * Postings are keyed by what caused them, not by seller, so the test shop's
 * parcels, COD rows, adjustments (top-ups included) and payouts are looked up
 * and excluded by source. Whole transactions go, so what is left still
 * balances. Carrier-level postings (a remittance, a carrier payment) are
 * shared across shops and stay. Null when there are no test shops — the
 * common case costs one query.
 */
export async function realLedgerEntries(prisma: TestReader): Promise<Prisma.LedgerEntryWhereInput | null> {
  const ids = (await prisma.seller.findMany({ where: { isTest: true }, select: { id: true } })).map((s) => s.id);
  if (ids.length === 0) return null;
  const [shipments, cod, adjustments, settlements] = await Promise.all([
    prisma.shipment.findMany({ where: { order: { sellerId: { in: ids } } }, select: { id: true } }),
    prisma.codTransaction.findMany({ where: { sellerId: { in: ids } }, select: { id: true } }),
    prisma.adjustment.findMany({ where: { sellerId: { in: ids } }, select: { id: true } }),
    prisma.settlement.findMany({ where: { sellerId: { in: ids } }, select: { id: true } }),
  ]);
  const big = (rows: { id: bigint | number }[]) => rows.map((r) => BigInt(r.id));
  const out: Prisma.LedgerEntryWhereInput[] = [
    { sourceType: { in: ['SHIPMENT', 'RETURN'] }, sourceId: { in: big(shipments) } },
    { sourceType: 'COD_TRANSACTION', sourceId: { in: big(cod) } },
    { sourceType: 'ADJUSTMENT', sourceId: { in: big(adjustments) } },
    { sourceType: 'SETTLEMENT', sourceId: { in: big(settlements) } },
  ];
  return { NOT: { OR: out } };
}

/** Ledger accounts owned by a test shop (its SELLER_PAYABLE), to drop from balance lists. */
export async function testSellerIds(prisma: Pick<TestReader, 'seller'>): Promise<Set<string>> {
  const rows = await prisma.seller.findMany({ where: { isTest: true }, select: { id: true } });
  return new Set(rows.map((r) => String(r.id)));
}
