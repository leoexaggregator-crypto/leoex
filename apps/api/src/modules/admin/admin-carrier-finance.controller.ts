import { Prisma } from '@prisma/client';
import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsDateString, IsIn, IsInt, IsOptional, IsPositive, IsString, MaxLength, MinLength } from 'class-validator';
import { money } from '@avc/money';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PageQuery, paged, pageParams } from '../../common/pagination.js';
import { IsMinorAmount, intId, minor } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { postCarrierPayment, type CarrierPaymentMethod } from '../ledger/ledger.js';
import { REAL_COD, REAL_SHIPMENT, realLedgerEntries } from '../../common/test-sellers.js';
import { parcelEarnings } from '../settlement/order-book.js';
import { readOutboundLegBilling } from '../settlement/return-policy.js';
import type { OutboundLegBilling } from '../ledger/ledger.js';
import type { Principal } from '../identity/authorization.js';

const DAY = 86_400_000;
const RANGE_DAYS: Readonly<Record<string, number>> = { '7d': 7, '30d': 30, '3m': 90, '12m': 365 };
const daysOf = (key: string | undefined) => RANGE_DAYS[key ?? '30d'] ?? 30;

const PAYMENT_METHODS = ['BANK_TRANSFER', 'CASH', 'CHEQUE', 'NETTED_OFF_COD', 'WRITE_OFF'] as const;

class CarrierPaymentDto {
  @IsInt() @IsPositive() courierId!: number;
  /** The carrier's own invoice or remittance reference. Unique per carrier. */
  @IsString() @MinLength(1) @MaxLength(80) reference!: string;
  @IsMinorAmount() amountMinor!: string;
  @IsIn(PAYMENT_METHODS) method!: CarrierPaymentMethod;
  @IsDateString() paidAt!: string;
  @IsOptional() @IsDateString() periodFrom?: string;
  @IsOptional() @IsDateString() periodTo?: string;
  @IsOptional() @IsString() @MaxLength(400) note?: string;
}

/** One carrier's position, drawn from the ledger rather than re-derived. */
interface CarrierBalances {
  /** Freight we still owe them. Positive means we owe. */
  readonly payableMinor: bigint;
  /** Our COD they are still holding. Positive means they hold it. */
  readonly codReceivableMinor: bigint;
}

