import { Throttle } from '@nestjs/throttler';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Param, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import {
  IsDefined, IsBoolean, IsIn, IsInt, IsNotEmpty, IsNumber, IsNumberString, IsOptional, IsPositive, IsString,
  Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SHIPMENT_STATUSES } from '@avc/shared-types';
import { AuthGuard, PermissionGuard, SellerSurfaceGuard } from '../../common/guards.js';
import { CurrentUser, Idempotent, RequirePermission } from '../../common/decorators.js';
import { IsMinorAmount, minorOr, searchTerm } from '../../common/validators.js';
import type { Principal } from '../identity/authorization.js';
import { OrdersService } from './orders.service.js';
import { SellerService } from '../seller/seller.service.js';
import { PageQuery, paged, pageParams } from '../../common/pagination.js';
import { PrismaService } from '../../common/prisma.service.js';
import { WaybillsService } from '../waybills/waybills.service.js';
import { streamWaybill } from '../waybills/waybills.controller.js';
import { assertBranchAllowed, branchScopeOf } from '../../common/branch-scope.js';
import { MAX_DOCUMENT_BYTES, type UploadLike } from '../../common/file-store.js';

// Exported so the admin "book on behalf of a seller" endpoint validates the
// same shape with the same rules — one DTO, one set of limits.

export class DestinationDto {
  @IsString() @IsNotEmpty() @MaxLength(200) line1!: string;
  @IsOptional() @IsString() @MaxLength(200) line2?: string;
  /** Domestic: a city we know. International: countryId + city instead. */
  @IsOptional() @IsInt() @IsPositive() cityId?: number;
  @IsOptional() @IsInt() @IsPositive() countryId?: number;
  @IsOptional() @IsString() @MaxLength(120) city?: string;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @IsOptional() @IsString() @MaxLength(200) landmark?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
}

/** The party a parcel is delivered to. */
export class RecipientDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(20) phone!: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
}

/**
 * The party that hands the parcel over. Either `id` — a row already on this
 * seller's customer list — or a name and phone, which is looked up by phone and
 * created if it is new.
 */
export class OrderCustomerDto {
  @IsOptional() @IsNumberString() id?: string;
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(30) nic?: string;
  @IsOptional() @IsString() @MaxLength(200) addressLine1?: string;
  @IsOptional() @IsInt() @IsPositive() cityId?: number;
}

export class ParcelDto {
  @IsInt() @Min(1) @Max(100_000) weightGrams!: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000) lengthCm?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000) widthCm?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000) heightCm?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) pieces?: number;
  @IsOptional() @IsMinorAmount() declaredValueMinor?: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsBoolean() isFragile?: boolean;
}

export class QuoteDto {
  @IsInt() @IsPositive() branchId!: number;
  @IsOptional() @IsInt() @IsPositive() destCityId?: number;
  @IsOptional() @IsInt() @IsPositive() destCountryId?: number;
  @IsInt() @Min(1) @Max(100_000) weightGrams!: number;
  @IsOptional() @IsMinorAmount() codAmountMinor?: string;
  @IsOptional() @IsMinorAmount() declaredValueMinor?: string;
}

