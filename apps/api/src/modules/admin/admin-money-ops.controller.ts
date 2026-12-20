import { Throttle } from '@nestjs/throttler';
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsNumberString, IsOptional, IsPositive, IsString, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { CodStatus } from '@prisma/client';
import { money } from '@avc/money';
import { STATUS_META, type Permission } from '@avc/shared-types';
import { IsMinorAmount, bigIntId, intId, minorOr, searchTerm } from '../../common/validators.js';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, Idempotent, RequirePermission } from '../../common/decorators.js';
import { PageQuery, paged, pageParams, dayRange } from '../../common/pagination.js';
import { PrismaService } from '../../common/prisma.service.js';
import { queueWhatsAppStatus } from '../whatsapp/whatsapp-queue.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { postRemittance } from '../ledger/ledger.js';
import { reconcile } from '../settlement/settlement-builder.js';
import { FREIGHT_TYPES, sumTypes } from '../../common/charges.js';
import { OrdersService } from '../orders/orders.service.js';
import { CreateOrderDto, QuoteDto, accountView, partiesOf } from '../orders/orders.controller.js';
import { SellerService } from '../seller/seller.service.js';
import { normaliseTrackingNumber } from '../tracking/tracking-number.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';
import { holdsPermission, type Principal } from '../identity/authorization.js';