/**
 * What we owe the delivery companies, and what they earn us.
 *
 * The platform is an aggregator: the parcels move on somebody else's vans, and
 * every one of them creates a debt to that company. That half of the book had
 * no home — freight was credited to CARRIER_PAYABLE on every delivery and
 * nothing ever debited it, so the liability only grew, the "carrier
 * settlements" screen was derived from charge lines instead and the two could
 * never agree. This controller is that half: the position, the payment that
 * closes it, and what each partner is actually worth.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminCarrierFinanceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * Ledger balances for every carrier sub-account, in one pass.
   *
   * Both accounts are read the same way a trial balance reads them — sum the
   * debits, sum the credits, take the natural sign — so these numbers are the
   * same numbers the balance check and the revenue page show. Nothing here is
   * re-derived from charge lines, which is precisely what used to let this
   * screen and the books disagree.
   */
  private async carrierBalances(): Promise<Map<number, CarrierBalances>> {
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { companyId: 1, ownerType: 'COURIER', code: { in: ['CARRIER_PAYABLE', 'CARRIER_COD_RECEIVABLE'] } },
      select: { id: true, code: true, ownerId: true },
    });
    if (accounts.length === 0) return new Map();
    const ids = accounts.map((a) => a.id);
    // A test shop's parcels were never carried, so they are not on the carrier's bill.
    const real = (await realLedgerEntries(this.prisma)) ?? {};
    const [debits, credits] = await Promise.all([
      this.prisma.ledgerEntry.groupBy({ by: ['debitAccountId'], where: { debitAccountId: { in: ids }, ...real }, _sum: { amountMinor: true } }),
      this.prisma.ledgerEntry.groupBy({ by: ['creditAccountId'], where: { creditAccountId: { in: ids }, ...real }, _sum: { amountMinor: true } }),
    ]);
    const dr = new Map(debits.map((d) => [d.debitAccountId.toString(), d._sum.amountMinor ?? 0n]));
    const cr = new Map(credits.map((c) => [c.creditAccountId.toString(), c._sum.amountMinor ?? 0n]));

    const out = new Map<number, CarrierBalances>();
    for (const a of accounts) {
      const courierId = Number(a.ownerId ?? 0);
      if (!courierId) continue;
      const debit = dr.get(a.id.toString()) ?? 0n;
      const credit = cr.get(a.id.toString()) ?? 0n;
      const current = out.get(courierId) ?? { payableMinor: 0n, codReceivableMinor: 0n };
      out.set(courierId, a.code === 'CARRIER_PAYABLE'
        // Liability: credits raise it.
        ? { ...current, payableMinor: credit - debit }
        // Asset: debits raise it.
        : { ...current, codReceivableMinor: debit - credit });
    }
    return out;
  }

  /**
   * Every delivery company and where its account stands.
   *
   * Two independent balances, deliberately not netted into one number: what we
   * owe them in freight, and what of ours they are still holding in collected
   * cash. Netting hides the case that actually kills aggregators — a carrier
   * sitting on a large pile of COD while their freight bill is small, which
   * looks comfortable as a single figure and is not.
   */
  @Get('carrier-settlements')
  @RequirePermission('carrier_settlement.read')
  async carrierSettlements() {
    const [couriers, balances] = await Promise.all([
      this.prisma.courier.findMany({
        where: { archivedAt: null },
        select: { id: true, name: true, integrationType: true, isActive: true, remitsNetOfFreight: true, billingDay: true },
        orderBy: { id: 'asc' },
      }),
      this.carrierBalances(),
    ]);

    return Promise.all(couriers.map(async (c) => {
      const b = balances.get(c.id) ?? { payableMinor: 0n, codReceivableMinor: 0n };
      const [shipments, paid, lastPayment, oldestUnremitted] = await Promise.all([
        this.prisma.shipment.count({ where: { courierId: c.id, status: { in: ['DELIVERED', 'RETURNED'] }, ...REAL_SHIPMENT } }),
        this.prisma.carrierPayment.aggregate({ where: { courierId: c.id }, _sum: { amountMinor: true } }),
        this.prisma.carrierPayment.findFirst({ where: { courierId: c.id }, orderBy: { paidAt: 'desc' }, select: { paidAt: true, reference: true, amountMinor: true, method: true } }),
        this.prisma.codTransaction.findFirst({
          where: { courierId: c.id, status: { in: ['COLLECTED', 'IN_REMITTANCE'] }, ...REAL_COD },
          orderBy: { collectedAt: 'asc' }, select: { collectedAt: true },
        }),
      ]);

      const ageDays = oldestUnremitted?.collectedAt
        ? Math.floor((Date.now() - oldestUnremitted.collectedAt.getTime()) / DAY)
        : null;

      return {
        courier_id: c.id, courier: c.name, integration_type: c.integrationType,
        is_active: c.isActive, remits_net_of_freight: c.remitsNetOfFreight, billing_day: c.billingDay,
        shipments,
        freight_owed_minor: b.payableMinor.toString(),
        cod_held_by_carrier_minor: b.codReceivableMinor.toString(),
        paid_to_date_minor: (paid._sum.amountMinor ?? 0n).toString(),
        // Positive: we owe them more than they hold. Negative: they are sitting
        // on more of our cash than we owe — the exposure that matters.
        net_position_minor: (b.payableMinor - b.codReceivableMinor).toString(),
        oldest_unremitted_days: ageDays,
        last_payment: lastPayment ? {
          reference: lastPayment.reference, at: lastPayment.paidAt,
          amount_minor: lastPayment.amountMinor.toString(), method: lastPayment.method,
        } : null,
        status: b.codReceivableMinor > b.payableMinor ? 'CARRIER_HOLDS_SURPLUS'
          : b.payableMinor > 0n ? 'PAYABLE' : 'SETTLED',
      };
    }));
  }

  /**
   * What one delivery company earns us, and what is still open with them.
   *
   * The per-parcel arithmetic is drawn from frozen charge lines, so it reports
   * what was charged rather than what today's rate card would charge; the
   * balances come from the ledger. Both, side by side, are what a rate
   * negotiation actually needs.
   */
  @Get('carriers/:id/statement')
  @RequirePermission('carrier_settlement.read')
  async carrierStatement(@Param('id') id: string, @Query('range') range?: string) {
    const courierId = intId(id, 'id');
    const courier = await this.prisma.courier.findUnique({
      where: { id: courierId },
      select: { id: true, name: true, integrationType: true, isActive: true, environment: true, remitsNetOfFreight: true, billingDay: true },
    });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Delivery company not found' });

    const from = new Date(Date.now() - daysOf(range) * DAY);
    const balances = await this.carrierBalances();
    const b = balances.get(courierId) ?? { payableMinor: 0n, codReceivableMinor: 0n };

    const billing = await readOutboundLegBilling(this.prisma);
    const [lines, shipments, delivered, returned, payments, remittances, unremitted] = await Promise.all([
      this.prisma.chargeLine.findMany({
        // Whole parcels booked in the window, never a parcel cut in half by the date of a later line.
        where: { shipment: { courierId, createdAt: { gte: from }, ...REAL_SHIPMENT } },
        select: { shipmentId: true, type: true, amountMinor: true, payee: true, shipment: { select: { status: true, deliveredAt: true, order: { select: { deliveryPayer: true } }, returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 } } } },
      }),
      this.prisma.shipment.count({ where: { courierId, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: { courierId, status: 'DELIVERED', createdAt: { gte: from }, ...REAL_SHIPMENT } }),
      this.prisma.shipment.count({ where: { courierId, status: { in: ['RETURNED', 'FAILED'] }, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
      this.prisma.carrierPayment.findMany({ where: { courierId }, orderBy: { paidAt: 'desc' }, take: 25 }),
      this.prisma.codRemittance.findMany({ where: { courierId }, orderBy: { receivedAt: 'desc' }, take: 25 }),
      this.prisma.codTransaction.aggregate({
        where: { courierId, status: { in: ['COLLECTED', 'IN_REMITTANCE'] }, ...REAL_COD },
        _sum: { collectedMinor: true }, _count: true,
      }),
    ]);

    const pl = profitOf(lines, billing);

    return {
      courier: {
        id: courier.id, name: courier.name, integration_type: courier.integrationType,
        is_active: courier.isActive, environment: courier.environment,
        remits_net_of_freight: courier.remitsNetOfFreight, billing_day: courier.billingDay,
      },
      range: range ?? '30d',
      volume: { shipments, delivered, returned },
      profit: pl,
      position: {
        freight_owed_minor: b.payableMinor.toString(),
        cod_held_by_carrier_minor: b.codReceivableMinor.toString(),
        net_position_minor: (b.payableMinor - b.codReceivableMinor).toString(),
        unremitted_parcels: unremitted._count,
        unremitted_minor: (unremitted._sum.collectedMinor ?? 0n).toString(),
      },
      payments: payments.map((p) => ({
        id: p.id.toString(), reference: p.reference, amount_minor: p.amountMinor.toString(),
        method: p.method, paid_at: p.paidAt, note: p.note,
        period_from: p.periodFrom, period_to: p.periodTo,
      })),
      remittances: remittances.map((r) => ({
        id: r.id.toString(), reference: r.reference, received_minor: r.receivedMinor.toString(),
        variance_minor: r.varianceMinor.toString(), status: r.status, received_at: r.receivedAt,
      })),
    };
  }

  /**
   * Profit by delivery company.
   *
   * The question the platform-wide revenue page cannot answer: this business
   * is a spread between what a partner charges us and what we charge for it,
   * so "are we profitable" is really "which partners are". A carrier with more
   * volume than another can still be worth less, and until this existed there
   * was no screen that would say so.
   */
  @Get('finance/carrier-profit')
  @RequirePermission('carrier_settlement.read')
  async carrierProfit(@Query('range') range?: string) {
    const from = new Date(Date.now() - daysOf(range) * DAY);
    const billing = await readOutboundLegBilling(this.prisma);
    const [couriers, balances] = await Promise.all([
      this.prisma.courier.findMany({ where: { archivedAt: null }, select: { id: true, name: true, integrationType: true }, orderBy: { id: 'asc' } }),
      this.carrierBalances(),
    ]);

    const rows = await Promise.all(couriers.map(async (c) => {
      const [lines, shipments, delivered, failed] = await Promise.all([
        this.prisma.chargeLine.findMany({
          where: { shipment: { courierId: c.id, createdAt: { gte: from }, ...REAL_SHIPMENT } },
          select: { shipmentId: true, type: true, amountMinor: true, payee: true, shipment: { select: { status: true, deliveredAt: true, order: { select: { deliveryPayer: true } }, returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 } } } },
        }),
        this.prisma.shipment.count({ where: { courierId: c.id, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
        this.prisma.shipment.count({ where: { courierId: c.id, status: 'DELIVERED', createdAt: { gte: from }, ...REAL_SHIPMENT } }),
        this.prisma.shipment.count({ where: { courierId: c.id, status: { in: ['FAILED', 'RETURNED'] }, createdAt: { gte: from }, ...REAL_SHIPMENT } }),
      ]);
      const pl = profitOf(lines, billing);
      const b = balances.get(c.id) ?? { payableMinor: 0n, codReceivableMinor: 0n };
      return {
        courier_id: c.id, courier: c.name, integration_type: c.integrationType,
        shipments, delivered, failed,
        success_rate: delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : null,
        ...pl,
        // Profit per parcel is the figure that survives a volume comparison.
        profit_per_shipment_minor: shipments > 0 ? (BigInt(pl.platform_profit_minor) / BigInt(shipments)).toString() : '0',
        freight_owed_minor: b.payableMinor.toString(),
        cod_held_by_carrier_minor: b.codReceivableMinor.toString(),
      };
    }));

    const total = (key: keyof (typeof rows)[number]) =>
      rows.reduce((acc, r) => acc + BigInt(String(r[key] ?? '0')), 0n).toString();

    return {
      range: range ?? '30d',
      totals: {
        shipments: rows.reduce((a, r) => a + r.shipments, 0),
        customer_charge_minor: total('customer_charge_minor'),
        courier_cost_minor: total('courier_cost_minor'),
        platform_revenue_minor: total('platform_revenue_minor'),
        platform_expense_minor: total('platform_expense_minor'),
        platform_profit_minor: total('platform_profit_minor'),
        seller_margin_minor: total('seller_margin_minor'),
      },
      carriers: rows.sort((a, b) => (BigInt(b.platform_profit_minor) > BigInt(a.platform_profit_minor) ? 1 : -1)),
    };
  }

  // ── Payments ────────────────────────────────────────────────────────────

  @Get('carrier-payments')
  @RequirePermission('carrier_settlement.read')
  async payments(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const [rows, total] = await Promise.all([
      this.prisma.carrierPayment.findMany({
        skip, take, orderBy: { paidAt: 'desc' },
        include: { courier: { select: { name: true } } },
      }),
      this.prisma.carrierPayment.count(),
    ]);
    return paged(rows.map((p) => ({
      id: p.id.toString(), courier: p.courier.name, courier_id: p.courierId,
      reference: p.reference, amount_minor: p.amountMinor.toString(), currency: p.currency,
      method: p.method, paid_at: p.paidAt, note: p.note,
      period_from: p.periodFrom, period_to: p.periodTo,
    })), total, page, perPage);
  }

  /**
   * Records a payment to a delivery company and posts it.
   *
   * The row and the ledger transaction commit together — a payment that exists
   * on one and not the other is exactly the drift this whole controller was
   * built to remove. The unique reference is the real control: paying the same
   * carrier invoice twice is refused rather than merely noticed afterwards.
   */
  @Post('carrier-payments')
  @RequirePermission('carrier_settlement.pay')
  async pay(@Body() dto: CarrierPaymentDto, @CurrentUser() p: Principal) {
    const courier = await this.prisma.courier.findUnique({ where: { id: dto.courierId }, select: { id: true, name: true, remitsNetOfFreight: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Delivery company not found' });

    const amount = minor(dto.amountMinor, 'amountMinor');
    if (amount <= 0n) {
      throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'A payment must be more than zero. To reverse one, record a credit note against the carrier instead.' });
    }

    const reference = dto.reference.trim();
    const dup = await this.prisma.carrierPayment.findUnique({ where: { courierId_reference: { courierId: courier.id, reference } } });
    if (dup) {
      throw new ConflictException({
        code: 'DUPLICATE_PAYMENT',
        message: `Reference ${reference} has already been paid to ${courier.name} on ${dup.paidAt.toISOString().slice(0, 10)}. Paying it twice would send the money twice.`,
      });
    }

    // A payment that overshoots what we owe is usually a typo or a bill already
    // netted off COD. It is refused with the number, not silently posted — an
    // over-payment leaves a debit balance on a liability account that nobody
    // reads as an error later.
    const balances = await this.carrierBalances();
    const owed = balances.get(courier.id)?.payableMinor ?? 0n;
    const held = balances.get(courier.id)?.codReceivableMinor ?? 0n;
    if (dto.method === 'NETTED_OFF_COD') {
      // Netting discharges the bill against COD the carrier is holding, so it
      // cannot exceed what they hold — that would credit them for cash they
      // never collected. A carrier that keeps its freight out of every
      // remittance has already been netted at import; recording it again
      // here would discharge the same bill twice.
      if (courier.remitsNetOfFreight) {
        throw new BadRequestException({
          code: 'ALREADY_NETTED_AT_IMPORT',
          message: `${courier.name} keeps its freight out of each remittance, and the import already books that. Record a bank payment for anything still owed, not a netting.`,
        });
      }
      if (amount > held) {
        throw new BadRequestException({
          code: 'EXCEEDS_COD_HELD',
          message: `${courier.name} is holding ${(Number(held) / 100).toFixed(2)} of our COD but this netting is ${(Number(amount) / 100).toFixed(2)}. Only what they hold can be netted.`,
        });
      }
    }
    if (dto.method !== 'WRITE_OFF' && amount > owed) {
      throw new BadRequestException({
        code: 'EXCEEDS_PAYABLE',
        message: `We owe ${courier.name} ${(Number(owed) / 100).toFixed(2)} but this payment is ${(Number(amount) / 100).toFixed(2)}. Check the invoice — freight they kept out of a remittance is already booked as paid.`,
      });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.carrierPayment.create({
        data: {
          companyId: 1, courierId: courier.id, reference,
          periodFrom: dto.periodFrom ? new Date(dto.periodFrom) : null,
          periodTo: dto.periodTo ? new Date(dto.periodTo) : null,
          amountMinor: amount, currency: 'LKR', method: dto.method,
          note: dto.note ?? null, paidAt: new Date(dto.paidAt), createdBy: BigInt(p.userId),
        },
      });
      await this.ledger.persist(tx, postCarrierPayment({
        paymentId: row.id, courierId: courier.id, amount: money(amount, 'LKR'),
        method: dto.method, postedAt: row.paidAt, reference,
      }), BigInt(p.userId));
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
          entityType: 'CarrierPayment', entityId: row.id.toString(), action: 'carrier.paid',
          newValue: { courier: courier.name, reference, amount: amount.toString(), method: dto.method },
          isSensitive: true,
        },
      });
      return row;
    }).catch((e: unknown) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({ code: 'DUPLICATE_PAYMENT', message: `Reference ${reference} was recorded for ${courier.name} by someone else a moment ago.` });
      }
      throw e;
    });

    return {
      id: created.id.toString(), courier: courier.name, reference,
      amount_minor: amount.toString(), method: created.method, paid_at: created.paidAt,
      // Whatever the method, the payable falls by the amount — a write-off
      // discharges the bill just as a transfer does.
      remaining_owed_minor: (owed - amount).toString(),
    };
  }
}