export class CreateOrderDto {
  @IsInt() @IsPositive() branchId!: number;
  /**
   * Omitted only to park a booking nothing can price — a delivery town that
   * is not on the list yet. The server still refuses to park a route it can
   * quote, so leaving this out is never a way around choosing a carrier.
   */
  @IsOptional() @IsInt() @IsPositive() courierServiceId?: number;
  @IsOptional() @ValidateNested() @Type(() => RecipientDto) recipient?: RecipientDto;
  /**
   * The sender — unless `recipient` is absent, in which case this is the
   * recipient. See `partiesOf`.
   */
  @IsOptional() @ValidateNested() @Type(() => OrderCustomerDto) customer?: OrderCustomerDto;
  @IsDefined() @ValidateNested() @Type(() => DestinationDto) destination!: DestinationDto;
  @IsDefined() @ValidateNested() @Type(() => ParcelDto) parcel!: ParcelDto;
  @IsOptional() @IsMinorAmount() codAmountMinor?: string;
  /**
   * Who hands over the delivery charge. Left out means this seller's own
   * terms decide, which is what every client did before the field existed.
   */
  @IsOptional() @IsIn(['SENDER', 'RECIPIENT']) deliveryPayer?: 'SENDER' | 'RECIPIENT';
  @IsOptional() @IsString() @MaxLength(64) sellerReference?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/**
 * Splits the two parties out of a booking body.
 *
 * Builds of the seller app shipped before 2026-09 send `customer: {name,
 * phone}` meaning the party the parcel goes TO — the field was named before
 * the platform distinguished sender from receiver. Newer clients send
 * `recipient` for that and use `customer` for the party the parcel comes FROM.
 *
 * The presence of `recipient` is what tells the two apart. An installed APK
 * keeps booking, and no receiver is ever silently filed as a sender.
 */
export function partiesOf(dto: CreateOrderDto): {
  recipient: { name: string; phone: string; email?: string | null };
  customer: {
    id?: bigint | null; name?: string | null; phone?: string | null; email?: string | null;
    nic?: string | null; addressLine1?: string | null; cityId?: number | null;
  } | null;
} {
  if (!dto.recipient) {
    const legacy = dto.customer;
    if (!legacy?.name || !legacy?.phone) {
      throw new BadRequestException({ code: 'RECIPIENT_REQUIRED', message: 'A delivery needs a recipient name and phone number' });
    }
    return { recipient: { name: legacy.name, phone: legacy.phone, email: legacy.email ?? null }, customer: null };
  }
  const c = dto.customer;
  return {
    recipient: dto.recipient,
    customer: c && (c.id || c.name || c.phone)
      ? {
        id: c.id != null ? BigInt(c.id) : null,
        name: c.name ?? null, phone: c.phone ?? null, email: c.email ?? null,
        nic: c.nic ?? null, addressLine1: c.addressLine1 ?? null, cityId: c.cityId ?? null,
      }
      : null,
  };
}

class ShipmentsQuery extends PageQuery {
  @IsOptional() @IsIn(SHIPMENT_STATUSES) status?: string;
}

export class ReceiptQuery {
  /** `1` stamps the receipt as a reprint, so two copies cannot pass as two parcels. */
  @IsOptional() @IsIn(['0', '1']) reprint?: string;
}

/** A roll printer asks for the same document laid out for its paper. */
export class PrintDocQuery {
  @IsOptional() @IsIn(['0', '1']) reprint?: string;
  /** Millimetres of paper. 58 is the pocket printer; 80 is the counter one. */
  @IsOptional() @IsIn(['58', '80']) width?: string;
}

export class ReceiptSmsDto {
  /** Overrides the sender's stored number for this one message. Never saved. */
  @IsOptional() @IsString() @MaxLength(20) to?: string;
}

export class EbillDto {
  /** Sends this one message somewhere other than the customer's number. Never saved. */
  @IsOptional() @IsString() @MaxLength(20) to?: string;
  /** Also text the person the parcel is going to. */
  @IsOptional() @IsBoolean() recipient?: boolean;
}

/**
 * The seller's view of a quote.
 *
 * A seller is told what the delivery costs them and what they earn on it. What
 * the carrier charges us, and what the platform keeps on top of that, is our
 * commercial position with that carrier: it never leaves the admin surface,
 * which has its own shaper carrying the full breakdown.
 */
export function sellerQuoteView(result: Awaited<ReturnType<OrdersService['quote']>>) {
  return {
    options: result.options.map((option) => ({
      courier_id: option.courierId,
      service_id: option.serviceId,
      courier_name: option.courierName,
      service_name: option.serviceName,
      transit_hours: { min: option.transitHours[0], max: option.transitHours[1] },
      customer_charge_minor: option.quote.customerCharge.minor.toString(),
      currency: option.quote.customerCharge.currency,
      breakdown: {
        delivery_charge_minor: option.quote.customerCharge.minor.toString(),
        seller_margin_minor: option.quote.sellerMargin.minor.toString(),
        fees_minor: option.quote.fees.minor.toString(),
      },
    })),
    excluded: result.excluded,
  };
}

/** One shape for the seller's account, used by their own surface and by staff. */
export function accountView(account: Awaited<ReturnType<OrdersService['sellerAccount']>>, defaultPayer?: 'SENDER' | 'RECIPIENT') {
  return {
    currency: account.balance.currency,
    // The booking form opens on this. Sent with the account so a form needs
    // one request rather than two before it can be drawn.
    default_payer: defaultPayer ?? null,
    // Positive means we owe them; negative means they owe us. The sign is
    // spelled out rather than left for the reader to infer from a label.
    balance_minor: account.balance.minor.toString(),
    outstanding_minor: account.outstanding.minor.toString(),
    // The balance split in two: what is posted (and so payable — the same as
    // the statement's closing) and what rides on parcels still on the road.
    // A shop is asked to pay `due_now`, never `outstanding`.
    payable_now_minor: account.payableNow.minor.toString(),
    due_now_minor: account.dueNow.minor.toString(),
    on_the_way_minor: account.inFlight.minor.toString(),
    credit_limit_minor: account.creditLimit.minor.toString(),
    available_minor: account.available ? account.available.minor.toString() : null,
    has_limit: account.available != null,
    blocked: account.blocked,
    // Cash the shop took across the counter and is holding for us. Most of an
    // outstanding balance on a shop that never took credit is this.
    counter_cash: {
      collected_minor: account.counterCash.collected.minor.toString(),
      yours_minor: account.counterCash.yours.minor.toString(),
      owed_minor: account.counterCash.owed.minor.toString(),
      // Of that, already handed in, and what is still in the till.
      paid_in_minor: account.counterCash.paidIn.minor.toString(),
      still_held_minor: account.counterCash.stillHeld.minor.toString(),
    },
    breakdown: {
      delivery_charges_minor: account.breakdown.deliveryCharges.minor.toString(),
      seller_margin_minor: account.breakdown.sellerMargin.minor.toString(),
      service_fees_minor: account.breakdown.serviceFees.minor.toString(),
      cod_collected_minor: account.breakdown.codCollected.minor.toString(),
      adjustments_minor: account.breakdown.adjustments.minor.toString(),
      // Negative: what the last statement could not pay and the next one will.
      carry_forward_minor: account.breakdown.carryForward.minor.toString(),
    },
  };
}

@Controller('v1/seller')
@UseGuards(AuthGuard, SellerSurfaceGuard, PermissionGuard)
export class SellerOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly seller: SellerService,
    private readonly waybills: WaybillsService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Rate comparison. Every eligible carrier with the seller's own breakdown,
   * plus the reason each excluded carrier did not qualify.
   */
  @Post('quotes')
  @RequirePermission('order.create')
  async quote(@CurrentUser() principal: Principal, @Body() dto: QuoteDto) {
    const result = await this.orders.quote({
      sellerId: this.sellerIdOf(principal),
      branchId: dto.branchId,
      destCityId: dto.destCityId ?? null,
      destCountryId: dto.destCountryId ?? null,
      weightGrams: dto.weightGrams,
      codAmountMinor: minorOr(dto.codAmountMinor, 0n, 'codAmountMinor'),
      declaredValueMinor: minorOr(dto.declaredValueMinor, 0n, 'declaredValueMinor'),
    });

    return sellerQuoteView(result);
  }

