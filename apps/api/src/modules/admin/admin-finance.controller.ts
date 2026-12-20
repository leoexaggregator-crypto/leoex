import { BadRequestException, Controller, ForbiddenException, Get, Header, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { RequirePermission } from '../../common/decorators.js';
import { AdminListQuery, PageQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { intId, searchTerm } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { CurrentUser } from '../../common/decorators.js';
import { isSuperAdmin, type Principal } from '../identity/authorization.js';
import { decryptSecret } from '../../common/vault.js';
import { bankDetailsCsv, type BankExportRow } from './bank-export.js';
import { money } from '@avc/money';
import { LedgerService } from '../ledger/ledger.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { StatementService } from '../settlement/statement.service.js';
import { AccountStatementService, statementHtml, statementView } from '../settlement/account-statement.js';
import { EarningsQuery, parseRange } from '../seller/seller-ops.controller.js';
import { EarningsService, earningsWindow } from '../settlement/earnings.service.js';
import { earningsHtml } from '../settlement/earnings.js';
import { OrderBookService } from '../settlement/order-book.service.js';
import { financeByMonth, orderBookCsv, sellerOrdersCsv, sellerOrdersHtml } from '../settlement/order-book.js';
import { IsOptional, Matches } from 'class-validator';
import { SELLER_REMITTANCE, adjustmentPosting } from '../settlement/collections.js';
import { describeCycle, nextPayout, type SettlementCycle } from '../settlement/cycle.js';
import { ACCOUNT_TYPES, postCodCollection, postPrepaidDelivery, postReturnFee, postSettlementPayout, postUndeliveredLeg, type AccountCode } from '../ledger/ledger.js';
import { CUSTOMER_CHARGE_TYPES, CUSTOMER_FEE_TYPES, FREIGHT_TYPES, PLATFORM_EXPENSE_TYPES, reinstateChargeLines, reverseChargeLines, sumTypes } from '../../common/charges.js';
import { colomboBoundaries, colomboDate, colomboDayKey, colomboDays } from '../../common/dates.js';
import { REAL_COD, REAL_SELLER, REAL_SELLER_ROW, realLedgerEntries, testSellerIds } from '../../common/test-sellers.js';
import { STATUS_META } from '@avc/shared-types';
import { parcelEarnings } from '../settlement/order-book.js';
import { readOutboundLegBilling } from '../settlement/return-policy.js';

const DAY = 86_400_000;

/** Midnight in Colombo at the start of the window: today and the `days − 1` whole days before it. */
const daysBack = (now: Date, days: number) => new Date(colomboBoundaries(now).today.getTime() - (days - 1) * DAY);

function rangeOf(key: string | undefined): { from: Date; buckets: number; unit: 'day' | 'month' } {
  const now = new Date();
  switch (key) {
    case '7d': return { from: daysBack(now, 7), buckets: 7, unit: 'day' };
    case '3m': return { from: daysBack(now, 90), buckets: 12, unit: 'day' };
    case '12m': return { from: daysBack(now, 365), buckets: 12, unit: 'month' };
    default: return { from: daysBack(now, 30), buckets: 30, unit: 'day' };
  }
}

/** Orders booked between two Colombo days, optionally one shop or one carrier. */
class OrderBookQuery extends EarningsQuery {
  @IsOptional() @Matches(/^\d{1,9}$/, { message: 'seller_id must be a number' }) seller_id?: string;
  @IsOptional() @Matches(/^\d{1,9}$/, { message: 'courier_id must be a number' }) courier_id?: string;
}

/** Rows sent to the screen; the CSV always has every parcel. */
const ORDER_BOOK_SCREEN_ROWS = 2000;
/** finance/monthly starts 24 months back from the 1st, so up to 25 calendar months (≤ 775 days). */
const ORDER_BOOK_MAX_DAYS = 775;

@Controller('v1/admin')
// Order matters: authenticate, confirm this principal belongs to the admin
// surface at all, then check the specific permission.
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminFinanceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly orders: OrdersService,
    private readonly statements: StatementService,
    private readonly accountStatements: AccountStatementService,
    private readonly earnings: EarningsService,
    private readonly orderBook: OrderBookService,
  ) {}

  // ── Order book: every parcel's money in one place ───────────────────────

  private bookFor(q: OrderBookQuery, sellerId?: number) {
    // Up to two years, so "All months" on Reports → Finance (which covers
    // the 24 months of finance/monthly) can list shops and statements too.
    const w = earningsWindow(q, ORDER_BOOK_MAX_DAYS);
    return this.orderBook.build(w, {
      sellerId: sellerId ?? (q.seller_id ? Number(q.seller_id) : undefined),
      courierId: q.courier_id ? Number(q.courier_id) : undefined,
    });
  }

  /**
   * Customer charge, carrier cost, seller share and LEOEX profit for every
   * parcel booked in the window, with totals by shop and by carrier.
   */
  @Get('finance/order-book')
  @RequirePermission('finance.view')
  async orderBookView(@Query() q: OrderBookQuery) {
    const b = await this.bookFor(q);
    return { ...b, rows_total: b.rows.length, rows: b.rows.slice(0, ORDER_BOOK_SCREEN_ROWS) };
  }

  @Get('finance/order-book/csv')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async orderBookDownload(@Query() q: OrderBookQuery) {
    return orderBookCsv(await this.bookFor(q));
  }

  /**
   * Parcels and money month by month (Colombo booking months), up to 24
   * months ending this month — the Monthly Income & COD report on screen.
   * Same arithmetic as the order book; test shops left out.
   */
  @Get('finance/monthly')
  @RequirePermission('finance.view')
  async financeMonthly() {
    const today = colomboDate();
    const thisMonth = today.slice(0, 7);
    const [y, m] = thisMonth.split('-').map(Number);
    const floor = new Date(Date.UTC(y!, m! - 24, 1)).toISOString().slice(0, 10);
    const first = await this.prisma.order.findFirst({
      where: { seller: REAL_SELLER, shipments: { some: {} } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true },
    });
    if (!first) return { from: today, to: today, months: [], truncated: false };
    const firstDay = colomboDayKey(first.createdAt);
    const from = (firstDay > floor ? firstDay : floor).slice(0, 7) + '-01';
    const b = await this.orderBook.build({ from, to: today });
    return { from, to: today, months: financeByMonth(b.rows, from.slice(0, 7), thisMonth), truncated: b.truncated };
  }

  /**
   * Where each listed shop stands today, after everything it has paid in and
   * everything paid out to it: the closing balance of its account statement
   * (the same figure Pay LEOEX asks for and the weekly bill ages). Negative =
   * the shop owes LEOEX; positive = LEOEX owes the shop. Charges on parcels
   * still moving are given apart, and so are slips nobody has approved yet.
   */
  @Get('finance/shop-balances')
  @RequirePermission('finance.view')
  async shopBalances(@Query('ids') ids?: string) {
    const list = [...new Set(String(ids ?? '').split(',').map((v) => Number(v.trim())))]
      .filter((n) => Number.isInteger(n) && n > 0);
    if (list.length === 0) return { as_of: colomboDate(), shops: [] };
    if (list.length > 300) throw new BadRequestException({ code: 'TOO_MANY', message: 'Ask for 300 shops or fewer at a time' });
    const [slips, paidIn] = await Promise.all([
      this.prisma.sellerTopup.groupBy({
        by: ['sellerId'], where: { sellerId: { in: list }, status: 'PENDING' }, _sum: { amountMinor: true }, _count: true,
      }),
      // Top-ups the shop has actually paid in (approved "Pay LEOEX" slips).
      this.prisma.sellerTopup.groupBy({
        by: ['sellerId'], where: { sellerId: { in: list }, status: 'APPROVED' }, _sum: { amountMinor: true }, _count: true,
      }),
    ]);
    const shops: Record<string, unknown>[] = [];
    // A few at a time: each is a full statement build.
    for (let i = 0; i < list.length; i += 8) {
      shops.push(...await Promise.all(list.slice(i, i + 8).map(async (id) => {
        const st = await this.accountStatements.build(id);
        const slip = slips.find((x) => x.sellerId === id);
        const paid = paidIn.find((x) => x.sellerId === id);
        return {
          seller_id: id,
          payable_now_minor: st.closingMinor.toString(),
          on_the_way_minor: st.inFlightMinor.toString(), on_the_way_parcels: st.inFlightParcels,
          pending_slips: slip?._count ?? 0, pending_slips_minor: (slip?._sum.amountMinor ?? 0n).toString(),
          paid_in_count: paid?._count ?? 0, paid_in_minor: (paid?._sum.amountMinor ?? 0n).toString(),
          ties: st.ties,
        };
      })));
    }
    return { as_of: colomboDate(), shops };
  }

  /**
   * Every real shop's bank accounts with the FULL account number, plus where
   * the shop stands today — the sheet for paying shops out. The only place a
   * full account number leaves the vault: Super Admin only, after an
   * authenticator-verified sign-in, never cached, and every download is
   * written to the audit log (owner's decision, 2026-12-14).
   */
  @Get('finance/bank-details/csv')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async bankDetailsCsv(@CurrentUser() p: Principal) {
    if (!isSuperAdmin(p)) {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_ONLY', message: 'Only a Super Admin can download full bank account numbers' });
    }
    if (!p.mfa?.verified) {
      throw new ForbiddenException({ code: 'MFA_REQUIRED', message: 'Sign in with your authenticator code to download bank details' });
    }
    const accounts = await this.prisma.sellerBankAccount.findMany({
      where: { seller: { ...REAL_SELLER } },
      select: {
        sellerId: true, bankName: true, branchName: true, holderName: true, accountNoEnc: true, isPrimary: true, verifiedAt: true,
        seller: { select: { businessName: true, ownerName: true, status: true } },
      },
      orderBy: [{ sellerId: 'asc' }, { isPrimary: 'desc' }, { id: 'asc' }],
    });

    // Today's balance per shop, a few statement builds at a time.
    const ids = [...new Set(accounts.map((a) => a.sellerId))];
    const balance = new Map<number, bigint | null>();
    for (let i = 0; i < ids.length; i += 8) {
      await Promise.all(ids.slice(i, i + 8).map(async (id) => {
        try { balance.set(id, (await this.accountStatements.build(id)).closingMinor); } catch { balance.set(id, null); }
      }));
    }

    const rows: BankExportRow[] = accounts.map((a) => {
      let accountNo: string;
      try { accountNo = decryptSecret(a.accountNoEnc); } catch { accountNo = '(could not be read)'; }
      return {
        sellerId: a.sellerId, shop: a.seller.businessName, owner: a.seller.ownerName, status: a.seller.status,
        bank: a.bankName, branch: a.branchName, holder: a.holderName, accountNo,
        primary: a.isPrimary, verified: a.verifiedAt != null, payableNowMinor: balance.get(a.sellerId) ?? null,
      };
    });

    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), entityType: 'SellerBankAccount', entityId: 'export',
        action: 'bank_account.exported', newValue: { accounts: rows.length, shops: ids.length }, isSensitive: true,
      },
    });
    return bankDetailsCsv(rows);
  }

  /**
   * Cash in hand — the money LEOEX is actually holding right now, from the
   * PLATFORM_CASH ledger so it always balances. Built as the owner asked
   * (2026-12-14): COD collected + merchant top-ups in, merchant payouts and
   * courier payments out. This is cash actually moved, not what is owed.
   */
  @Get('finance/cash-position')
  @RequirePermission('finance.view')
  async cashPosition() {
    const cash = await this.prisma.ledgerAccount.findFirst({ where: { companyId: 1, code: 'PLATFORM_CASH' }, select: { id: true } });
    if (!cash) return { as_of: colomboDate(), cod_in_minor: '0', merchant_in_minor: '0', other_in_minor: '0', merchant_out_minor: '0', courier_out_minor: '0', other_out_minor: '0', cash_in_hand_minor: '0' };
    const [ins, outs, accounts] = await Promise.all([
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: { debitAccountId: cash.id }, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: { creditAccountId: cash.id }, _sum: { amountMinor: true } }),
      this.prisma.ledgerAccount.findMany({ select: { id: true, code: true } }),
    ]);
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    const tally = (rows: ReadonlyArray<Record<string, unknown> & { _sum: { amountMinor: bigint | null } }>, key: string) => {
      const by: Record<string, bigint> = {};
      for (const r of rows) {
        const code = codeOf.get(r[key] as bigint) ?? 'OTHER';
        by[code] = (by[code] ?? 0n) + (r._sum.amountMinor ?? 0n);
      }
      return by;
    };
    const cIn = tally(ins, 'creditAccountId');
    const cOut = tally(outs, 'debitAccountId');
    // COD booked as cash and later taken back out (a carrier that turned out to
    // have kept it against its bill) nets inside COD, never as "other money out".
    const codIn = (cIn.CARRIER_COD_RECEIVABLE ?? 0n) - (cOut.CARRIER_COD_RECEIVABLE ?? 0n);
    const merchIn = cIn.SELLER_PAYABLE ?? 0n;
    const otherIn = Object.entries(cIn).reduce((a, [k, v]) => a + (k === 'CARRIER_COD_RECEIVABLE' || k === 'SELLER_PAYABLE' ? 0n : v), 0n);
    const merchOut = cOut.SELLER_PAYABLE ?? 0n;
    const courierOut = cOut.CARRIER_PAYABLE ?? 0n;
    const otherOut = Object.entries(cOut).reduce((a, [k, v]) => a + (k === 'SELLER_PAYABLE' || k === 'CARRIER_PAYABLE' || k === 'CARRIER_COD_RECEIVABLE' ? 0n : v), 0n);
    const inHand = codIn + merchIn + otherIn - merchOut - courierOut - otherOut;
    // What LEOEX still owes each delivery company: its open bill
    // (CARRIER_PAYABLE credits - debits). A company that keeps its charge out
    // of the COD it collects (remitsNetOfFreight, e.g. DEX) settles that bill
    // with our COD: COD it already kept is netted in the ledger (payable debit
    // against the receivable), and COD it still holds (the receivable balance)
    // comes off what we owe it. Below zero means the company owes us.
    const courierAccts = await this.prisma.ledgerAccount.findMany({
      where: { companyId: 1, ownerType: 'COURIER', code: { in: ['CARRIER_PAYABLE', 'CARRIER_COD_RECEIVABLE'] } },
      select: { id: true, code: true, ownerId: true },
    });
    const ids = courierAccts.map((a) => a.id);
    const [cr, dr, couriers] = await Promise.all([
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: { creditAccountId: { in: ids } }, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: { debitAccountId: { in: ids } }, _sum: { amountMinor: true } }),
      this.prisma.courier.findMany({ select: { id: true, name: true, remitsNetOfFreight: true } }),
    ]);
    const crOf = new Map(cr.map((r) => [r.creditAccountId, r._sum.amountMinor ?? 0n]));
    const drOf = new Map(dr.map((r) => [r.debitAccountId, r._sum.amountMinor ?? 0n]));
    const courierLines = couriers.map((c) => {
      const pay = courierAccts.find((a) => a.code === 'CARRIER_PAYABLE' && a.ownerId === BigInt(c.id));
      const rec = courierAccts.find((a) => a.code === 'CARRIER_COD_RECEIVABLE' && a.ownerId === BigInt(c.id));
      const charges = pay ? (crOf.get(pay.id) ?? 0n) - (drOf.get(pay.id) ?? 0n) : 0n;
      const codKept = c.remitsNetOfFreight && rec ? (drOf.get(rec.id) ?? 0n) - (crOf.get(rec.id) ?? 0n) : 0n;
      return { id: c.id, name: c.name, net_of_freight: c.remitsNetOfFreight, charges_minor: charges, cod_kept_minor: codKept, owed_minor: charges - codKept };
    }).filter((l) => l.charges_minor !== 0n || l.cod_kept_minor !== 0n);
    const courierOwed = courierLines.reduce((a, l) => a + (l.owed_minor > 0n ? l.owed_minor : 0n), 0n);
    const courierOwesUs = courierLines.reduce((a, l) => a + (l.owed_minor < 0n ? -l.owed_minor : 0n), 0n);

    // Where the shops stand today (each shop's SELLER_PAYABLE balance = its
    // statement closing). Below zero: the shop has not paid LEOEX yet - we
    // already paid the courier for its parcels. Above zero: a payout still due.
    const realSellers = await this.prisma.seller.findMany({ where: REAL_SELLER, select: { id: true } });
    const shopAccts = await this.prisma.ledgerAccount.findMany({
      where: { companyId: 1, code: 'SELLER_PAYABLE', ownerType: 'SELLER', ownerId: { in: realSellers.map((x) => BigInt(x.id)) } },
      select: { id: true },
    });
    const shopIds = shopAccts.map((a) => a.id);
    const [sCr, sDr] = await Promise.all([
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: { creditAccountId: { in: shopIds } }, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: { debitAccountId: { in: shopIds } }, _sum: { amountMinor: true } }),
    ]);
    const shopBal = new Map<bigint, bigint>();
    for (const r of sCr) shopBal.set(r.creditAccountId, (shopBal.get(r.creditAccountId) ?? 0n) + (r._sum.amountMinor ?? 0n));
    for (const r of sDr) shopBal.set(r.debitAccountId, (shopBal.get(r.debitAccountId) ?? 0n) - (r._sum.amountMinor ?? 0n));
    let shopsOwe = 0n, shopsOweN = 0, shopsOwed = 0n, shopsOwedN = 0;
    for (const v of shopBal.values()) {
      if (v < 0n) { shopsOwe -= v; shopsOweN++; } else if (v > 0n) { shopsOwed += v; shopsOwedN++; }
    }
    return {
      as_of: colomboDate(),
      cod_in_minor: codIn.toString(), merchant_in_minor: merchIn.toString(), other_in_minor: otherIn.toString(),
      merchant_out_minor: merchOut.toString(), courier_out_minor: courierOut.toString(), other_out_minor: otherOut.toString(),
      courier_owed_minor: courierOwed.toString(),
      courier_owes_us_minor: courierOwesUs.toString(),
      courier_lines: courierLines.map((l) => ({
        id: l.id, name: l.name, net_of_freight: l.net_of_freight,
        charges_minor: l.charges_minor.toString(), cod_kept_minor: l.cod_kept_minor.toString(), owed_minor: l.owed_minor.toString(),
      })),
      cash_in_hand_minor: inHand.toString(),
      shops_owe_minor: shopsOwe.toString(), shops_owe_count: shopsOweN,
      shops_owed_minor: shopsOwed.toString(), shops_owed_count: shopsOwedN,
    };
  }

  /** One shop's orders, order by order — the per-order statement. */
  @Get('sellers/:id/orders-statement')
  @RequirePermission('finance.view')
  async sellerOrders(@Param('id') id: string, @Query() q: OrderBookQuery) {
    const sellerId = intId(id);
    const [b, s] = await Promise.all([
      this.bookFor(q, sellerId),
      this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { businessName: true } }),
    ]);
    // Admins see the platform columns too; the print and CSV are the shop's copy.
    return { ...b, seller_name: s.businessName };
  }

  @Get('sellers/:id/orders-statement/print')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async sellerOrdersPrint(@Param('id') id: string, @Query() q: OrderBookQuery) {
    const sellerId = intId(id);
    const s = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { businessName: true } });
    return sellerOrdersHtml(await this.bookFor(q, sellerId), { name: s.businessName });
  }

  @Get('sellers/:id/orders-statement/csv')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async sellerOrdersCsv(@Param('id') id: string, @Query() q: OrderBookQuery) {
    return sellerOrdersCsv(await this.bookFor(q, intId(id)));
  }

  /** The same statement the seller sees, so a support call has one document on both ends. */
  @Get('sellers/:id/statement')
  @RequirePermission('finance.view')
  async sellerStatement(@Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return statementView(await this.accountStatements.build(intId(id), parseRange(from, to)));
  }

  @Get('sellers/:id/statement/print')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async sellerStatementPrint(@Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return statementHtml(await this.accountStatements.build(intId(id), parseRange(from, to)));
  }

  /** The seller's own earnings report, for a support call or a review of the account. */
  @Get('sellers/:id/earnings')
  @RequirePermission('finance.view')
  async sellerEarnings(@Param('id') id: string, @Query() q: EarningsQuery) {
    return this.earnings.forSeller(intId(id), earningsWindow(q));
  }

  @Get('sellers/:id/earnings/print')
  @RequirePermission('finance.view')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async sellerEarningsPrint(@Param('id') id: string, @Query() q: EarningsQuery) {
    return earningsHtml(await this.earnings.forSeller(intId(id), earningsWindow(q)));
  }

  /**
   * Every seller's earnings for one window, next to what they owe and are
   * owed right now — who is growing, who costs us in returns, and whose till
   * has our cash in it.
   */
  @Get('finance/seller-earnings')
  @RequirePermission('finance.view')
  async allSellerEarnings(@Query() q: EarningsQuery) {
    return this.earnings.allSellers(earningsWindow(q));
  }

  /**
   * Where the money is, seller by seller.
   *
   * The platform's relationship with a shop runs **both ways** and the old
   * finance screens only showed one of them. When a sender pays the delivery
   * charge across the counter, the shop takes the whole charge in notes: part
   * is their own margin and the rest is ours, sitting in their till until
   * something reclaims it. Meanwhile remitted COD on their delivered parcels
   * is ours to pay out. Either side can be the larger one, so the useful
   * question is not "what do we owe them" but "which way does this account
   * run, and how far".
   *
   * Sorted by who owes the platform most, because that is the money most
   * likely to be quietly lost.
   */
  @Get('finance/seller-money')
  @RequirePermission('finance.view')
  async sellerMoney(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    // Every seller, not a page: the totals at the top and the "who owes us
    // most" order are meaningless over an alphabetical slice. The sweep is
    // bounded and each account is a handful of aggregates.
    const sellers = await this.prisma.seller.findMany({
      // Test shops stay out of the company's money picture (test-sellers.ts).
      where: { ...REAL_SELLER },
      select: {
        id: true, businessName: true, phone: true, status: true, currency: true,
        settlementCycle: true, settlementDay: true, creditLimitMinor: true,
        bankAccounts: { select: { id: true }, take: 1 },
      },
      orderBy: { businessName: 'asc' }, take: 5000,
    });
    const total = sellers.length;

    const rows = await Promise.all(sellers.map(async (s) => {
      const [account, lastPaid, lastCollection, openCod] = await Promise.all([
        this.orders.sellerAccount(s.id, s.currency, s.creditLimitMinor),
        this.prisma.settlement.findFirst({
          where: { sellerId: s.id, status: 'PAID' },
          orderBy: { paidAt: 'desc' },
          select: { paidAt: true, netMinor: true, paymentReference: true },
        }),
        this.prisma.adjustment.findFirst({
          where: { sellerId: s.id, direction: 'CREDIT', reasonCode: SELLER_REMITTANCE },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true, amountMinor: true, note: true },
        }),
        this.prisma.codTransaction.aggregate({
          where: { sellerId: s.id, status: { in: ['PENDING', 'COLLECTED', 'IN_REMITTANCE'] } },
          _sum: { expectedMinor: true }, _count: true,
        }),
      ]);
      const schedule = nextPayout(s.settlementCycle as SettlementCycle, s.settlementDay);

      return {
        seller_id: s.id, seller: s.businessName, phone: s.phone, status: s.status,
        currency: s.currency,
        // Positive: we owe them. Negative: they owe us. Spelled out rather
        // than left for the reader to infer from a label.
        balance_minor: account.balance.minor.toString(),
        direction: account.balance.minor > 0n ? 'WE_OWE' : account.balance.minor < 0n ? 'THEY_OWE' : 'SQUARE',
        // Of a negative balance, the part that is literally cash in their till
        // — net of what they have already paid in, or a shop that settles
        // every week reads as holding every rupee it ever took.
        counter_cash_held_minor: account.counterCash.stillHeld.minor.toString(),
        carry_forward_minor: account.breakdown.carryForward.minor.toString(),
        // Ours, not yet collected from the carrier — not payable to anyone yet.
        cod_in_flight_minor: (openCod._sum.expectedMinor ?? 0n).toString(),
        cod_in_flight_count: openCod._count,
        credit_limit_minor: s.creditLimitMinor.toString(),
        blocked: account.blocked,
        cycle: s.settlementCycle,
        cycle_label: describeCycle(s.settlementCycle as SettlementCycle, s.settlementDay),
        next_payout_on: schedule?.payoutOn ?? null,
        bank_on_file: s.bankAccounts.length > 0,
        last_paid_at: lastPaid?.paidAt ?? null,
        last_paid_minor: lastPaid?.netMinor.toString() ?? null,
        last_paid_reference: lastPaid?.paymentReference ?? null,
        last_collected_at: lastCollection?.createdAt ?? null,
        last_collected_minor: lastCollection?.amountMinor.toString() ?? null,
      };
    }));

    // Who owes us most, first.
    rows.sort((a, b) => (BigInt(a.balance_minor) < BigInt(b.balance_minor) ? -1 : BigInt(a.balance_minor) > BigInt(b.balance_minor) ? 1 : 0));

    const sum = (pick: (r: (typeof rows)[number]) => bigint) => rows.reduce((acc, r) => acc + pick(r), 0n);
    return {
      ...paged(rows.slice(skip, skip + take), total, page, perPage),
      summary: {
        // The two sides never net against each other in reality — one is cash
        // to collect, the other is a transfer to send — so they are reported
        // as two numbers, not one.
        owed_to_sellers_minor: sum((r) => (BigInt(r.balance_minor) > 0n ? BigInt(r.balance_minor) : 0n)).toString(),
        owed_by_sellers_minor: sum((r) => (BigInt(r.balance_minor) < 0n ? -BigInt(r.balance_minor) : 0n)).toString(),
        counter_cash_held_minor: sum((r) => BigInt(r.counter_cash_held_minor)).toString(),
        cod_in_flight_minor: sum((r) => BigInt(r.cod_in_flight_minor)).toString(),
        sellers_owing: rows.filter((r) => r.direction === 'THEY_OWE').length,
        sellers_owed: rows.filter((r) => r.direction === 'WE_OWE').length,
      },
    };
  }

  /**
   * One seller's next payout, parcel by parcel.
   *
   * The answer to "why is this shop getting Rs 8,425" — every parcel with its
   * COD, margin and charges, the adjustments, and the parcels held back with
   * the reason each one was left out. Derived from the same preview the run
   * writes, so the detail can never disagree with the total.
   */
  @Get('sellers/:id/payout-detail')
  @RequirePermission('settlement.read')
  async sellerPayoutDetail(@Param('id') id: string) {
    const { seller, schedule, detail } = await this.statements.detail(intId(id));
    return {
      seller: { id: seller.id, name: seller.businessName, currency: seller.currency },
      schedule: schedule
        ? { payout_on: schedule.payoutOn, from: schedule.from, to: schedule.to,
          label: describeCycle(seller.cycle, seller.settlementDay) }
        : null,
      hold_days: seller.holdDays,
      ...detail,
    };
  }

  /**
   * The payout run: every seller whose scheduled payout has come round, with
   * what it would actually pay.
   *
   * Same calculation as the statement, so nothing here is an estimate.
   */
  @Get('settlements/due')
  @RequirePermission('settlement.read')
  async settlementsDue() {
    const { payoutOn, rows } = await this.statements.due();
    return {
      payout_on: payoutOn,
      data: rows.map((r) => ({
        seller_id: r.seller.id, seller: r.seller.businessName, currency: r.seller.currency,
        cycle: r.seller.cycle,
        cycle_label: describeCycle(r.seller.cycle, r.seller.settlementDay),
        period_from: r.schedule.from, period_to: r.schedule.to, payout_on: r.schedule.payoutOn,
        gross_minor: r.gross.minor.toString(),
        deductions_minor: r.deductions.minor.toString(),
        carry_forward_in_minor: r.carryForwardIn.minor.toString(),
        net_minor: r.net.minor.toString(),
        parcels: r.parcels,
        held: r.held,
        already_run: r.alreadyRun,
        bank_on_file: r.bankOnFile,
      })),
      summary: {
        sellers: rows.length,
        payable_minor: rows.reduce((a, r) => a + (r.net.minor > 0n ? r.net.minor : 0n), 0n).toString(),
        ready: rows.filter((r) => !r.alreadyRun && r.net.minor > 0n && r.bankOnFile).length,
        already_run: rows.filter((r) => r.alreadyRun).length,
        no_bank: rows.filter((r) => !r.bankOnFile && r.net.minor > 0n).length,
        nothing_to_pay: rows.filter((r) => r.net.minor <= 0n).length,
      },
    };
  }

  /**
   * Revenue and profit over time.
   *
   * Derived from frozen charge lines rather than from live rate cards, so the
   * chart reports what was actually charged — not what the same shipments would
   * cost if booked today.
   */
  @Get('finance/revenue')
  @RequirePermission('finance.view')
  async revenue(@Query('range') range?: string) {
    const { from, unit } = rangeOf(range);

    const [lines, billing] = await Promise.all([
      this.prisma.chargeLine.findMany({
        // Parcels booked in the window, each with every one of its lines. A
        // window on the line's own date cut a parcel in half: one booked
        // earlier and reversed or returned inside it showed only the later
        // lines, and was counted as money that never existed.
        where: { shipment: { order: { createdAt: { gte: from }, seller: REAL_SELLER } } },
        select: {
          shipmentId: true, type: true, amountMinor: true, createdAt: true, payer: true, payee: true,
          shipment: { select: { status: true, deliveredAt: true, order: { select: { deliveryPayer: true, createdAt: true } }, returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 } } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      readOutboundLegBilling(this.prisma),
    ]);

    // The Colombo day (or month), not the UTC one: a parcel booked before
    // 05:30 in the morning belongs to that morning, not to yesterday.
    const bucketKey = (d: Date) => colomboDayKey(d).slice(0, unit === 'month' ? 7 : 10);

    // Per parcel, through the order book's own arithmetic (parcelEarnings): a
    // parcel that came back earns only what the return policy bills, not the
    // margin and fees frozen at booking, and one still on the road has earned
    // nothing yet. Bucketed on the day the parcel was booked, as the Finance
    // overview's window is.
    const byParcel = new Map<string, typeof lines>();
    for (const l of lines) {
      const k = l.shipmentId.toString();
      const list = byParcel.get(k); if (list) list.push(l); else byParcel.set(k, [l]);
    }
    const buckets = new Map<string, { revenue: bigint; cost: bigint; seller: bigint; expense: bigint }>();
    let platformRevenue = 0n, courierCost = 0n, sellerMargin = 0n, customerCharge = 0n, platformExpense = 0n;
    let finished = 0, pendingParcels = 0, pendingRevenue = 0n;

    for (const group of byParcel.values()) {
      const sh = group[0]!.shipment;
      const e = parcelEarnings({
        status: sh.status, deliveredAt: sh.deliveredAt, deliveryPayer: sh.order.deliveryPayer,
        carrierAtFault: sh.returns.length > 0, charges: group,
      }, billing);
      if (e.stage === 'ON_THE_WAY') { pendingParcels += 1; pendingRevenue += e.pending; }
      else if (e.stage !== 'CANCELLED') finished += 1;
      const k = bucketKey(sh.order.createdAt);
      const b = buckets.get(k) ?? { revenue: 0n, cost: 0n, seller: 0n, expense: 0n };
      b.revenue += e.revenue; platformRevenue += e.revenue;
      b.cost += e.courierCost + e.expense; courierCost += e.courierCost + e.expense;
      b.expense += e.expense; platformExpense += e.expense;
      b.seller += e.sellerMargin; sellerMargin += e.sellerMargin;
      customerCharge += e.customerCharge;
      buckets.set(k, b);
    }

    // Fill every bucket in the range, so an empty day is a visible zero rather
    // than a missing column that makes the neighbours stretch to fill it.
    for (const day of colomboDays(colomboDayKey(from), colomboDate())) {
      const k = day.slice(0, unit === 'month' ? 7 : 10);
      if (!buckets.has(k)) buckets.set(k, { revenue: 0n, cost: 0n, seller: 0n, expense: 0n });
    }

    const series = [...buckets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => ({
        period: k,
        platform_revenue_minor: v.revenue.toString(),
        courier_cost_minor: v.cost.toString(),
        seller_margin_minor: v.seller.toString(),
        platform_expense_minor: v.expense.toString(),
        // Revenue is already net of pass-through freight (the customer pays
        // it, we pay it on). Only charges no customer covers — a carrier's
        // return leg — come off the top.
        profit_minor: (v.revenue - v.expense).toString(),
      }));

    // What is owed right now comes from the ledger, where every delivery,
    // return, remittance and payout has been posted — not from a filtered
    // sum of COD rows that would disagree with it.
    const balances = await this.ledgerBalances();
    const total = (code: AccountCode) => balances.filter((b) => b.code === code).reduce((acc, b) => acc + b.balanceMinor, 0n);

    return {
      range: range ?? '30d',
      totals: {
        customer_charge_minor: customerCharge.toString(),
        courier_cost_minor: courierCost.toString(),
        platform_revenue_minor: platformRevenue.toString(),
        platform_expense_minor: platformExpense.toString(),
        platform_profit_minor: (platformRevenue - platformExpense).toString(),
        seller_margin_minor: sellerMargin.toString(),
        // The figures above are finished parcels only (delivered, or came
        // back). What the parcels still on the road will add if delivered:
        finished_parcels: String(finished),
        pending_parcels: String(pendingParcels),
        pending_revenue_minor: pendingRevenue.toString(),
        // Gross, not netted: a shop that owes us does not make the payout
        // to another shop any smaller. Seller money shows the same two numbers.
        seller_payable_minor: balances.filter((b) => b.code === 'SELLER_PAYABLE' && b.balanceMinor > 0n).reduce((acc, b) => acc + b.balanceMinor, 0n).toString(),
        seller_receivable_minor: balances.filter((b) => b.code === 'SELLER_PAYABLE' && b.balanceMinor < 0n).reduce((acc, b) => acc - b.balanceMinor, 0n).toString(),
        carrier_payable_minor: total('CARRIER_PAYABLE').toString(),
        outstanding_cod_minor: total('CARRIER_COD_RECEIVABLE').toString(),
        cod_variance_minor: total('COD_VARIANCE').toString(),
      },
      series,
    };
  }

  /** Every ledger account with its balance in the account's natural sign (assets/expenses debit-positive, liabilities/income credit-positive). */
  private async ledgerBalances(opts: { includeTest?: boolean } = {}) {
    // Totals leave out a test shop's postings and its own account. The balance
    // check passes includeTest: it proves every row ties, test rows included.
    const [real, testIds] = opts.includeTest ? [null, new Set<string>()]
      : await Promise.all([realLedgerEntries(this.prisma), testSellerIds(this.prisma)]);
    const [allAccounts, debits, credits] = await Promise.all([
      this.prisma.ledgerAccount.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' } }),
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: real ?? {}, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: real ?? {}, _sum: { amountMinor: true } }),
    ]);
    const accounts = allAccounts.filter((a) => !(a.ownerType === 'SELLER' && testIds.has(String(a.ownerId))));
    const d = new Map(debits.map((x) => [x.debitAccountId.toString(), x._sum.amountMinor ?? 0n]));
    const c = new Map(credits.map((x) => [x.creditAccountId.toString(), x._sum.amountMinor ?? 0n]));
    return accounts.map((a) => {
      const debit = d.get(a.id.toString()) ?? 0n; const credit = c.get(a.id.toString()) ?? 0n;
      const natural = ACCOUNT_TYPES[a.code as AccountCode] === 'ASSET' || ACCOUNT_TYPES[a.code as AccountCode] === 'EXPENSE';
      return { id: a.id.toString(), code: a.code as AccountCode, type: a.type, ownerType: a.ownerType, ownerId: a.ownerId?.toString() ?? null, debitMinor: debit, creditMinor: credit, balanceMinor: natural ? debit - credit : credit - debit };
    });
  }

  // ── Balance check ───────────────────────────────────────────────────────

  /**
   * Does everything balance? Cross-checks the three places money is
   * recorded — frozen charge lines, the double-entry ledger, and settlement
   * / COD rows — and lists every fact that is missing or contradictory.
   * Each finding names the repair; POST …/repair applies them.
   */
  @Get('finance/reconciliation')
  @RequirePermission('finance.view')
  async reconciliation() {
    return this.reconcile(false, null);
  }

  @Post('finance/reconciliation/repair')
  @RequirePermission('admin.manage')
  async repair(@CurrentUser() p: Principal) {
    return this.reconcile(true, BigInt(p.userId));
  }

  private async reconcile(apply: boolean, actor: bigint | null) {
    const balances = await this.ledgerBalances({ includeTest: true });
    const entries = await this.prisma.ledgerEntry.aggregate({ _sum: { amountMinor: true }, _count: true });
    // Trial balance: assets + expenses must equal liabilities + income.
    const debitSide = balances.filter((b) => b.type === 'ASSET' || b.type === 'EXPENSE').reduce((a, b) => a + b.balanceMinor, 0n);
    const creditSide = balances.filter((b) => b.type === 'LIABILITY' || b.type === 'INCOME').reduce((a, b) => a + b.balanceMinor, 0n);
    type Item = { ref: string; detail: string; repaired?: boolean };
    // What stands in the ledger, by natural id. A posting whose latest
    // generation was reversed (a delivery forced back) is *not* posted; a
    // re-post under `id#2` or a corrected return fee under `id-c<ts>` is.
    const allIds = (await this.prisma.ledgerEntry.findMany({ distinct: ['transactionId'], select: { transactionId: true } })).map((e) => e.transactionId);
    const idSet = new Set(allIds);
    const posted = new Set(allIds
      .filter((id) => !id.startsWith('reverse-') && !idSet.has(`reverse-${id}`))
      .map((id) => id.replace(/#\d+$/, '').replace(/-c\d+$/, '')));
    const SCAN = 5000;
    const truncated: Item[] = [];
    const scanned = (label: string, n: number) => { if (n >= SCAN) truncated.push({ ref: label, detail: `only the newest ${SCAN} rows were checked — older ones are not covered by this run` }); };

    const checks: { key: string; label: string; ok: boolean; items: Item[]; repair: string | null; severity: 'error' | 'warning' }[] = [];
    // A warning is a fact worth knowing that no repair can change (history); an error is money out of balance.
    const check = (key: string, label: string, items: Item[], repair: string | null, severity: 'error' | 'warning' = 'error') => checks.push({ key, label, ok: items.length === 0, items, repair, severity });

    check('ledger_trial_balance', 'Ledger debits equal credits',
      debitSide === creditSide ? [] : [{ ref: 'ledger', detail: `assets + expenses ${debitSide} ≠ liabilities + income ${creditSide}` }], null);

    // Delivered parcels must have their delivery posted.
    const delivered = await this.prisma.shipment.findMany({
      where: { status: 'DELIVERED', courierId: { not: null } },
      orderBy: { id: 'desc' }, take: SCAN,
      include: { chargeLines: true, trackingNumber: { select: { number: true } }, order: { select: { sellerId: true } } },
    });
    scanned('delivered parcels', delivered.length);
    const missingDelivery: Item[] = [];
    for (const s of delivered) {
      const key = s.codAmountMinor > 0n ? `cod-collect-${s.id}` : `delivery-${s.id}`;
      if (posted.has(key)) continue;
      const sum = (types: readonly string[]) => sumTypes(s.chargeLines, types);
      const base = { shipmentId: s.id, sellerId: s.order.sellerId, courierId: s.courierId!, courierCost: money(sum(FREIGHT_TYPES), s.currency), platformMargin: money(sum(['PLATFORM_MARGIN']), s.currency), platformFees: money(sum(CUSTOMER_FEE_TYPES), s.currency), postedAt: s.deliveredAt ?? new Date() };
      const item: Item = { ref: s.trackingNumber?.number ?? String(s.id), detail: s.codAmountMinor > 0n ? `COD ${s.codAmountMinor} collected but never posted to the ledger` : 'Prepaid delivery never posted to the ledger' };
      if (apply) {
        try {
          const txn = s.codAmountMinor > 0n
            ? postCodCollection({ ...base, codCollected: money(s.codAmountMinor, s.currency), sellerMargin: money(sum(['SELLER_MARGIN']), s.currency), codFee: money(sum(['COD_FEE']), s.currency) })
            : postPrepaidDelivery(base);
          if (txn.legs.length) { item.repaired = (await this.ledger.persistFresh(this.prisma, txn, actor ?? undefined)) > 0; }
        } catch (e) { item.detail += ` — cannot post: ${(e as Error).message}`; }
      }
      missingDelivery.push(item);
    }
    check('delivered_posted', 'Every delivered parcel is posted to the ledger', missingDelivery, 'Post the delivery from its frozen charge lines');

    // Cancelled before pickup: no charges may stand. "Before pickup" is the
    // cancellation's own test — the parcel never reached PICKED_UP or beyond —
    // not `pickedUpAt`, which most carrier scans never set. Reading the column
    // made every parcel cancelled from AT_HUB look like a pickup-less cancel,
    // and Repair then reversed charges the ledger had rightly posted.
    const cancelled = await this.prisma.shipment.findMany({
      where: { status: 'CANCELLED', pickedUpAt: null },
      orderBy: { id: 'desc' }, take: SCAN,
      include: {
        chargeLines: true, trackingNumber: { select: { number: true } },
        events: { where: { rank: { gte: STATUS_META.PICKED_UP.rank }, internalStatus: { not: 'CANCELLED' } }, select: { id: true }, take: 1 },
      },
    });
    scanned('cancelled parcels', cancelled.length);
    const openCharges: Item[] = [];
    for (const s of cancelled) {
      if (s.events.length > 0 || posted.has(`outbound-${s.id}`)) continue;
      const net = s.chargeLines.reduce((a, l) => a + l.amountMinor, 0n);
      if (net === 0n) continue;
      const item: Item = { ref: s.trackingNumber?.number ?? String(s.id), detail: `cancelled before pickup but ${net} of charges still stand` };
      if (apply) { await this.prisma.$transaction((tx) => reverseChargeLines(tx, s.id, 'Cancelled before pickup')); item.repaired = true; }
      openCharges.push(item);
    }
    check('cancelled_no_charges', 'Parcels cancelled before pickup carry no charges', openCharges, 'Write reversal lines');

    // The other way round: a parcel that was cancelled (charges reversed) and
    // then moved again — the carrier carried it anyway, and somebody set a
    // status on it. It is being delivered and billed to us by the carrier, but
    // nothing stands against the seller, so the shop keeps the whole delivery
    // charge and the parcel never reaches a statement.
    const revived = await this.prisma.shipment.findMany({
      where: { status: { not: 'CANCELLED' }, chargeLines: { some: { isReversal: true } } },
      orderBy: { id: 'desc' }, take: SCAN,
      include: { chargeLines: { select: { amountMinor: true } }, trackingNumber: { select: { number: true } }, order: { select: { id: true, status: true } } },
    });
    scanned('reopened parcels', revived.length);
    const unbilled: Item[] = [];
    for (const s of revived) {
      const net = s.chargeLines.reduce((a, l) => a + l.amountMinor, 0n);
      if (net !== 0n) continue;
      const item: Item = { ref: s.trackingNumber?.number ?? String(s.id), detail: `was cancelled, then moved on to ${s.status.toLowerCase().replace(/_/g, ' ')} — its charges are still reversed, so nobody is billed for it` };
      if (apply) {
        await this.prisma.$transaction(async (tx) => {
          // Exactly what reopening a cancelled parcel from its own page does.
          await reinstateChargeLines(tx, s.id, 'Parcel moved after it was cancelled');
          if (s.order.status === 'CANCELLED') await tx.order.update({ where: { id: s.order.id }, data: { status: 'CONFIRMED', cancelledAt: null } });
          await this.ledger.reverseLatest(tx, `outbound-${s.id}`, 'cancelled parcel reopened', actor ?? undefined);
          await tx.codTransaction.updateMany({ where: { shipmentId: s.id, status: 'FAILED' }, data: { status: 'PENDING' } });
        });
        item.repaired = true;
      }
      unbilled.push(item);
    }
    check('moving_parcels_are_billed', 'No parcel is moving with its charges cancelled', unbilled, 'Put the cancelled charges back and reopen the order');

    // Paid settlements must have left the ledger.
    const paid = await this.prisma.settlement.findMany({ where: { status: 'PAID', netMinor: { gt: 0n } } });
    const missingPayout: Item[] = [];
    for (const s of paid) {
      if (posted.has(`settlement-${s.id}`)) continue;
      const item: Item = { ref: `settlement #${s.id}`, detail: `paid ${s.netMinor} to seller ${s.sellerId} but not posted` };
      if (apply) { item.repaired = (await this.ledger.persistFresh(this.prisma, postSettlementPayout({ settlementId: s.id, sellerId: s.sellerId, net: money(s.netMinor, s.currency), postedAt: s.paidAt ?? new Date() }), actor ?? undefined)) > 0; }
      missingPayout.push(item);
    }
    check('settlements_posted', 'Every paid settlement is posted to the ledger', missingPayout, 'Post the payout');

    // Accepted returns: fee and carrier charge posted.
    const returns = await this.prisma.returnRequest.findMany({
      where: { status: { in: ['ACCEPTED', 'RECEIVED'] } },
      include: { shipment: { include: { chargeLines: true, trackingNumber: { select: { number: true } }, order: { select: { sellerId: true } } } } },
    });
    const missingReturn: Item[] = [];
    for (const r of returns) {
      const fee = r.feeWaived ? 0n : r.feeChargedMinor;
      const carrier = sumTypes(r.shipment.chargeLines, ['COURIER_RETURN_COST']);
      if ((fee <= 0n && carrier <= 0n) || posted.has(`return-fee-${r.shipmentId}`)) continue;
      const item: Item = { ref: r.shipment.trackingNumber?.number ?? String(r.shipmentId), detail: `return accepted (fee ${fee}, carrier ${carrier}) but not posted` };
      if (apply) { item.repaired = (await this.ledger.persistFresh(this.prisma, postReturnFee({ shipmentId: r.shipmentId, sellerId: r.shipment.order.sellerId, courierId: r.shipment.courierId, fee: money(fee, r.shipment.currency), courierCost: money(carrier, r.shipment.currency), postedAt: r.acceptedAt ?? new Date() }), actor ?? undefined)) > 0; }
      missingReturn.push(item);
    }
    check('returns_posted', 'Every accepted return is posted to the ledger', missingReturn, 'Post the return fee and carrier charge');

    // COD rows still "pending" on parcels that can never be delivered.
    const staleCod = await this.prisma.codTransaction.findMany({
      where: { status: 'PENDING', shipment: { status: { in: ['RETURNED', 'FAILED', 'CANCELLED'] } } },
      include: { shipment: { select: { status: true, trackingNumber: { select: { number: true } } } } },
    });
    const stale: Item[] = [];
    for (const c of staleCod) {
      const item: Item = { ref: c.shipment.trackingNumber?.number ?? String(c.shipmentId), detail: `COD still pending on a ${c.shipment.status.toLowerCase()} parcel` };
      if (apply) { await this.prisma.codTransaction.update({ where: { id: c.id }, data: { status: c.shipment.status === 'RETURNED' ? 'RETURNED' : 'FAILED' } }); item.repaired = true; }
      stale.push(item);
    }
    check('cod_closed', 'No COD expectation is left open on a returned, failed or cancelled parcel', stale, 'Close the COD row');

    // When the recipient pays the delivery, the rider must collect goods plus
    // the delivery charge — otherwise the seller is billed for a delivery
    // nobody paid. The `deliveryPayer` column was added on 2026-09-05 with a
    // RECIPIENT default, which mislabelled every older prepaid parcel; those
    // are relabelled SENDER (what the old arithmetic actually did), and
    // anything newer is listed for the ops desk to fix with the carrier.
    const PAYER_MIGRATION = new Date('2026-09-05T16:00:00Z');
    const recipientPays = await this.prisma.shipment.findMany({
      where: { status: { notIn: ['CANCELLED'] }, order: { deliveryPayer: 'RECIPIENT' } },
      orderBy: { id: 'desc' }, take: SCAN,
      include: { chargeLines: true, trackingNumber: { select: { number: true } }, order: { select: { id: true, codAmountMinor: true, createdAt: true } } },
    });
    scanned('recipient-pays parcels', recipientPays.length);
    const under: Item[] = [];
    for (const s of recipientPays) {
      const charge = sumTypes(s.chargeLines, CUSTOMER_CHARGE_TYPES);
      if (charge <= 0n || s.codAmountMinor >= s.order.codAmountMinor + charge) continue;
      // Only a prepaid parcel (no goods, nothing collected) is relabelled: the
      // old arithmetic collected nothing at the door for those, so the sender
      // must have paid at the counter. A parcel that collected the goods but
      // not the delivery is a shortfall the seller bears, and stays a warning.
      const legacy = s.order.createdAt < PAYER_MIGRATION && s.order.codAmountMinor === 0n && s.codAmountMinor === 0n;
      const item: Item = {
        ref: s.trackingNumber?.number ?? String(s.id),
        detail: legacy
          ? `booked before the payer field existed: prepaid parcel that collects nothing at the door, so the sender paid the ${charge} delivery — relabel as sender-paid`
          : `recipient pays, but the rider collects ${s.codAmountMinor} for goods ${s.order.codAmountMinor} + delivery ${charge} — the seller bears the ${s.order.codAmountMinor + charge - s.codAmountMinor} shortfall unless the COD is corrected with the carrier`,
      };
      if (apply && legacy) {
        await this.prisma.order.update({ where: { id: s.order.id }, data: { deliveryPayer: 'SENDER' } });
        item.repaired = true;
      }
      under.push(item);
    }
    check('recipient_pays_collected', 'Recipient-pays parcels collect goods plus the delivery charge', under, 'Relabel pre-migration parcels as sender-paid', 'warning');

    // A delivered parcel and a delivery timestamp must agree: every money
    // formula reads `deliveredAt` as the fact of delivery, and a parcel
    // forced back out of DELIVERED that kept its timestamp is counted as
    // delivered by the books while the timeline says it is still moving.
    const flagMismatch = await this.prisma.shipment.findMany({
      where: { OR: [{ deliveredAt: { not: null }, status: { not: 'DELIVERED' } }, { deliveredAt: null, status: 'DELIVERED' }] },
      select: { id: true, status: true, deliveredAt: true, trackingNumber: { select: { number: true } }, codTransaction: { select: { status: true, collectedMinor: true } } },
      take: SCAN,
    });
    check('delivered_flag_consistent', 'Delivery timestamps agree with parcel status', flagMismatch.map((s) => ({
      ref: s.trackingNumber?.number ?? String(s.id),
      detail: s.deliveredAt
        ? `status is ${s.status.toLowerCase()} but it was marked delivered on ${s.deliveredAt.toISOString().slice(0, 10)}${s.codTransaction ? ` and its COD is ${s.codTransaction.status.toLowerCase()} (${s.codTransaction.collectedMinor})` : ''} — decide which is true: force it back to delivered, or force it to returned/failed so the collection is reversed`
        : 'status is delivered but no delivery time was recorded',
    })), null);

    // ── The identity that makes the finance workflows provable ────────────
    //
    // Two numbers describe what a seller's account is worth and they are
    // *supposed* to differ:
    //
    //   ledger SELLER_PAYABLE — what is realised. Posted when a parcel is
    //                           actually delivered.
    //   derived balance       — what the credit limit reads. Also charges the
    //                           delivery on parcels still in transit, because
    //                           a failed delivery leaves that owed.
    //
    // The difference between them must be exactly the exposure on undelivered
    // parcels. When it is, the books and the screens are two views of one
    // truth; when it is not, one of them has drifted and a seller is about to
    // be paid or blocked on a number nobody can defend.
    const sellers = await this.prisma.seller.findMany({
      where: { deletedAt: null }, select: { id: true, businessName: true, currency: true, creditLimitMinor: true },
    });
    // Approved adjustments — cash a shop handed in above all — used to change
    // the seller's balance without ever reaching the ledger, so PLATFORM_CASH
    // was short by every collection and the seller tie below failed by the
    // same amount. Posted first so the tie is checked against a complete book.
    const approvedAdjustments = await this.prisma.adjustment.findMany({
      where: { approvedBy: { not: null } }, orderBy: { id: 'desc' }, take: SCAN,
      include: { seller: { select: { businessName: true } } },
    });
    scanned('approved adjustments', approvedAdjustments.length);
    const unpostedAdjustments: Item[] = [];
    for (const a of approvedAdjustments) {
      if (posted.has(`adjustment-${a.id}`)) continue;
      const item: Item = {
        ref: `${a.seller.businessName} · #${a.id}`,
        detail: `${a.direction.toLowerCase()} ${a.amountMinor} (${a.reasonCode}) is on the seller's balance but not in the ledger`,
      };
      if (apply) {
        try { item.repaired = (await this.ledger.persistFresh(this.prisma, adjustmentPosting(a), actor ?? undefined)) > 0; }
        catch (e) { item.detail += ` — cannot post: ${(e as Error).message}`; }
      }
      unpostedAdjustments.push(item);
    }
    check('adjustments_posted', 'Every approved adjustment and recorded cash is posted to the ledger', unpostedAdjustments, 'Post the adjustment');
    // A repair just moved SELLER_PAYABLE; the tie must read the book as it now stands.
    if (apply && unpostedAdjustments.some((x) => x.repaired)) {
      const fresh = await this.ledgerBalances({ includeTest: true });
      balances.splice(0, balances.length, ...fresh);
    }

    const payableByOwner = new Map<string, bigint>();
    for (const b of balances) {
      if (b.code === 'SELLER_PAYABLE' && b.ownerId) payableByOwner.set(b.ownerId, b.balanceMinor);
    }

    const drifted: Item[] = [];
    for (const seller of sellers) {
      const [account, undelivered] = await Promise.all([
        this.orders.sellerAccount(seller.id, seller.currency, seller.creditLimitMinor),
        // Still in flight — not delivered, not given up on. A returned or
        // failed parcel is *posted* now (see the outbound-leg recipe), so
        // counting it here as well would subtract it twice.
        this.prisma.shipment.findMany({
          where: {
            order: { sellerId: seller.id },
            deliveredAt: null,
            status: { notIn: ['CANCELLED', 'RETURNED', 'FAILED'] },
            settlementItems: { none: { settlement: { status: { not: 'FAILED' } } } },
          },
          select: { chargeLines: { select: { type: true, amountMinor: true } } },
        }),
      ]);
      // The balance credits the seller's own margin straight back on every
      // open parcel — it was never ours — so the exposure on an in-flight
      // parcel is the charge *net of that margin*. Counting the gross charge
      // here reported every seller with margin as "out by" exactly their
      // margin on undelivered parcels: three false alarms on a book that
      // balanced.
      const exposure = undelivered.reduce(
        (acc, s) => acc
          + sumTypes(s.chargeLines, CUSTOMER_CHARGE_TYPES)
          + sumTypes(s.chargeLines, ['COD_FEE', 'RETURN_FEE'])
          - sumTypes(s.chargeLines, ['SELLER_MARGIN']),
        0n,
      );
      const ledgerPayable = payableByOwner.get(String(seller.id)) ?? 0n;
      const expected = ledgerPayable - exposure;
      const gap = account.balance.minor - expected;
      if (gap !== 0n) {
        drifted.push({
          ref: seller.businessName,
          detail: `balance ${account.balance.minor} ≠ ledger payable ${ledgerPayable} − undelivered exposure ${exposure} (out by ${gap})`,
        });
      }
    }
    check('seller_balance_ties_to_ledger',
      'Every seller balance equals the ledger payable less the exposure on undelivered parcels',
      drifted, null);

    // ── The carrier side ─────────────────────────────────────────────────
    //
    // Everything above asks whether the sellers' half of the book is true.
    // The other half — what we owe the companies that actually carry the
    // parcels — had no checks at all, which is how a payable that nothing
    // ever debited went unnoticed while it grew.

    // A parcel that went out and came back still cost freight, and the carrier
    // bills us for it whether or not it was delivered. Unposted, it is a real
    // bill sitting outside the books.
    const closedUndelivered = await this.prisma.shipment.findMany({
      where: { status: { in: ['RETURNED', 'FAILED', 'CANCELLED'] }, deliveredAt: null, courierId: { not: null } },
      orderBy: { id: 'desc' }, take: SCAN,
      include: { chargeLines: true, trackingNumber: { select: { number: true } }, order: { select: { sellerId: true } } },
    });
    scanned('returned, failed and cancelled parcels', closedUndelivered.length);
    const billing = await readOutboundLegBilling(this.prisma);
    const missingOutbound: Item[] = [];
    for (const s of closedUndelivered) {
      if (posted.has(`outbound-${s.id}`)) continue;
      const freight = sumTypes(s.chargeLines, FREIGHT_TYPES);
      if (freight <= 0n) continue;
      const item: Item = {
        ref: s.trackingNumber?.number ?? String(s.id),
        detail: `${s.status.toLowerCase()} parcel: ${freight} of outbound freight never posted, so the carrier's bill is not in the books`,
      };
      if (apply) {
        try {
          item.repaired = (await this.ledger.persistFresh(this.prisma, postUndeliveredLeg({
            shipmentId: s.id, sellerId: s.order.sellerId, courierId: s.courierId!,
            courierCost: money(freight, s.currency),
            platformMargin: money(sumTypes(s.chargeLines, ['PLATFORM_MARGIN']), s.currency),
            platformFees: money(sumTypes(s.chargeLines, CUSTOMER_FEE_TYPES), s.currency),
            billing, postedAt: s.lastEventAt ?? s.updatedAt,
          }), actor ?? undefined)) > 0;
        } catch (e) { item.detail += ` — cannot post: ${(e as Error).message}`; }
      }
      missingOutbound.push(item);
    }
    check('undelivered_freight_posted',
      'Freight on returned, failed and cancelled-after-pickup parcels is posted to the carrier',
      missingOutbound, `Post the outbound leg (billing: ${billing.toLowerCase().replace(/_/g, ' ')})`);

    // Every recorded payment to a carrier must have moved the ledger, or the
    // payable still shows money we have already sent.
    const carrierPayments = await this.prisma.carrierPayment.findMany({
      select: { id: true, reference: true, amountMinor: true, courier: { select: { name: true } } },
    });
    const unpostedPayments: Item[] = carrierPayments
      .filter((cp) => !posted.has(`carrier-payment-${cp.id}`))
      .map((cp) => ({ ref: `${cp.courier.name} ${cp.reference}`, detail: `${cp.amountMinor} paid but never posted, so we still appear to owe it` }));
    check('carrier_payments_posted', 'Every payment to a delivery company is posted to the ledger', unpostedPayments, null);

    // A liability that has gone negative means we have paid a carrier more
    // than we ever owed them — an over-payment, a double payment, or freight
    // booked twice. It reads as a credit and is easy to miss on a screen that
    // only shows totals.
    const overpaid: Item[] = balances
      .filter((b) => b.code === 'CARRIER_PAYABLE' && b.balanceMinor < 0n)
      .map((b) => ({ ref: `carrier ${b.ownerId ?? '—'}`, detail: `payable is ${b.balanceMinor} — we have paid out more than was ever owed` }));
    check('carrier_payable_not_negative', 'No delivery company has been paid more than we owed it', overpaid, null);

    // The mirror image: an asset gone negative means more COD was netted off
    // or written off than the carrier ever collected.
    const overNetted: Item[] = balances
      .filter((b) => b.code === 'CARRIER_COD_RECEIVABLE' && b.balanceMinor < 0n)
      .map((b) => ({ ref: `carrier ${b.ownerId ?? '—'}`, detail: `COD receivable is ${b.balanceMinor} — more was netted off or written off than was collected` }));
    check('carrier_cod_receivable_not_negative', 'No delivery company is credited for more COD than it collected', overNetted, null);

    check('scan_complete', 'Every parcel was covered by this run', truncated, null, 'warning');

    // Cash a carrier collected on our behalf and has not handed over. Not an
    // error — it is the ageing that matters — but a warning worth carrying on
    // the same page as everything else that is open.
    const stuckCod = await this.prisma.codTransaction.groupBy({
      by: ['courierId'],
      where: { status: { in: ['COLLECTED', 'IN_REMITTANCE'] }, collectedAt: { lt: new Date(Date.now() - 14 * DAY) } },
      _sum: { collectedMinor: true }, _count: true,
    });
    const courierNames = new Map((await this.prisma.courier.findMany({ select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const aged: Item[] = stuckCod.map((g) => ({
      ref: courierNames.get(g.courierId) ?? `carrier ${g.courierId}`,
      detail: `${g._sum.collectedMinor ?? 0n} across ${g._count} parcel(s) collected over 14 days ago and still not remitted`,
    }));
    check('carrier_cod_not_aged', 'No delivery company is sitting on COD older than 14 days', aged, null, 'warning');

    return {
      balanced: checks.every((c) => c.ok || c.severity === 'warning'),
      warnings: checks.filter((c) => !c.ok && c.severity === 'warning').length,
      checked_at: new Date(),
      ledger: { entries: entries._count, debit_side_minor: debitSide.toString(), credit_side_minor: creditSide.toString() },
      balances: balances.map((b) => ({ code: b.code, type: b.type, owner_type: b.ownerType, owner_id: b.ownerId, debit_minor: b.debitMinor.toString(), credit_minor: b.creditMinor.toString(), balance_minor: b.balanceMinor.toString() })),
      checks: checks.map((c) => ({ ...c, count: c.items.length })),
      applied: apply,
    };
  }

  // ── COD ─────────────────────────────────────────────────────────────────

  @Get('cod')
  @RequirePermission('cod.read')
  async cod(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.courier_id) where.courierId = Number(query.courier_id);
    if (query.seller_id) where.sellerId = Number(query.seller_id);
    if (realOnly(query)) Object.assign(where, REAL_COD);
    const days = dayRange(query); // booking date of the COD parcel
    if (days) where.createdAt = days;

    const [rows, total, summary, ageing] = await Promise.all([
      this.prisma.codTransaction.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          courier: { select: { name: true } },
          shipment: {
            select: {
              trackingNumber: { select: { number: true } },
              order: { select: { seller: { select: { businessName: true } } } },
            },
          },
        },
      }),
      this.prisma.codTransaction.count({ where }),
      // The list shows every row; the totals leave test shops out.
      this.prisma.codTransaction.groupBy({
        by: ['status'], where: REAL_COD, _sum: { expectedMinor: true, collectedMinor: true }, _count: true,
      }),
      this.prisma.codTransaction.findMany({
        where: { status: { in: ['COLLECTED', 'IN_REMITTANCE'] }, collectedAt: { not: null }, ...REAL_COD },
        select: { courierId: true, collectedMinor: true, collectedAt: true },
      }),
    ]);

    // Ageing buckets: the number that decides whether a carrier failure is
    // survivable is not the total, it is how long the money has been sitting.
    const now = Date.now();
    const bands = { '0-3': 0n, '4-7': 0n, '8-14': 0n, '15+': 0n };
    for (const t of ageing) {
      const days = Math.floor((now - t.collectedAt!.getTime()) / DAY);
      const key = days <= 3 ? '0-3' : days <= 7 ? '4-7' : days <= 14 ? '8-14' : '15+';
      bands[key as keyof typeof bands] += t.collectedMinor;
    }

    return {
      ...paged(rows.map((c) => ({
        id: c.id.toString(),
        tracking_number: c.shipment.trackingNumber?.number,
        seller: c.shipment.order.seller.businessName,
        courier: c.courier.name, courier_id: String(c.courierId),
        expected_minor: c.expectedMinor.toString(),
        collected_minor: c.collectedMinor.toString(),
        variance_minor: c.varianceMinor.toString(),
        status: c.status, collected_at: c.collectedAt, remitted_at: c.remittedAt, dispute_note: c.disputeNote,
      })), total, page, perPage),
      summary: summary.map((s) => ({
        status: s.status, count: s._count,
        expected_minor: (s._sum.expectedMinor ?? 0n).toString(),
        collected_minor: (s._sum.collectedMinor ?? 0n).toString(),
      })),
      ageing: Object.entries(bands).map(([band, minor]) => ({ band: `${band} days`, amount_minor: minor.toString() })),
    };
  }

  // ── Settlements ─────────────────────────────────────────────────────────

  @Get('settlements')
  @RequirePermission('settlement.read')
  async settlements(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;

    const [rows, total, summary] = await Promise.all([
      this.prisma.settlement.findMany({
        where, skip, take, orderBy: { periodTo: 'desc' },
        include: { seller: { select: { id: true, businessName: true } }, _count: { select: { items: true } } },
      }),
      this.prisma.settlement.count({ where }),
      this.prisma.settlement.groupBy({ by: ['status'], where: REAL_SELLER_ROW, _sum: { netMinor: true }, _count: true }),
    ]);
    return {
      ...paged(rows.map((s) => ({
        id: s.id.toString(), seller: s.seller.businessName, seller_id: s.seller.id,
        cycle: s.cycle, period_from: s.periodFrom, period_to: s.periodTo,
        gross_minor: s.grossMinor.toString(), deductions_minor: s.deductionsMinor.toString(),
        adjustments_minor: s.adjustmentsMinor.toString(), net_minor: s.netMinor.toString(),
        items: s._count.items, status: s.status,
        approved_at: s.approvedAt, paid_at: s.paidAt, payment_reference: s.paymentReference,
      })), total, page, perPage),
      summary: summary.map((s) => ({
        status: s.status, count: s._count, net_minor: (s._sum.netMinor ?? 0n).toString(),
      })),
    };
  }

  // ── Transactions ────────────────────────────────────────────────────────

  @Get('transactions')
  @RequirePermission('finance.view')
  async transactions(@Query() query: AdminListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where: Record<string, unknown> = {};
    if (query.type) where.sourceType = query.type;
    const term = searchTerm(query.q);
    if (term) where.transactionId = { contains: term, mode: 'insensitive' };

    const [rows, total, types] = await Promise.all([
      this.prisma.ledgerEntry.findMany({
        where, skip, take, orderBy: { postedAt: 'desc' },
        include: {
          debitAccount: { select: { code: true, ownerType: true, ownerId: true } },
          creditAccount: { select: { code: true, ownerType: true, ownerId: true } },
        },
      }),
      this.prisma.ledgerEntry.count({ where }),
      this.prisma.ledgerEntry.groupBy({ by: ['sourceType'], _count: true }),
    ]);
    return {
      ...paged(rows.map((e) => ({
        id: e.id.toString(), transaction_id: e.transactionId,
        type: e.sourceType, source_id: e.sourceId?.toString() ?? null,
        debit: e.debitAccount.code, credit: e.creditAccount.code,
        amount_minor: e.amountMinor.toString(), currency: e.currency,
        memo: e.memo, posted_at: e.postedAt,
      })), total, page, perPage),
      types: types.map((t) => ({ type: t.sourceType, count: t._count })),
    };
  }

  /**
   * Refunds and reversals.
   *
   * Corrections in this platform are compensating entries, never edits — so a
   * "refund" is a reversing transaction, and this is a filtered view of the
   * same ledger rather than a separate table that could disagree with it.
   */
  @Get('refunds')
  @RequirePermission('finance.view')
  async refunds(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const where = { transactionId: { startsWith: 'reverse-' } };
    const [rows, total] = await Promise.all([
      this.prisma.ledgerEntry.findMany({
        where, skip, take, orderBy: { postedAt: 'desc' },
        include: { debitAccount: { select: { code: true } }, creditAccount: { select: { code: true } } },
      }),
      this.prisma.ledgerEntry.count({ where }),
    ]);
    return paged(rows.map((e) => ({
      id: e.id.toString(), transaction_id: e.transactionId,
      reverses: e.transactionId.replace('reverse-', ''),
      type: e.sourceType, amount_minor: e.amountMinor.toString(),
      debit: e.debitAccount.code, credit: e.creditAccount.code,
      memo: e.memo, posted_at: e.postedAt,
    })), total, page, perPage);
  }

  @Get('adjustments')
  @RequirePermission('finance.view')
  async adjustments(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const [rows, total] = await Promise.all([
      this.prisma.adjustment.findMany({
        skip, take, orderBy: { createdAt: 'desc' },
        include: { seller: { select: { businessName: true } } },
      }),
      this.prisma.adjustment.count(),
    ]);
    return paged(rows.map((a) => ({
      id: a.id.toString(), seller: a.seller.businessName,
      amount_minor: a.amountMinor.toString(), direction: a.direction,
      reason_code: a.reasonCode, note: a.note,
      // An unapproved adjustment moves no money. Surfacing that on the row
      // stops it being read as a completed credit.
      approved: a.approvedBy != null, approved_at: a.approvedAt,
      created_at: a.createdAt,
    })), total, page, perPage);
  }
}