/** The P&L of a set of charge lines, classified by who receives the money. */
type CarrierLine = {
  shipmentId: bigint; type: string; amountMinor: bigint; payee: string | null;
  shipment: { status: string; deliveredAt: Date | null; order: { deliveryPayer: 'SENDER' | 'RECIPIENT' }; returns: { id: bigint }[] };
};

/**
 * One carrier's profit over a set of charge lines, parcel by parcel through
 * the order book's arithmetic (parcelEarnings) — so a parcel that came back
 * earns only what the return policy bills, as on every other finance screen.
 */
function profitOf(lines: readonly CarrierLine[], billing: OutboundLegBilling) {
  // Cost and income over the same parcels — the finished ones. A parcel still
  // on the road has cost and earned nothing yet, as the ledger has it.
  let cost = 0n, freight = 0n;
  const byParcel = new Map<string, CarrierLine[]>();
  for (const l of lines) { const k = l.shipmentId.toString(); const g = byParcel.get(k); if (g) g.push(l); else byParcel.set(k, [l]); }
  let revenue = 0n, expense = 0n, charged = 0n, sellerMargin = 0n;
  for (const g of byParcel.values()) {
    const sh = g[0]!.shipment;
    const e = parcelEarnings({
      status: sh.status, deliveredAt: sh.deliveredAt, deliveryPayer: sh.order.deliveryPayer, carrierAtFault: sh.returns.length > 0,
      charges: g.map((l) => ({ type: l.type, amountMinor: l.amountMinor, payee: l.payee ?? '' })),
    }, billing);
    revenue += e.revenue; expense += e.expense; charged += e.customerCharge; sellerMargin += e.sellerMargin;
    freight += e.courierCost; cost += e.courierCost + e.expense;
  }
  const profit = revenue - expense;
  return {
    customer_charge_minor: charged.toString(),
    freight_minor: freight.toString(),
    courier_cost_minor: cost.toString(),
    platform_revenue_minor: revenue.toString(),
    platform_expense_minor: expense.toString(),
    platform_profit_minor: profit.toString(),
    seller_margin_minor: sellerMargin.toString(),
    margin_pct: charged > 0n ? Math.round((Number(profit) / Number(charged)) * 1000) / 10 : null,
  };
}