class RemittanceLineDto {
  @IsString() @MinLength(1) @MaxLength(80) reference!: string;
  @IsMinorAmount() amountMinor!: string;
}
class RemittanceDto {
  @IsInt() courierId!: number;
  @IsString() @MinLength(2) @MaxLength(80) reference!: string;
  @IsDateString() receivedAt!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => RemittanceLineDto) lines!: RemittanceLineDto[];
}
const COD_ACTIONS = ['ACCEPT_VARIANCE', 'WRITE_OFF', 'MARK_REMITTED', 'REOPEN'] as const;
type CodAction = (typeof COD_ACTIONS)[number];
class CodDecisionDto {
  @IsIn(COD_ACTIONS) action!: CodAction;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
/**
 * The only manual moves a COD record may make, and who may make them.
 *
 * REMITTED → SETTLED happens through settlement mark-paid, never here, and
 * SETTLED is terminal: money already paid to a seller is not un-remitted with
 * a dropdown. Write-off, forcing a remittance and reopening all move cash
 * against the carrier ledger, so they need the settlement-approval permission
 * rather than the everyday reconcile one.
 */
const COD_TRANSITIONS: Readonly<Record<CodAction, { readonly from: readonly CodStatus[]; readonly to: CodStatus; readonly permission: Permission }>> = {
  ACCEPT_VARIANCE: { from: ['DISPUTED'], to: 'REMITTED', permission: 'cod.reconcile' },
  MARK_REMITTED: { from: ['COLLECTED', 'IN_REMITTANCE'], to: 'REMITTED', permission: 'settlement.approve' },
  WRITE_OFF: { from: ['PENDING', 'COLLECTED', 'IN_REMITTANCE', 'DISPUTED'], to: 'WRITTEN_OFF', permission: 'settlement.approve' },
  // `to` is the floor: a row with a collection reopens to COLLECTED (see codDecision).
  REOPEN: { from: ['WRITTEN_OFF'], to: 'PENDING', permission: 'settlement.approve' },
};
class PickupStatusDto {
  @IsIn(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'FAILED']) status!: string;
  @IsOptional() @IsString() @MaxLength(80) courierRef?: string;
  @IsOptional() @IsString() @MaxLength(120) riderName?: string;
  @IsOptional() @IsString() @MaxLength(40) riderPhone?: string;
}
class ManualTaskDto {
  @IsOptional() @IsNumberString({ no_symbols: true }) @MaxLength(18) assignedTo?: string | null;
  @IsOptional() @IsIn(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']) status?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
class CountryDto {
  @IsString() @MinLength(2) @MaxLength(2) iso2!: string;
  @IsString() @MinLength(3) @MaxLength(3) iso3!: string;
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsString() @MinLength(3) @MaxLength(3) currency!: string;
  @IsString() @MaxLength(6) dialCode!: string;
  @IsOptional() @IsString() @MaxLength(60) timezone?: string;
}

// Same DTOs the seller portal is validated with, plus the seller being acted
// for — staff booking on a merchant's behalf get exactly the merchant's rules.
class AdminQuoteDto extends QuoteDto {
  @IsInt() @IsPositive() sellerId!: number;
}
class AdminCreateOrderDto extends CreateOrderDto {
  @IsInt() @IsPositive() sellerId!: number;
}
class OrderDraftsQuery extends PageQuery {
  @IsOptional() @IsIn(['OPEN', 'CONVERTED', 'DISCARDED']) status?: 'OPEN' | 'CONVERTED' | 'DISCARDED';
  @IsOptional() @IsInt() @IsPositive() @Type(() => Number) sellerId?: number;
}
class OrderDraftQuoteDto {
  /** Price against this city instead of the one on the draft — staff correcting an unlisted town to a real one. */
  @IsOptional() @IsInt() @IsPositive() cityId?: number;
}
class ConvertOrderDraftDto extends OrderDraftQuoteDto {
  @IsInt() @IsPositive() courierServiceId!: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class DiscardOrderDraftDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}
class AdminReceiptSmsDto {
  @IsOptional() @IsString() @MaxLength(20) to?: string;
}
class RebookDto {
  @IsInt() @IsPositive() courierServiceId!: number;
  @IsString() @MinLength(1) @MaxLength(300) reason!: string;
}
class DocumentReviewDto {
  @IsIn(['APPROVED', 'REJECTED']) status!: 'APPROVED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(500) rejectReason?: string;
}
class RecipientEditDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
}

/** Same wire shape the seller portal gets, so one OrderForm serves both surfaces. */
function shapeQuote(result: Awaited<ReturnType<OrdersService['quote']>>) {
  return {
    options: result.options.map((o) => ({
      courier_id: o.courierId, service_id: o.serviceId, courier_name: o.courierName, service_name: o.serviceName,
      transit_hours: { min: o.transitHours[0], max: o.transitHours[1] },
      customer_charge_minor: o.quote.customerCharge.minor.toString(), currency: o.quote.customerCharge.currency,
      breakdown: {
        courier_cost_minor: o.quote.courierCost.minor.toString(), platform_margin_minor: o.quote.platformMargin.minor.toString(),
        seller_margin_minor: o.quote.sellerMargin.minor.toString(), fees_minor: o.quote.fees.minor.toString(),
      },
    })),
    excluded: result.excluded,
  };
}

@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminMoneyOpsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly orders: OrdersService,
    private readonly seller: SellerService,
    private readonly gateway: CarrierGatewayService,
  ) {}

  // ═══ COD remittance ═════════════════════════════════════════════════════

  /**
   * Imports a carrier's remittance and reconciles it line by line.
   *
   * This is where aggregators lose money. A short payment is never absorbed
   * into seller payouts: it sits in COD_VARIANCE as a dispute with the carrier,
   * visible until someone resolves it. Matching accepts either our tracking
   * number or the carrier's AWB, because remittance files use both — often in
   * the same file.
   */
  @Post('cod/remittances')
  @RequirePermission('cod.reconcile')
  @Idempotent()
  async importRemittance(@Body() dto: RemittanceDto, @CurrentUser() p: Principal) {
    const courier = await this.prisma.courier.findUnique({ where: { id: dto.courierId } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    if (dto.lines.length === 0) throw new BadRequestException({ code: 'EMPTY_FILE', message: 'The remittance has no lines' });

    const dup = await this.prisma.codRemittance.findUnique({ where: { courierId_reference: { courierId: courier.id, reference: dto.reference } } });
    if (dup) {
      throw new BadRequestException({
        code: 'DUPLICATE_REMITTANCE',
        message: `Reference ${dto.reference} was already imported for ${courier.name}. Importing it twice would release the same cash to sellers twice.`,
      });
    }

    const toleranceRow = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'cod.toleranceMinor' } } });
    const tolerance = BigInt(String(toleranceRow?.value ?? '100'));
    const currency = 'LKR';

    const open = await this.prisma.codTransaction.findMany({
      where: { courierId: courier.id, status: { in: ['COLLECTED', 'IN_REMITTANCE'] } },
      include: { shipment: { include: { trackingNumber: true, chargeLines: true, externalRefs: { where: { type: 'AWB', isActive: true } } } } },
    });

    // What each parcel's line in their file *should* say.
    //
    // A carrier that keeps its freight back is not short-paying: their line is
    // supposed to be the collection less what they charged to carry it. Matching
    // against the gross would flag every parcel from such a carrier as disputed
    // and leave their payable open forever. The deduction is not typed in by an
    // operator either — we already know the freight on each parcel, so it is
    // computed per line, and a carrier deducting more than they quoted still
    // shows up as the variance it is.
    const freightOf = (t: (typeof open)[number]) => sumTypes(t.shipment.chargeLines, FREIGHT_TYPES);
    const grossOf = (t: (typeof open)[number]) => (t.collectedMinor > 0n ? t.collectedMinor : t.expectedMinor);
    const netting = courier.remitsNetOfFreight;

    const result = reconcile(
      dto.lines.map((l, i) => ({ reference: l.reference, amount: money(minorOr(l.amountMinor, 0n, 'amountMinor'), currency), rawRow: i + 1 })),
      open.map((t) => {
        const gross = grossOf(t);
        const expected = netting ? gross - freightOf(t) : gross;
        return {
          id: t.id, trackingNumber: t.shipment.trackingNumber?.number ?? '',
          awb: t.shipment.externalRefs[0]?.awb ?? null,
          // Floored: a parcel whose freight exceeds what was collected owes us
          // nothing on this file, and a negative expectation would read as the
          // carrier owing us less than zero.
          expected: money(expected > 0n ? expected : 0n, currency),
        };
      }),
      currency,
    );

    // The freight they kept, across exactly the parcels this file matched.
    const byId = new Map(open.map((t) => [String(t.id), t]));
    const freightDeducted = netting
      ? result.matched.reduce((acc, m) => acc + freightOf(byId.get(String(m.transaction.id))!), 0n)
      : 0n;

    const disputedLine = (v: bigint) => (v < 0n ? -v : v) > tolerance;

    const created = await this.prisma.$transaction(async (tx) => {
      const remittance = await tx.codRemittance.create({
        data: {
          companyId: 1, courierId: courier.id, reference: dto.reference.trim(),
          receivedMinor: result.totalReceived.minor, currency, receivedAt: new Date(dto.receivedAt),
          status: result.unmatchedLines.length || result.matched.some((m) => disputedLine(m.varianceMinor)) ? 'DISPUTED' : 'RECONCILED',
          matchedCount: result.matched.length, unmatchedCount: result.unmatchedLines.length,
          varianceMinor: result.totalVarianceMinor, importedBy: BigInt(p.userId),
          reconciledBy: BigInt(p.userId), reconciledAt: new Date(),
        },
      });

      for (const m of result.matched) {
        const abs = m.varianceMinor < 0n ? -m.varianceMinor : m.varianceMinor;
        await tx.codTransaction.update({
          where: { id: BigInt(m.transaction.id) },
          data: {
            status: abs > tolerance ? 'DISPUTED' : 'REMITTED',
            remittanceId: remittance.id, remittedAt: new Date(dto.receivedAt),
            varianceMinor: m.varianceMinor,
            disputeNote: abs > tolerance ? `Carrier paid ${money(m.line.amount.minor, currency).minor} against ${m.transaction.expected.minor} on remittance ${dto.reference}` : null,
          },
        });
      }

      // The carrier owed us the gross collection; it was settled partly in
      // cash and partly by keeping its own freight, and the ledger records
      // both halves rather than only the one that arrived in the bank.
      const posted = postRemittance({
        remittanceId: remittance.id, courierId: courier.id,
        expected: money(result.totalExpected.minor + freightDeducted, currency),
        received: result.totalReceived,
        postedAt: new Date(dto.receivedAt), toleranceMinor: tolerance,
        freightNettedMinor: freightDeducted,
      });
      await this.ledger.persist(tx, posted.transaction, BigInt(p.userId));

      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), entityType: 'CodRemittance', entityId: remittance.id.toString(),
          action: 'cod.remittance.imported',
          newValue: { courier: courier.name, reference: dto.reference, received: result.totalReceived.minor.toString(), matched: result.matched.length, unmatched: result.unmatchedLines.length },
          isSensitive: true,
        },
      });
      return remittance;
    });

    return {
      id: created.id.toString(), status: created.status,
      received_minor: result.totalReceived.minor.toString(),
      expected_minor: (result.totalExpected.minor + freightDeducted).toString(),
      variance_minor: result.totalVarianceMinor.toString(),
      freight_deducted_minor: freightDeducted.toString(),
      matched: result.matched.length,
      disputed: result.matched.filter((m) => (m.varianceMinor < 0n ? -m.varianceMinor : m.varianceMinor) > tolerance).length,
      // Both directions are money and both need a human.
      unmatched_lines: result.unmatchedLines.map((l) => ({ reference: l.reference, amount_minor: l.amount.minor.toString() })),
      still_outstanding: result.unmatchedTransactions.map((t) => ({ tracking_number: t.trackingNumber, expected_minor: t.expected.minor.toString() })),
    };
  }

  /**
   * Parcels a carrier still owes us money for, one row each, with the amount
   * their payment *should* say.
   *
   * Feeds "Record payment by parcel": the operator ticks the parcels the
   * carrier paid, corrects any amount that differs, and the lines go through
   * the same import above — so a parcel-by-parcel entry is reconciled, posted
   * and disputed exactly like a pasted file, with nothing re-implemented.
   * `expected_minor` is net of freight for a carrier that keeps its freight,
   * for the same reason the import matches that way.
   */
  @Get('cod/open')
  @RequirePermission('cod.reconcile')
  async openCod(@Query('courier_id') courierId?: string, @Query('q') q?: string) {
    if (!courierId || !/^\d+$/.test(courierId)) throw new BadRequestException({ code: 'COURIER_REQUIRED', message: 'Choose the delivery company first' });
    const courier = await this.prisma.courier.findUnique({ where: { id: Number(courierId) }, select: { id: true, name: true, remitsNetOfFreight: true } });
    if (!courier) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Carrier not found' });
    const term = q?.trim() ? searchTerm(q) : null;
    const rows = await this.prisma.codTransaction.findMany({
      where: {
        courierId: courier.id, status: { in: ['COLLECTED', 'IN_REMITTANCE'] },
        ...(term ? { shipment: { OR: [
          { trackingNumber: { number: { contains: term, mode: 'insensitive' as const } } },
          { externalRefs: { some: { awb: { contains: term, mode: 'insensitive' as const } } } },
        ] } } : {}),
      },
      orderBy: { collectedAt: 'asc' }, take: 1000,
      include: {
        shipment: {
          select: {
            trackingNumber: { select: { number: true } }, deliveredAt: true,
            externalRefs: { where: { type: 'AWB', isActive: true }, select: { awb: true }, take: 1 },
            chargeLines: { select: { type: true, amountMinor: true } },
            order: { select: { seller: { select: { businessName: true } } } },
          },
        },
      },
    });
    const items = rows.map((t) => {
      const gross = t.collectedMinor > 0n ? t.collectedMinor : t.expectedMinor;
      const freight = sumTypes(t.shipment.chargeLines, FREIGHT_TYPES);
      const expected = courier.remitsNetOfFreight ? gross - freight : gross;
      return {
        id: t.id.toString(),
        tracking_number: t.shipment.trackingNumber?.number ?? null,
        awb: t.shipment.externalRefs[0]?.awb ?? null,
        seller: t.shipment.order.seller.businessName,
        status: t.status,
        collected_minor: gross.toString(),
        freight_minor: freight.toString(),
        expected_minor: (expected > 0n ? expected : 0n).toString(),
        collected_at: t.collectedAt, delivered_at: t.shipment.deliveredAt,
      };
    });
    return {
      courier: { id: courier.id, name: courier.name, remits_net_of_freight: courier.remitsNetOfFreight },
      items,
      total_expected_minor: items.reduce((a, i) => a + BigInt(i.expected_minor), 0n).toString(),
    };
  }

  @Get('cod/remittances')
  @RequirePermission('cod.read')
  async remittances(@Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const days = dayRange(query); // date the carrier's money arrived
    const where = days ? { receivedAt: days } : {};
    const [rows, total] = await Promise.all([
      this.prisma.codRemittance.findMany({ where, skip, take, orderBy: { receivedAt: 'desc' }, include: { courier: { select: { name: true } } } }),
      this.prisma.codRemittance.count({ where }),
    ]);
    return paged(rows.map((r) => ({
      id: r.id.toString(), courier: r.courier.name, reference: r.reference,
      received_minor: r.receivedMinor.toString(), variance_minor: r.varianceMinor.toString(),
      matched: r.matchedCount, unmatched: r.unmatchedCount, status: r.status, received_at: r.receivedAt,
    })), total, page, perPage);
  }

  @Post('cod/transactions/:id/decision')
  @RequirePermission('cod.reconcile')
  async codDecision(@Param('id') id: string, @Body() dto: CodDecisionDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.codTransaction.findUnique({ where: { id: bigIntId(id) } });
    if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'COD record not found' });
    const transition = COD_TRANSITIONS[dto.action];
    const decision = holdsPermission(p, transition.permission);
    if (!decision.allowed) throw new ForbiddenException({ code: decision.code, message: decision.reason });
    if (!transition.from.includes(t.status)) {
      throw new ConflictException({
        code: 'INVALID_TRANSITION',
        message: `${dto.action} is not allowed from ${t.status}. Allowed from: ${transition.from.join(', ')}.`,
      });
    }
    // Reopening a written-off row puts it back where it was: a collection
    // that exists goes back to COLLECTED so a later remittance can match it;
    // only an uncollected one is PENDING again.
    const status = dto.action === 'REOPEN' && t.collectedMinor > 0n ? 'COLLECTED' : transition.to;
    // The status change and its audit row commit together, or not at all.
    const u = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.codTransaction.update({
        where: { id: t.id, status: t.status },
        data: { status, disputeNote: dto.note ?? t.disputeNote, remittedAt: status === 'REMITTED' ? (t.remittedAt ?? new Date()) : t.remittedAt },
      });
      // These decisions move real money against the carrier, so they post like
      // the flows they stand in for: a manual "remitted" is cash received, a
      // write-off parks the loss in COD variance, and reopening reverses it.
      const receivable = { code: 'CARRIER_COD_RECEIVABLE' as const, ownerType: 'COURIER' as const, ownerId: t.courierId };
      if (dto.action === 'MARK_REMITTED' && t.collectedMinor > 0n) {
        // A carrier that keeps its bill out of the COD (DEX) never sends this
        // money as cash: it pays down what we owe it. Booking it as cash put
        // Rs 73,115 of COD in the till that never arrived (2026-12-15).
        const courier = await tx.courier.findUnique({ where: { id: t.courierId }, select: { remitsNetOfFreight: true } });
        const netted = courier?.remitsNetOfFreight === true;
        await this.ledger.persist(tx, {
          transactionId: `cod-manual-remit-${t.id}`, sourceType: 'COD_TRANSACTION', sourceId: t.id,
          legs: [netted
            ? { debit: { code: 'CARRIER_PAYABLE', ownerType: 'COURIER', ownerId: t.courierId }, credit: receivable, amount: money(t.collectedMinor, t.currency), memo: 'Kept by carrier against its bill (net-of-freight)' }
            : { debit: { code: 'PLATFORM_CASH' }, credit: receivable, amount: money(t.collectedMinor, t.currency), memo: 'Marked remitted by operator (no import)' }],
          postedAt: new Date(),
        }, BigInt(p.userId));
      } else if (dto.action === 'WRITE_OFF' && t.collectedMinor > 0n) {
        await this.ledger.persist(tx, {
          transactionId: `cod-writeoff-${t.id}`, sourceType: 'COD_TRANSACTION', sourceId: t.id,
          legs: [{ debit: { code: 'COD_VARIANCE' }, credit: receivable, amount: money(t.collectedMinor, t.currency), memo: 'COD written off' }],
          postedAt: new Date(),
        }, BigInt(p.userId));
      } else if (dto.action === 'REOPEN') {
        await this.ledger.reverseById(tx, `cod-writeoff-${t.id}`, 'reopened by operator', BigInt(p.userId));
      }
      await tx.auditLog.create({
        data: {
          companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
          entityType: 'CodTransaction', entityId: t.id.toString(), action: `cod.${dto.action.toLowerCase()}`,
          oldValue: { status: t.status, expected: t.expectedMinor.toString(), collected: t.collectedMinor.toString(), variance: t.varianceMinor.toString() },
          newValue: { status, note: dto.note ?? null, via: transition.permission },
          isSensitive: true,
        },
      });
      return updated;
    });
    return { id: u.id.toString(), status: u.status };
  }

  // ═══ Pickups, manual queue ══════════════════════════════════════════════

  @Post('pickups/:id/status')
  @RequirePermission('pickup.manage')
  async pickupStatus(@Param('id') id: string, @Body() dto: PickupStatusDto, @CurrentUser() p: Principal) {
    const pk = await this.prisma.pickupRequest.findUnique({ where: { id: bigIntId(id) }, include: { items: true } });
    if (!pk) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Pickup not found' });
    // A finished pickup is history: re-opening a completed one would not undo
    // the handover, and re-completing a cancelled one would move parcels
    // nobody collected.
    if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(pk.status) && dto.status !== pk.status) {
      throw new BadRequestException({ code: 'PICKUP_CLOSED', message: `This pickup is already ${pk.status.toLowerCase()} and cannot be changed` });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.pickupRequest.update({ where: { id: pk.id }, data: { status: dto.status as never, courierRef: dto.courierRef, riderName: dto.riderName, riderPhone: dto.riderPhone } });
      // Nobody came: the parcels go back to waiting, so the seller can ask for
      // a pickup again — both pickup screens only offer CONFIRMED parcels.
      if (dto.status === 'CANCELLED' || dto.status === 'FAILED') {
        const now = new Date();
        const back = await tx.shipment.findMany({ where: { id: { in: pk.items.map((i) => i.shipmentId) }, status: 'PICKUP_REQUESTED' }, select: { id: true } });
        for (const sh of back) {
          await tx.shipment.update({ where: { id: sh.id }, data: { status: 'CONFIRMED', statusRank: STATUS_META.CONFIRMED.rank, lastEventAt: now } });
          await tx.trackingEvent.create({ data: { companyId: 1, shipmentId: sh.id, internalStatus: 'CONFIRMED', rank: STATUS_META.CONFIRMED.rank, description: `Pickup ${dto.status === 'CANCELLED' ? 'cancelled' : 'failed'} — waiting for a new pickup`, occurredAt: now, source: 'MANUAL', isCustomerVisible: false, createdBy: BigInt(p.userId) } });
        }
      }
      // A completed pickup is the physical handover: every parcel on the
      // manifest moves to PICKED_UP together.
      if (dto.status === 'COMPLETED') {
        const now = new Date();
        for (const item of pk.items) {
          const s = await tx.shipment.findUnique({ where: { id: item.shipmentId } });
          if (!s || s.statusRank >= STATUS_META.PICKED_UP.rank) continue;
          await tx.shipment.update({ where: { id: s.id }, data: { status: 'PICKED_UP', statusRank: STATUS_META.PICKED_UP.rank, pickedUpAt: now, lastEventAt: now } });
          await queueWhatsAppStatus(tx, { shipmentId: s.id, status: 'PICKED_UP', occurredAt: now });
          await tx.trackingEvent.create({ data: { companyId: 1, shipmentId: s.id, internalStatus: 'PICKED_UP', rank: STATUS_META.PICKED_UP.rank, description: `Collected by ${dto.riderName ?? 'carrier'}`, occurredAt: now, source: 'MANUAL', createdBy: BigInt(p.userId) } });
        }
      }
      await tx.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'PickupRequest', entityId: pk.id.toString(), action: `pickup.${dto.status.toLowerCase()}`, newValue: { parcels: pk.items.length, rider: dto.riderName } } });
    });
    return { id: pk.id.toString(), status: dto.status, parcels: pk.items.length };
  }

  @Patch('manual-bookings/:id')
  @RequirePermission('shipment.status.update')
  async manualTask(@Param('id') id: string, @Body() dto: ManualTaskDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.manualBookingTask.update({
      where: { id: bigIntId(id) },
      data: {
        assignedTo: dto.assignedTo === undefined ? undefined : (dto.assignedTo ? bigIntId(dto.assignedTo, 'assignedTo') : null),
        status: dto.status as never, notes: dto.notes,
        completedAt: dto.status === 'DONE' ? new Date() : undefined, completedBy: dto.status === 'DONE' ? BigInt(p.userId) : undefined,
      },
    });
    return { id: t.id.toString(), status: t.status, assigned_to: t.assignedTo?.toString() ?? null };
  }

  // ═══ Orders on behalf, rebook, label ════════════════════════════════════

  @Post('quotes')
  @RequirePermission('order.create')
  async adminQuote(@Body() dto: AdminQuoteDto) {
    const result = await this.orders.quote({
      sellerId: dto.sellerId, branchId: dto.branchId,
      destCityId: dto.destCityId ?? null, destCountryId: dto.destCountryId ?? null,
      weightGrams: dto.weightGrams,
      codAmountMinor: minorOr(dto.codAmountMinor, 0n, 'codAmountMinor'),
      declaredValueMinor: minorOr(dto.declaredValueMinor, 0n, 'declaredValueMinor'),
    });
    return shapeQuote(result);
  }

  /** Books on behalf of a seller — phone orders, support corrections. Priced exactly as the seller would be. */
  @Post('orders')
  @RequirePermission('order.create')
  @Idempotent()
  async createOrder(@Body() body: AdminCreateOrderDto, @CurrentUser() p: Principal) {
    const branch = await this.prisma.branch.findFirst({ where: { id: body.branchId, sellerId: body.sellerId, deletedAt: null } });
    if (!branch) {
      throw new BadRequestException({ code: 'BRANCH_MISMATCH', message: 'That branch does not belong to the chosen seller' });
    }
    const parties = partiesOf(body);
    const created = await this.orders.createOrDraft({
      sellerId: body.sellerId, branchId: body.branchId, courierServiceId: body.courierServiceId ?? null,
      recipient: parties.recipient, customer: parties.customer,
      destination: { ...body.destination, cityName: body.destination.city ?? null },
      parcel: { ...body.parcel, declaredValueMinor: minorOr(body.parcel.declaredValueMinor, 0n, 'parcel.declaredValueMinor') },
      codAmountMinor: minorOr(body.codAmountMinor, 0n, 'codAmountMinor'),
      deliveryPayer: body.deliveryPayer ?? null,
      sellerReference: body.sellerReference ?? null,
      notes: body.notes ? `[Booked by platform staff] ${body.notes}` : '[Booked by platform staff]', createdBy: BigInt(p.userId),
    });
    const parked = 'pending' in created;
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Order',
        entityId: parked ? `draft:${(created as { draft_id: string }).draft_id}` : String((created as { tracking_number?: string }).tracking_number ?? ''),
        action: parked ? 'order.parked_on_behalf' : 'order.created_on_behalf',
        newValue: { sellerId: body.sellerId, ...(parked ? { reason_code: (created as { reason_code: string }).reason_code } : {}) },
      },
    });
    return created;
  }

  /** A seller's running account, for the staff booking on their behalf and the finance desk. */
  @Get('sellers/:id/account')
  @RequirePermission('seller.read')
  async sellerAccount(@Param('id') id: string, @CurrentUser() p: Principal) {
    const sellerId = intId(id, 'id');
    const [account, defaultPayer] = await Promise.all([
      this.orders.sellerAccount(sellerId),
      this.orders.defaultPayerFor(sellerId),
    ]);
    const view = accountView(account, defaultPayer);
    if (holdsPermission(p, 'finance.view').allowed) return view;
    // A booking desk needs to know whether the shop can book, not what it
    // owes: the gate and the headroom, with the money itself withheld.
    const { balance_minor: _b, outstanding_minor: _o, breakdown: _br, counter_cash: _cc, ...gate } = view as Record<string, unknown>;
    return { ...gate, restricted: true };
  }

  // ═══ Pending bookings (parked because nothing could price them) ═════════

  /**
   * The review queue.
   *
   * Every booking the counter could not complete, newest first, with the
   * reason it stalled. Almost all of them are one unmapped town: map the city
   * to a zone on the Geo screen, come back, and convert.
   */
  @Get('order-drafts')
  @RequirePermission('order.read')
  async orderDrafts(@Query() query: OrderDraftsQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const q = searchTerm(query.q);
    const where = {
      companyId: 1,
      status: (query.status ?? 'OPEN') as 'OPEN' | 'CONVERTED' | 'DISCARDED',
      ...(query.sellerId ? { sellerId: query.sellerId } : {}),
      ...(q
        ? {
          OR: [
            { recipientName: { contains: q, mode: 'insensitive' as const } },
            { recipientPhone: { contains: q } },
            { cityLabel: { contains: q, mode: 'insensitive' as const } },
          ],
        }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.orderDraft.findMany({
        where, orderBy: { createdAt: 'desc' }, skip, take,
        include: { seller: { select: { businessName: true } }, branch: { select: { name: true } }, city: { select: { name: true, district: true, zoneId: true } } },
      }),
      this.prisma.orderDraft.count({ where }),
    ]);
    return paged(rows.map((d) => ({
      id: d.id.toString(),
      reference: `PND-${d.id}`,
      status: d.status,
      reason_code: d.reasonCode,
      reason: d.reason,
      seller: d.seller.businessName,
      seller_id: d.sellerId,
      branch: d.branch?.name ?? null,
      recipient_name: d.recipientName,
      recipient_phone: d.recipientPhone,
      city_label: d.cityLabel,
      dest_city_id: d.destCityId,
      // A mapped city is the usual thing standing between this row and a
      // shipment, so the queue says outright whether that is still missing.
      city_has_zone: d.city ? d.city.zoneId != null : false,
      weight_grams: d.weightGrams,
      cod_minor: d.codAmountMinor.toString(),
      converted_tracking_number: d.convertedTrackingNumber,
      resolution_note: d.resolutionNote,
      created_at: d.createdAt,
      resolved_at: d.resolvedAt,
    })), total, page, perPage);
  }

  /** Everything the counter typed, so staff can read it back without opening the database. */
  @Get('order-drafts/:id')
  @RequirePermission('order.read')
  async orderDraft(@Param('id') id: string) {
    const draft = await this.prisma.orderDraft.findUnique({
      where: { id: bigIntId(id, 'id') },
      include: { seller: { select: { businessName: true } }, branch: { select: { id: true, name: true } }, city: { select: { id: true, name: true, district: true, zoneId: true } } },
    });
    if (!draft) throw new NotFoundException({ code: 'NOT_FOUND', message: 'That pending booking does not exist' });
    return {
      id: draft.id.toString(),
      reference: `PND-${draft.id}`,
      status: draft.status,
      reason_code: draft.reasonCode,
      reason: draft.reason,
      seller: { id: draft.sellerId, name: draft.seller.businessName },
      branch: draft.branch ? { id: draft.branch.id, name: draft.branch.name } : null,
      city: draft.city ? { id: draft.city.id, name: draft.city.name, district: draft.city.district, has_zone: draft.city.zoneId != null } : null,
      city_label: draft.cityLabel,
      payload: draft.payload,
      converted_tracking_number: draft.convertedTrackingNumber,
      resolution_note: draft.resolutionNote,
      created_at: draft.createdAt,
      resolved_at: draft.resolvedAt,
    };
  }

  /** Prices it again — after the city was mapped, or against a city staff picked instead. */
  @Post('order-drafts/:id/quote')
  @RequirePermission('order.create')
  async quoteOrderDraft(@Param('id') id: string, @Body() dto: OrderDraftQuoteDto) {
    return shapeQuote(await this.orders.quoteDraft(bigIntId(id, 'id'), dto.cityId ?? null));
  }

  /** Releases it as a real shipment, priced through the ordinary booking path. */
  @Post('order-drafts/:id/convert')
  @RequirePermission('order.create')
  @Idempotent()
  async convertOrderDraft(@Param('id') id: string, @Body() dto: ConvertOrderDraftDto, @CurrentUser() p: Principal) {
    const draftId = bigIntId(id, 'id');
    const created = await this.orders.convertDraft(draftId, {
      courierServiceId: dto.courierServiceId,
      cityId: dto.cityId ?? undefined,
      actorUserId: BigInt(p.userId),
      note: dto.note ?? null,
    });
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), entityType: 'OrderDraft', entityId: draftId.toString(),
        action: 'order_draft.converted', newValue: { tracking_number: created.tracking_number, courierServiceId: dto.courierServiceId, cityId: dto.cityId ?? null },
      },
    });
    return created;
  }

  /** Closes one that will never ship. The payload stays on the row. */
  @Post('order-drafts/:id/discard')
  @RequirePermission('order.cancel')
  async discardOrderDraft(@Param('id') id: string, @Body() dto: DiscardOrderDraftDto, @CurrentUser() p: Principal) {
    const draftId = bigIntId(id, 'id');
    const result = await this.orders.discardDraft(draftId, BigInt(p.userId), dto.reason.trim());
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), entityType: 'OrderDraft', entityId: draftId.toString(),
        action: 'order_draft.discarded', newValue: { reason: dto.reason.trim() },
      },
    });
    return result;
  }

  @Get('shipments/:trackingNumber/rebook-options')
  @RequirePermission('shipment.rebook')
  async rebookOptions(@Param('trackingNumber') tn: string) {
    const t = await this.prisma.trackingNumber.findUnique({ where: { normalised: normaliseTrackingNumber(tn) } });
    if (!t?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findUniqueOrThrow({ where: { id: t.shipmentId }, include: { order: true, destAddress: true } });
    const result = await this.orders.quote({
      sellerId: s.order.sellerId, branchId: s.order.branchId!, destCityId: s.destAddress.cityId!,
      weightGrams: s.weightGrams, codAmountMinor: s.codAmountMinor, declaredValueMinor: s.declaredValueMinor,
    });
    const shaped = shapeQuote(result);
    return { ...shaped, options: shaped.options.filter((o) => o.courier_id !== s.courierId), current_courier_id: s.courierId };
  }

  @Post('sellers/:id/bank-accounts/:bankId/verify')
  @RequirePermission('seller.approve')
  async verifyBank(@Param('id') id: string, @Param('bankId') bankId: string, @CurrentUser() p: Principal) {
    const b = await this.prisma.sellerBankAccount.findFirst({ where: { id: bigIntId(bankId, 'bankId'), sellerId: intId(id) } });
    if (!b) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bank account not found' });
    await this.prisma.sellerBankAccount.update({ where: { id: b.id }, data: { verifiedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'SellerBankAccount', entityId: b.id.toString(), action: 'bank_account.verified', newValue: { sellerId: id, last4: b.accountNoLast4 }, isSensitive: true } });
    return { verified: true };
  }

  /**
   * Moves a parcel to a different carrier.
   *
   * Our tracking number does not change — that is the whole point of owning
   * it. The old AWB is deactivated, the old courier-cost line is reversed and
   * a fresh one posted from a live quote, so the frozen-price rule survives:
   * nothing is edited, a correction is appended.
   */
  @Post('shipments/:trackingNumber/rebook')
  @RequirePermission('shipment.rebook')
  async rebook(@Param('trackingNumber') tn: string, @Body() body: RebookDto, @CurrentUser() p: Principal) {
    const t = await this.prisma.trackingNumber.findUnique({ where: { normalised: normaliseTrackingNumber(tn) } });
    if (!t?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findUniqueOrThrow({ where: { id: t.shipmentId }, include: { order: { include: { branch: true } }, destAddress: true, chargeLines: true } });
    if (STATUS_META[s.status].rank >= STATUS_META.PICKED_UP.rank) {
      throw new BadRequestException({ code: 'ALREADY_DISPATCHED', message: 'Already collected by the current carrier — rebooking now would leave two carriers holding one parcel.' });
    }
    if (!body.reason.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required' });

    const quote = await this.orders.quote({
      sellerId: s.order.sellerId, branchId: s.order.branchId!, destCityId: s.destAddress.cityId!,
      weightGrams: s.weightGrams, codAmountMinor: s.codAmountMinor, declaredValueMinor: s.declaredValueMinor,
    });
    const chosen = quote.options.find((o) => o.serviceId === body.courierServiceId);
    if (!chosen) throw new BadRequestException({ code: 'SERVICE_UNAVAILABLE_FOR_ROUTE', message: 'That service cannot take this parcel', details: quote.excluded });

    // The old carrier's order, if one was placed, is cancelled once the move
    // commits — otherwise two carriers would each hold an order for it.
    const previous = s.courierId && s.bookingState === 'BOOKED'
      ? await this.prisma.externalTrackingNumber.findFirst({ where: { shipmentId: s.id, isActive: true, type: 'AWB' }, select: { awb: true, courierId: true } })
      : null;

    await this.prisma.$transaction(async (tx) => {
      await tx.externalTrackingNumber.updateMany({ where: { shipmentId: s.id, isActive: true }, data: { isActive: false } });
      for (const line of s.chargeLines.filter((c) => ['COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE'].includes(c.type) && !c.isReversal)) {
        await tx.chargeLine.create({ data: { shipmentId: s.id, type: line.type, amountMinor: -line.amountMinor, currency: line.currency, payer: line.payer, payee: line.payee, isReversal: true, reversesId: line.id, description: `Reversed — rebooked: ${body.reason.trim()}` } });
      }
      for (const line of chosen.quote.lines.filter((l) => ['COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE'].includes(l.type))) {
        await tx.chargeLine.create({ data: { shipmentId: s.id, type: line.type as never, amountMinor: line.amount.minor, currency: line.amount.currency, payer: line.payer as never, payee: line.payee as never, pricingRuleId: line.pricingRuleId != null ? BigInt(line.pricingRuleId) : null, description: line.description } });
      }
      await tx.shipment.update({ where: { id: s.id }, data: { courierId: chosen.courierId, courierServiceId: chosen.serviceId, bookingState: 'PENDING', bookingError: null, bookingAttempts: 0 } });
      await tx.manualBookingTask.updateMany({ where: { shipmentId: s.id, status: { in: ['OPEN', 'IN_PROGRESS'] } }, data: { status: 'CANCELLED' } });
      const courier = await tx.courier.findUnique({ where: { id: chosen.courierId } });
      if (courier?.integrationType === 'MANUAL') {
        // One task row per parcel: a parcel that had a task before re-opens it
        // for the new carrier rather than failing on a second row.
        await tx.manualBookingTask.upsert({
          where: { shipmentId: s.id },
          update: { courierId: chosen.courierId, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000), completedAt: null, notes: `Rebooked with ${chosen.courierName}` },
          create: { companyId: 1, shipmentId: s.id, courierId: chosen.courierId, status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000) },
        });
      }
      await tx.codTransaction.updateMany({ where: { shipmentId: s.id }, data: { courierId: chosen.courierId } });
      await tx.trackingEvent.create({ data: { companyId: 1, shipmentId: s.id, internalStatus: 'CONFIRMED', rank: STATUS_META.CONFIRMED.rank, description: `Rebooked with ${chosen.courierName}: ${body.reason.trim()}`, occurredAt: new Date(), source: 'MANUAL', isCustomerVisible: false, createdBy: BigInt(p.userId) } });
      await tx.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Shipment', entityId: s.id.toString(), action: 'shipment.rebooked', oldValue: { courierId: s.courierId }, newValue: { courierId: chosen.courierId, reason: body.reason }, isSensitive: true } });
    });
    if (previous && previous.courierId != null) {
      await this.gateway.cancelPreviousBooking(s.id, previous.courierId, previous.awb);
    }
    return { tracking_number: t.number, courier: chosen.courierName, service: chosen.serviceName, new_courier_cost_minor: chosen.quote.courierCost.minor.toString() };
  }

  /** Counter receipt for a parcel booked at the shop. Same document the seller portal prints. */
  @Get('shipments/:trackingNumber/receipt')
  @RequirePermission('shipment.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async receipt(@Param('trackingNumber') tn: string, @Query('reprint') reprint?: string) {
    return this.seller.receiptHtmlUnscoped(tn, { reprint: reprint === '1' });
  }

  /** Texts that receipt to the sender — or to a number staff type in. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('shipments/:trackingNumber/receipt/sms')
  @RequirePermission('shipment.read')
  async smsReceipt(@Param('trackingNumber') tn: string, @Body() dto: AdminReceiptSmsDto) {
    const t = await this.prisma.trackingNumber.findUnique({ where: { normalised: normaliseTrackingNumber(tn) } });
    if (!t?.shipmentId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findUniqueOrThrow({ where: { id: t.shipmentId }, select: { order: { select: { sellerId: true } } } });
    return this.seller.smsReceipt(s.order.sellerId, tn, null, dto.to ?? null);
  }

  @Get('shipments/:trackingNumber/label')
  @RequirePermission('label.print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async label(@Param('trackingNumber') tn: string) {
    return this.seller.labelHtmlUnscoped(tn);
  }

  // ═══ Sessions, geography, documents, recipients ═════════════════════════

  @Delete('sessions/:id')
  @RequirePermission('security_setting.manage')
  async revokeSession(@Param('id') id: string, @CurrentUser() p: Principal) {
    const s = await this.prisma.session.update({ where: { id: bigIntId(id) }, data: { revokedAt: new Date(), revokedReason: 'ADMIN_REVOKED' } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Session', entityId: s.id.toString(), action: 'session.revoked', newValue: { userId: s.userId.toString() }, isSensitive: true } });
    return { revoked: true };
  }

  @Post('geo/countries')
  @RequirePermission('geo.manage')
  async createCountry(@Body() dto: CountryDto, @CurrentUser() p: Principal) {
    const c = await this.prisma.country.create({ data: { iso2: dto.iso2.toUpperCase(), iso3: dto.iso3.toUpperCase(), name: dto.name.trim(), currency: dto.currency.toUpperCase(), dialCode: dto.dialCode, timezone: dto.timezone ?? 'UTC', isActive: false } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Country', entityId: String(c.id), action: 'country.created', newValue: { iso2: c.iso2 } } });
    // Inactive until cities and zones exist, or it appears in address entry with nothing behind it.
    return { id: c.id, iso2: c.iso2, is_active: false, note: 'Add cities and zones, then enable it.' };
  }

  @Delete('geo/zones/:id')
  @RequirePermission('geo.manage')
  async deleteZone(@Param('id') id: string, @CurrentUser() p: Principal) {
    // Retired rules still reference the zone (kept for charge-line history),
    // and its cities would silently become unquotable — both block deletion.
    const [inUse, cities] = await Promise.all([
      this.prisma.pricingRule.count({ where: { zoneId: intId(id) } }),
      this.prisma.city.count({ where: { zoneId: intId(id) } }),
    ]);
    if (inUse) throw new BadRequestException({ code: 'ZONE_IN_USE', message: `${inUse} rate rule(s) (including retired history) reference this zone.` });
    if (cities) throw new BadRequestException({ code: 'ZONE_HAS_CITIES', message: `${cities} cities are mapped to this zone. Re-map them first.` });
    await this.prisma.zone.delete({ where: { id: intId(id) } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Zone', entityId: id, action: 'zone.deleted' } });
    return { deleted: true };
  }

  @Patch('sellers/:id/documents/:docId')
  @RequirePermission('seller.approve')
  async reviewDocument(@Param('id') id: string, @Param('docId') docId: string, @Body() body: DocumentReviewDto, @CurrentUser() p: Principal) {
    if (body.status === 'REJECTED' && !body.rejectReason?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Say why the document was rejected — the seller sees this' });
    // Loaded through the seller in the URL: a document id alone must not let
    // a reviewer approve paperwork belonging to a different merchant.
    const doc = await this.prisma.sellerDocument.findFirst({ where: { id: bigIntId(docId, 'docId'), sellerId: intId(id) } });
    if (!doc) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Document not found for this seller' });
    const d = await this.prisma.sellerDocument.update({ where: { id: doc.id }, data: { status: body.status, rejectReason: body.status === 'REJECTED' ? body.rejectReason!.trim() : null, reviewedBy: BigInt(p.userId), reviewedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'SellerDocument', entityId: d.id.toString(), action: `document.${body.status.toLowerCase()}`, newValue: { sellerId: id, type: d.type, reason: body.rejectReason } } });
    return { id: d.id.toString(), status: d.status };
  }

  /**
   * `order.update` rather than `recipient.read`: editing who a parcel goes to
   * is the same act as editing the shipment (which already requires it), and
   * a read permission must never unlock a write. There is no dedicated
   * recipient-update permission in the catalogue.
   */
  @Patch('recipients/:id/details')
  @RequirePermission('order.update')
  async editRecipient(@Param('id') id: string, @Body() body: RecipientEditDto, @CurrentUser() p: Principal) {
    const c = await this.prisma.recipient.update({ where: { id: bigIntId(id) }, data: { name: body.name?.trim(), email: body.email === undefined ? undefined : (body.email.trim().toLowerCase() || null) } });
    await this.prisma.auditLog.create({ data: { companyId: 1, actorUserId: BigInt(p.userId), entityType: 'Recipient', entityId: c.id.toString(), action: 'recipient.updated', newValue: { name: c.name, email: c.email } } });
    return { id: c.id.toString(), name: c.name, email: c.email };
  }
}
