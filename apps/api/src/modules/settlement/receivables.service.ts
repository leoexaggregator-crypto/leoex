import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { AccountStatementService } from './account-statement.js';
import { SELLER_REMITTANCE } from './collections.js';
import { DEFAULT_TERM_DAYS, ageDebt, type Receivable } from './receivables.js';

/** The notification event a payment reminder is recorded under. */
export const REMINDER_EVENT = 'finance.payment_reminder';

/**
 * Reads what each merchant owes and how old it is.
 *
 * Built on the account statement, not beside it: the lines that are aged are
 * the statement's own lines, so the amount a shop is chased for is, to the
 * rupee, the closing balance of the statement it can open in its app.
 */
@Injectable()
export class ReceivablesService {
  constructor(private readonly prisma: PrismaService, private readonly statements: AccountStatementService) {}

  /** Days a charge may stand before it counts as overdue (`finance.paymentTermDays`). */
  async termDays(): Promise<number> {
    const row = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'finance.paymentTermDays' } } });
    const n = Number(row?.value);
    return Number.isInteger(n) && n >= 0 && n <= 90 ? n : DEFAULT_TERM_DAYS;
  }

  async forSeller(sellerId: number, now = new Date(), termDays?: number): Promise<Receivable> {
    const term = termDays ?? await this.termDays();
    const [seller, statement, lastPayment, slips, reminder] = await Promise.all([
      this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { id: true, businessName: true, ownerName: true, phone: true, status: true, currency: true } }),
      this.statements.build(sellerId),
      this.prisma.adjustment.findFirst({
        where: { sellerId, direction: 'CREDIT', reasonCode: SELLER_REMITTANCE, approvedBy: { not: null } },
        orderBy: { createdAt: 'desc' }, select: { createdAt: true, amountMinor: true },
      }),
      this.prisma.sellerTopup.aggregate({ where: { sellerId, status: 'PENDING' }, _sum: { amountMinor: true }, _count: true }),
      this.prisma.notification.findFirst({
        where: { companyId: 1, event: REMINDER_EVENT, channel: 'SMS', payload: { path: ['seller_id'], equals: sellerId } },
        orderBy: { createdAt: 'desc' }, select: { createdAt: true },
      }),
    ]);
    return {
      sellerId: seller.id, sellerName: seller.businessName, ownerName: seller.ownerName, phone: seller.phone,
      status: seller.status, currency: seller.currency,
      balanceMinor: statement.balanceMinor,
      inFlightMinor: statement.inFlightMinor, inFlightParcels: statement.inFlightParcels,
      ageing: ageDebt(statement.lines, now, term),
      lastPayment: lastPayment ? { at: lastPayment.createdAt, amountMinor: lastPayment.amountMinor } : null,
      pendingSlips: { count: slips._count, amountMinor: slips._sum.amountMinor ?? 0n },
      lastReminderAt: reminder?.createdAt ?? null,
      ties: statement.ties,
    };
  }

  /**
   * Every real shop with something payable now, the oldest debt first —
   * the order a collections desk works in. Shops that only carry charges on
   * parcels still moving are not listed: nothing is due from them yet.
   */
  async all(now = new Date()): Promise<Receivable[]> {
    const term = await this.termDays();
    const sellers = await this.prisma.seller.findMany({ where: { ...REAL_SELLER }, select: { id: true }, orderBy: { id: 'asc' }, take: 5000 });
    const rows: Receivable[] = [];
    // A few at a time: each one is a statement build, and a company-wide
    // sweep must not take the connection pool from people booking parcels.
    for (let i = 0; i < sellers.length; i += 8) {
      const batch = await Promise.all(sellers.slice(i, i + 8).map((s) => this.forSeller(s.id, now, term)));
      rows.push(...batch.filter((r) => r.ageing.dueMinor > 0n));
    }
    rows.sort((a, b) => (b.ageing.oldestDays - a.ageing.oldestDays) || (a.ageing.dueMinor > b.ageing.dueMinor ? -1 : 1));
    return rows;
  }
}