  @Post('orders')
  @Idempotent()
  @RequirePermission('order.create')
  async create(@CurrentUser() principal: Principal, @Body() dto: CreateOrderDto) {
    assertBranchAllowed(principal, dto.branchId);
    const parties = partiesOf(dto);
    return this.orders.createOrDraft({
      sellerId: this.sellerIdOf(principal),
      branchId: dto.branchId,
      courierServiceId: dto.courierServiceId ?? null,
      recipient: parties.recipient,
      customer: parties.customer,
      destination: { ...dto.destination, cityName: dto.destination.city ?? null },
      parcel: {
        ...dto.parcel,
        declaredValueMinor: minorOr(dto.parcel.declaredValueMinor, 0n, 'parcel.declaredValueMinor'),
      },
      codAmountMinor: minorOr(dto.codAmountMinor, 0n, 'codAmountMinor'),
      deliveryPayer: dto.deliveryPayer ?? null,
      sellerReference: dto.sellerReference ?? null,
      notes: dto.notes ?? null,
      createdBy: BigInt(principal.userId),
    });
  }

  /**
   * The seller's running account: what they owe us, what credit is left, and
   * the parts the number is made of.
   *
   * Shown on the booking form, because a seller who is about to be refused
   * should see it coming rather than discover it with a customer at the
   * counter.
   */
  @Get('account')
  @RequirePermission('shipment.read')
  async account(@CurrentUser() principal: Principal) {
    const sellerId = this.sellerIdOf(principal);
    const [account, defaultPayer] = await Promise.all([
      this.orders.sellerAccount(sellerId),
      this.orders.defaultPayerFor(sellerId),
    ]);
    return accountView(account, defaultPayer);
  }

  // ── Read surfaces ───────────────────────────────────────────────────────

  @Get('dashboard')
  @RequirePermission('order.read')
  dashboard(@CurrentUser() principal: Principal) {
    return this.seller.dashboard(this.sellerIdOf(principal));
  }

  @Get('shipments')
  @RequirePermission('shipment.read')
  async shipments(
    @CurrentUser() principal: Principal,
    @Query() query: ShipmentsQuery,
  ) {
    const { skip, take, page, perPage } = pageParams(query);
    const { rows, total } = await this.seller.listShipments(
      this.sellerIdOf(principal), { status: query.status, q: searchTerm(query.q) }, skip, take, branchScopeOf(principal),
    );
    return paged(rows, total, page, perPage);
  }

  @Get('shipments/:trackingNumber')
  @RequirePermission('shipment.read')
  shipment(@CurrentUser() principal: Principal, @Param('trackingNumber') trackingNumber: string) {
    return this.seller.shipmentDetail(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal));
  }

  /** Printable label. Served as HTML so it prints from any browser today. */
  @Get('shipments/:trackingNumber/label')
  @RequirePermission('label.print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  label(@CurrentUser() principal: Principal, @Param('trackingNumber') trackingNumber: string) {
    return this.seller.labelHtml(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal));
  }

  /**
   * The counter receipt — what the customer who handed the parcel over walks
   * out with. Opened in a tab from the Print bill button and printed from
   * there, so an 80 mm roll and an A4 sheet both work with no driver.
   */
  @Get('shipments/:trackingNumber/receipt')
  @RequirePermission('shipment.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  receipt(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Query() query: ReceiptQuery,
  ) {
    return this.seller.receiptHtml(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), {
      reprint: query.reprint === '1',
    });
  }

  /**
   * The receipt as printer-independent blocks, for a Bluetooth roll printer.
   *
   * The app turns these into ESC/POS bytes. The layout — wording, column
   * widths, wrapping, what is bold — stays here, so changing it is a deploy
   * rather than a release on the Play Store.
   */
  @Get('shipments/:trackingNumber/receipt/print')
  @RequirePermission('shipment.read')
  receiptPrintDoc(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Query() query: PrintDocQuery,
  ) {
    return this.seller.receiptPrintDoc(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), {
      reprint: query.reprint === '1',
      widthMm: query.width === '80' ? 80 : 58,
    });
  }

  /** The label as blocks, for the shop whose only printer is the roll printer. */
  @Get('shipments/:trackingNumber/label/print')
  @RequirePermission('label.print')
  labelPrintDoc(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Query() query: PrintDocQuery,
  ) {
    return this.seller.labelPrintDoc(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), query.width === '80' ? 80 : 58);
  }

  // ═══ The carrier's own waybill ══════════════════════════════════════════

  /**
   * The waybill PDF the carrier issued, exactly as they issued it.
   *
   * Handed over as an attachment with a sandboxing policy, like every other
   * uploaded document: this file came from outside and a PDF can carry script.
   * The app fetches these bytes and rasterises them itself.
   */
  @Get('shipments/:trackingNumber/waybill')
  @RequirePermission('label.print')
  async waybill(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Res() res: Response,
  ) {
    const { id, number } = await this.seller.ownedShipmentId(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal));
    await streamWaybill(this.waybills, this.prisma, id, number, res);
  }

  /**
   * The same waybill as print blocks, for a Bluetooth roll printer.
   *
   * Nothing of the carrier's page is rebuilt — the app rasterises it whole.
   * On paper too narrow for the carrier's own bars the document also carries
   * the same waybill number printed sideways, which is the only way a scanner
   * reaches it at 58 mm.
   */
  @Get('shipments/:trackingNumber/waybill/print')
  @RequirePermission('label.print')
  waybillPrintDoc(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Query() query: PrintDocQuery,
  ) {
    return this.seller.waybillPrintDoc(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), query.width === '80' ? 80 : 58);
  }

  /** Texts the same receipt to the sender. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('shipments/:trackingNumber/receipt/sms')
  @RequirePermission('shipment.read')
  smsReceipt(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Body() dto: ReceiptSmsDto,
  ) {
    return this.seller.smsReceipt(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), dto.to ?? null);
  }

  // ═══ E-bill and parcel photos ══════════════════════════════════════════

  /** The photos on a parcel, and the link to the bill that shows them. */
  @Get('shipments/:trackingNumber/photos')
  @RequirePermission('shipment.read')
  parcelPhotos(@CurrentUser() principal: Principal, @Param('trackingNumber') trackingNumber: string) {
    return this.seller.parcelPhotos(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal));
  }

  /**
   * One photo of the parcel, open, as it was handed over. Two at most.
   *
   * Whoever may book the parcel may photograph it: it is the last step of
   * the same booking, done by the same person at the same counter.
   */
  @Post('shipments/:trackingNumber/photos')
  @RequirePermission('order.create')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  addParcelPhoto(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @UploadedFile() file?: UploadLike,
  ) {
    return this.seller.addParcelPhoto(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), file, BigInt(principal.userId));
  }

  /** Texts the e-bill link to the customer — and the recipient, when asked. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('shipments/:trackingNumber/ebill')
  @RequirePermission('shipment.read')
  sendEbill(
    @CurrentUser() principal: Principal,
    @Param('trackingNumber') trackingNumber: string,
    @Body() dto: EbillDto,
  ) {
    return this.seller.sendEbill(this.sellerIdOf(principal), trackingNumber, branchScopeOf(principal), { to: dto.to ?? null, recipient: dto.recipient === true });
  }

  /**
   * The seller's own parked bookings.
   *
   * A booking that went in at their counter and then appeared nowhere is the
   * same problem as losing it. These are not shipments — no tracking number,
   * no price — so they are their own list rather than rows in the shipment
   * table pretending to be parcels.
   */
  @Get('order-drafts')
  @RequirePermission('shipment.read')
  async orderDrafts(@CurrentUser() principal: Principal) {
    const branchIds = branchScopeOf(principal);
    const rows = await this.orders.sellerDrafts(this.sellerIdOf(principal), branchIds);
    return rows;
  }

  /** The parcels the counter-cash figure is made of, so a shop can check its till against it. */
  @Get('counter-cash')
  @RequirePermission('shipment.read')
  counterCash(@CurrentUser() principal: Principal) {
    return this.orders.counterCashParcels(this.sellerIdOf(principal), branchScopeOf(principal));
  }

  @Get('branches')
  @RequirePermission('shipment.read')
  branches(@CurrentUser() principal: Principal) {
    return this.seller.branches(this.sellerIdOf(principal));
  }

  @Get('cod')
  @RequirePermission('cod.read')
  async cod(@CurrentUser() principal: Principal, @Query() query: PageQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const result = await this.seller.cod(this.sellerIdOf(principal), skip, take, branchScopeOf(principal));
    return { ...paged(result.rows, result.total, page, perPage), summary: result.summary };
  }

  private sellerIdOf(principal: Principal): number {
    if (principal.sellerId == null) {
      // An admin hitting a seller route has no merchant context. Failing here
      // with a clear code beats silently defaulting to some seller.
      throw new ForbiddenException({
        code: 'NOT_A_SELLER_USER',
        message: 'This endpoint requires a seller account',
      });
    }
    return principal.sellerId;
  }
}
