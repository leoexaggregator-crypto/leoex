import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CUSTOMER_FEE_TYPES, customerChargeOf, sumTypes } from '../../common/charges.js';
import { colomboBoundaries } from '../../common/dates.js';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { renderLabelHtml, type LabelData } from '../labels/label-template.js';
import { renderReceiptHtml, receiptSmsText, type ReceiptCharge, type ReceiptData } from '../labels/receipt-template.js';
import { customerCarrierView } from '../labels/carrier-disclosure.js';
import { statusPhotosByEvent } from '../tracking/status-photos.js';
import { MAX_PARCEL_PHOTOS, PARCEL_PHOTO_MIMES, ebillPhotoPath, ebillTokenMatches, ebillUrl } from '../labels/ebill.js';
import { assertDocumentUpload, persistUpload, deleteObject, type UploadLike } from '../../common/file-store.js';
import { buildLabelDoc, buildReceiptDoc, buildWaybillDoc, paperProfile, type PaperWidth, type PrintDoc } from '../labels/print-doc.js';
import type { WaybillFields } from '../waybills/waybill-fields.js';
import { money } from '@avc/money';
import { parcelMoney } from '../../common/parcel-money.js';
import { parcelEarning } from '../settlement/earnings.js';
import { PARCEL_SELECT, toParcel, type ParcelRow } from '../settlement/earnings.service.js';
import { readOutboundLegBilling } from '../settlement/return-policy.js';

/**
 * Whether a seller may print this parcel's label yet.
 *
 * A carrier that issues its own waybill — Daraz Express, and every third party
 * like it — will not accept a parcel whose label does not carry that number.
 * We cannot invent it: it exists only once their system issues one, and it
 * reaches us by hand, so the label waits until platform staff record it.
 */
export function labelReady(
  courier: { requireAwbForLabel: boolean } | null,
  externalRefs: readonly { awb: string }[],
): boolean {
  if (!courier?.requireAwbForLabel) return true;
  return externalRefs.length > 0;
}

/** Human labels for the fee lines a customer may see, when the line has no description of its own. */
const FEE_LABELS: Readonly<Record<string, string>> = {
  PICKUP_FEE: 'Pickup fee',
  INSURANCE_FEE: 'Insurance',
  PACKAGING_FEE: 'Packaging',
  REATTEMPT_FEE: 'Re-attempt fee',
  TAX: 'Tax',
  DISCOUNT: 'Discount',
};

const AWB_PENDING = 'The carrier has not issued the waybill for this parcel yet. Our team records it as soon as the carrier sends it, and the label becomes printable — you will get a notification.';

/** Receipt/e-bill texts allowed per parcel in 24 hours. */
const SMS_PER_PARCEL_PER_DAY = 6;
/** Texts per shop in 24 hours to numbers that are neither the sender's nor the recipient's on the booking. */
const SMS_FREE_NUMBERS_PER_DAY = 50;
const samePhone = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const x = (a ?? '').replace(/\D/g, '').slice(-9);
  return x.length === 9 && x === (b ?? '').replace(/\D/g, '').slice(-9);
};

@Injectable()
export class SellerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: TrackingNumberService,
    private readonly notifications: NotificationsService,
  ) {}

  async dashboard(sellerId: number) {
    // Day and month boundaries in Sri Lanka time (UTC+05:30), not UTC — the
    // dashboard is read by people in Colombo.
    const { today, monthStart } = colomboBoundaries();

    const scope = { order: { sellerId } };
    const [todayCount, byStatus, codPending, codCollected, finished, inFlight, billing, openReturns] = await Promise.all([
      this.prisma.shipment.count({ where: { ...scope, createdAt: { gte: today } } }),
      this.prisma.shipment.groupBy({ by: ['status'], where: scope, _count: true }),
      this.prisma.codTransaction.aggregate({
        where: { sellerId, status: { in: ['PENDING', 'COLLECTED', 'IN_REMITTANCE', 'DISPUTED'] } },
        _sum: { expectedMinor: true }, _count: true,
      }),
      this.prisma.codTransaction.aggregate({
        where: { sellerId, status: { in: ['REMITTED', 'SETTLED', 'WRITTEN_OFF'] } },
        _sum: { collectedMinor: true },
      }),
      // What the shop *earned* this month, on the Earnings screen's basis: a
      // parcel counts on the day it is delivered (or came back), not the day
      // it was booked. Summing SELLER_MARGIN lines by booking date, as this
      // did before, showed a profit on parcels still on the road and on
      // parcels that later failed — a different number from Earnings for the
      // same month, which read as "the profit is wrong".
      this.prisma.shipment.findMany({
        where: {
          ...scope,
          OR: [
            { deliveredAt: { gte: monthStart } },
            { deliveredAt: null, status: { in: ['RETURNED', 'FAILED', 'CANCELLED'] }, OR: [{ lastEventAt: { gte: monthStart } }, { lastEventAt: null, updatedAt: { gte: monthStart } }] },
          ],
        },
        select: PARCEL_SELECT,
      }),
      this.prisma.shipment.findMany({
        where: { ...scope, deliveredAt: null, status: { notIn: ['CANCELLED', 'RETURNED', 'FAILED'] } },
        select: { chargeLines: { select: { type: true, amountMinor: true } } },
      }),
      readOutboundLegBilling(this.prisma),
      this.prisma.returnRequest.count({
        where: { status: { in: ['REQUESTED', 'ACCEPTED', 'RETURNING'] }, shipment: scope },
      }),
    ]);

    let earned = 0n; let commission = 0n; let costs = 0n; let deliveredThisMonth = 0;
    for (const row of finished as ParcelRow[]) {
      const e = parcelEarning(toParcel(row), billing);
      if (!e) continue;
      if (e.outcome === 'DELIVERED') deliveredThisMonth += 1;
      commission += e.commission; costs += e.codFee + e.returnCost;
      earned += e.commission - e.codFee - e.returnCost;
    }
    const onTheWay = inFlight.reduce((acc, s) => acc + sumTypes(s.chargeLines, ['SELLER_MARGIN']), 0n);

    const counts = Object.fromEntries(byStatus.map((s) => [s.status, s._count]));
    const sum = (...keys: string[]) => keys.reduce((acc, k) => acc + (counts[k] ?? 0), 0);

    return {
      today: { created: todayCount },
      pipeline: {
        awaiting_pickup: sum('CREATED', 'CONFIRMED', 'PICKUP_REQUESTED'),
        in_transit: sum('PICKED_UP', 'PROCESSING', 'IN_TRANSIT', 'AT_HUB'),
        out_for_delivery: sum('OUT_FOR_DELIVERY'),
        delivered: sum('DELIVERED'),
        failed: sum('FAILED', 'DELIVERY_ATTEMPTED'),
        returned: sum('RETURNED', 'RETURNING', 'RETURN_REQUESTED'),
      },
      money: {
        // Pending is money the platform is holding or chasing; it is not yet
        // payable, and the dashboard says so rather than implying a balance.
        cod_pending_minor: (codPending._sum.expectedMinor ?? 0n).toString(),
        cod_pending_count: codPending._count,
        cod_settled_minor: (codCollected._sum.collectedMinor ?? 0n).toString(),
        // Kept under its old name for app builds in the field; same basis as
        // `/v1/seller/earnings` for the current month.
        margin_this_month_minor: earned.toString(),
        earned_this_month_minor: earned.toString(),
        commission_this_month_minor: commission.toString(),
        costs_this_month_minor: costs.toString(),
        delivered_this_month: deliveredThisMonth,
        on_the_way_minor: onTheWay.toString(),
        on_the_way_parcels: inFlight.length,
      },
      action_required: { open_returns: openReturns },
      by_status: byStatus.map((s) => ({
        status: s.status, label: STATUS_META[s.status as ShipmentStatus].label, count: s._count,
      })),
    };
  }

  async listShipments(sellerId: number, filters: { status?: string; q?: string }, skip: number, take: number, branchIds: number[] | null = null) {
    // The seller id comes from the authenticated principal, never from the
    // query string, so a crafted request cannot read another merchant's parcels.
    const where: Record<string, unknown> = { order: { sellerId, ...(branchIds ? { branchId: { in: branchIds } } : {}) } };
    if (filters.status) where.status = filters.status;
    // Prisma `contains` is parameterised, so this is not an injection path —
    // but `%` and `_` are LIKE wildcards and an unbounded term is an
    // unbounded scan. Strip the wildcards and cap the length here as well as
    // at the controller, so no future caller of this method skips it.
    const q = filters.q ? filters.q.replace(/[%_]/g, ' ').trim().slice(0, 80) : '';
    if (q) {
      where.OR = [
        { trackingNumber: { normalised: { contains: q.toUpperCase().replace(/[^A-Z0-9]/g, '') } } },
        { order: { recipient: { phone: { contains: q } } } },
        { order: { recipient: { name: { contains: q, mode: 'insensitive' } } } },
        { order: { customer: { phone: { contains: q } } } },
        { order: { customer: { name: { contains: q, mode: 'insensitive' } } } },
        { order: { sellerReference: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.shipment.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          trackingNumber: { select: { number: true } },
          courier: { select: { name: true, requireAwbForLabel: true } },
          destAddress: { select: { cityName: true, contactName: true } },
          order: { select: { sellerReference: true, recipient: { select: { name: true, phone: true } } } },
          chargeLines: { where: { type: 'SELLER_MARGIN' }, select: { amountMinor: true } },
          externalRefs: { where: { isActive: true, type: 'AWB' }, select: { awb: true } },
          cancellations: { where: { status: 'REQUESTED' }, select: { id: true }, take: 1 },
        },
      }),
      this.prisma.shipment.count({ where }),
    ]);

    return {
      rows: rows.map((s) => ({
        tracking_number: s.trackingNumber?.number,
        status: s.status,
        status_label: STATUS_META[s.status as ShipmentStatus].label,
        // The name this shop typed on this parcel. The recipient row is shared
        // by phone across every shop, so its name may be another shop's.
        recipient: s.destAddress.contactName ?? s.order.recipient.name,
        recipient_phone: s.order.recipient.phone,
        destination: s.destAddress.cityName,
        courier: s.courier?.name ?? null,
        cod_minor: s.codAmountMinor.toString(),
        // Two margin lines (revenue share + own uplift) or a reversal must net, not pick the first.
        my_margin_minor: s.chargeLines.reduce((a, l) => a + l.amountMinor, 0n).toString(),
        reference: s.order.sellerReference,
        // The list draws the Print button from this, so it never offers a
        // label the server would refuse.
        label_ready: labelReady(s.courier, s.externalRefs),
        cancel_requested: s.cancellations.length > 0,
        created_at: s.createdAt,
        eta_at: s.etaAt,
      })),
      total,
    };
  }

  private async ownedShipment(sellerId: number, trackingNumber: string, branchIds: number[] | null = null) {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });

    const shipment = await this.prisma.shipment.findUniqueOrThrow({
      where: { id: resolved.shipmentId },
      include: {
        trackingNumber: true,
        courier: { select: { name: true, discloseToCustomer: true, requireAwbForLabel: true } },
        service: { select: { name: true } },
        destAddress: { include: { country: { select: { name: true } } } },
        chargeLines: { orderBy: { id: 'asc' } },
        events: { orderBy: { occurredAt: 'desc' } },
        codTransaction: true,
        externalRefs: { where: { isActive: true } },
        // Newest first: the seller sees the answer to their last request, not
        // the first one they ever made.
        cancellations: { orderBy: { requestedAt: 'desc' }, take: 1 },
        order: {
          include: {
            recipient: true,
            customer: { select: { id: true, name: true, phone: true, nic: true, addressLine1: true } },
            branch: { include: { address: true } },
            seller: { select: { id: true, businessName: true, phone: true } },
          },
        },
      },
    });

    // Object-level ownership check. Holding `shipment.read` is not the same as
    // being allowed to read *this* shipment.
    if (shipment.order.sellerId !== sellerId) {
      throw new ForbiddenException({ code: 'OUT_OF_SCOPE', message: 'This shipment belongs to another seller' });
    }
    // Branch staff see their own branch's parcels only.
    if (branchIds && (shipment.order.branchId == null || !branchIds.includes(shipment.order.branchId))) {
      throw new ForbiddenException({ code: 'OUT_OF_SCOPE', message: 'This shipment belongs to another branch' });
    }
    return { shipment, number: resolved.number };
  }

  async shipmentDetail(sellerId: number, trackingNumber: string, branchIds: number[] | null = null) {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    const awbRefs = shipment.externalRefs.filter((r) => r.type === 'AWB');
    const printable = labelReady(shipment.courier, awbRefs);
    // A carrier that prints its own waybill is a carrier whose page must go on
    // the parcel instead of ours. The app offers it only once it is actually
    // here, so the button never leads to an apology.
    const waybill = await this.prisma.carrierWaybill.findUnique({
      where: { shipmentId: shipment.id },
      select: { awb: true, routingCode: true, createdAt: true },
    });
    const statusPhotos = await statusPhotosByEvent(this.prisma, number, shipment.events.map((e) => e.id));
    return {
      tracking_number: number,
      status: shipment.status,
      status_label: STATUS_META[shipment.status as ShipmentStatus].label,
      booking_state: shipment.bookingState,
      created_at: shipment.createdAt,
      eta_at: shipment.etaAt,
      delivered_at: shipment.deliveredAt,
      attempts: shipment.attempts,
      courier: shipment.courier?.name ?? null,
      service: shipment.service?.name ?? null,
      // Sellers see the carrier AWB; customers never do.
      external_awb: awbRefs[0]?.awb ?? null,
      label_ready: printable,
      label_pending_reason: printable ? null : AWB_PENDING,
      /** The carrier's own waybill, when one has been uploaded for this parcel. */
      carrier_waybill: waybill
        ? { awb: waybill.awb, routing_code: waybill.routingCode, uploaded_at: waybill.createdAt }
        : null,
      cancel_request: shipment.cancellations[0]
        ? {
          id: shipment.cancellations[0].id.toString(),
          status: shipment.cancellations[0].status,
          reason: shipment.cancellations[0].reason,
          requested_at: shipment.cancellations[0].requestedAt,
          decided_at: shipment.cancellations[0].decidedAt,
          decision_note: shipment.cancellations[0].decisionNote,
        }
        : null,
      // Who handed the parcel over. Null on orders booked before customers
      // were recorded.
      customer: shipment.order.customer ? {
        id: shipment.order.customer.id.toString(),
        name: shipment.order.customer.name,
        phone: shipment.order.customer.phone,
        nic: shipment.order.customer.nic,
        address: shipment.order.customer.addressLine1,
      } : null,
      recipient: {
        name: shipment.destAddress.contactName ?? shipment.order.recipient.name,
        // A per-delivery correction overrides the recipient's own number.
        phone: shipment.destAddress.contactPhone ?? shipment.order.recipient.phone,
        address: [
          shipment.destAddress.line1, shipment.destAddress.line2,
          shipment.destAddress.cityName, shipment.destAddress.postalCode,
        ].filter(Boolean).join(', '),
      },
      parcel: (() => {
        const m = parcelMoney({
          goodsMinor: shipment.order.codAmountMinor,
          collectAtDoorMinor: shipment.codAmountMinor,
          deliveryPayer: shipment.order.deliveryPayer === 'SENDER' ? 'SENDER' : 'RECIPIENT',
          chargeLines: shipment.chargeLines,
        });
        return {
          weight_grams: shipment.weightGrams, pieces: shipment.pieces,
          // What was measured and declared at booking. Read back so the seller
          // can check what they typed, and so support is looking at the same
          // numbers as the carrier's own form.
          // Per side, and null only when nothing at all was measured. A box with
          // two sides recorded is a data problem worth seeing, not one to hide:
          // suppressing it is what kept a whole seller's missing lengths invisible.
          dimensions_cm: shipment.lengthCm != null || shipment.widthCm != null || shipment.heightCm != null
            ? { l: shipment.lengthCm, w: shipment.widthCm, h: shipment.heightCm }
            : null,
          declared_value_minor: shipment.declaredValueMinor.toString(),
          is_fragile: shipment.isFragile,
          // What the rider is told to collect. Kept for older app builds.
          cod_minor: shipment.codAmountMinor.toString(),
          // …and what it is actually made of. The shop's sale and the delivery
          // charge are different money; merging them under one word is what
          // made a statement unreadable.
          goods_minor: m.goodsMinor.toString(),
          delivery_at_door_minor: m.deliveryAtDoorMinor.toString(),
          delivery_charge_minor: m.deliveryChargeMinor.toString(),
          paid_at_counter_minor: m.paidAtCounterMinor.toString(),
          your_margin_minor: m.sellerMarginMinor.toString(),
        };
      })(),
      // Who paid for the delivery, so support can answer the question without
      // reconstructing it from two amounts.
      delivery_payer: shipment.order.deliveryPayer,
      // The delivery charge as one number, plus the lines that touch the
      // seller's money — their margin, the COD fee, a return fee. The
      // platform's own cut stays inside the total.
      customer_charge_minor: customerChargeOf(shipment.chargeLines).toString(),
      charges: shipment.chargeLines
        .filter((c) => c.payer === 'SELLER' || c.payee === 'SELLER')
        .map((c) => ({
          type: c.type, amount_minor: c.amountMinor.toString(),
          payer: c.payer, payee: c.payee, description: c.description,
        })),
      cod: shipment.codTransaction
        ? { expected_minor: shipment.codTransaction.expectedMinor.toString(), status: shipment.codTransaction.status }
        : null,
      // A status the operator corrected is struck out on their side only.
      timeline: shipment.events.filter((e) => !e.supersededAt).map((e) => ({
        status: e.internalStatus,
        label: STATUS_META[e.internalStatus as ShipmentStatus].label,
        description: e.description, location: e.locationText, at: e.occurredAt,
        photos: statusPhotos.get(e.id.toString()) ?? [],
      })),
    };
  }

  /**
   * Admin print: same renderer, no ownership check — the admin surface guard
   * already ran — and no waybill gate. Staff print to diagnose, and are the
   * ones who would record the missing number anyway.
   */
  async labelHtmlUnscoped(trackingNumber: string): Promise<string> {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findUniqueOrThrow({ where: { id: resolved.shipmentId }, select: { order: { select: { sellerId: true } } } });
    return this.labelHtml(s.order.sellerId, trackingNumber, null, true);
  }

  /**
   * Everything the label needs, and the record that it was printed.
   *
   * Shared by the sheet renderer and the roll-printer one, so a 58 mm strip
   * and an A6 label are never built from two different readings of the same
   * shipment — and so a print counts as a print either way.
   */
  private async labelData(sellerId: number, trackingNumber: string, branchIds: number[] | null, skipAwbGate: boolean): Promise<LabelData> {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    if (!skipAwbGate && !labelReady(shipment.courier, shipment.externalRefs.filter((r) => r.type === 'AWB'))) {
      throw new BadRequestException({ code: 'AWB_PENDING', message: AWB_PENDING });
    }
    const branchAddress = shipment.order.branch?.address;

    const data: LabelData = {
      trackingNumber: number,
      platformName: 'LeoEx',
      serviceName: shipment.service?.name ?? 'Standard Delivery',
      recipient: {
        name: shipment.destAddress.contactName ?? shipment.order.recipient.name ?? 'Recipient',
        phone: shipment.order.recipient.phone,
        line1: shipment.destAddress.line1,
        line2: shipment.destAddress.line2,
        city: shipment.destAddress.cityName,
        district: shipment.destAddress.district,
        postalCode: shipment.destAddress.postalCode,
        country: shipment.destAddress.country?.name ?? 'Sri Lanka',
      },
      sender: {
        name: shipment.order.seller.businessName,
        phone: shipment.order.seller.phone,
        line1: branchAddress?.line1 ?? '',
        city: branchAddress?.cityName ?? '',
        district: branchAddress?.district ?? null,
        postalCode: branchAddress?.postalCode ?? null,
      },
      customer: shipment.order.customer
        ? { name: shipment.order.customer.name, phone: shipment.order.customer.phone }
        : null,
      branchName: shipment.order.branch?.name ?? null,
      cod: shipment.codAmountMinor > 0n ? money(shipment.codAmountMinor, shipment.currency) : null,
      weightGrams: shipment.weightGrams,
      pieces: shipment.pieces,
      dimensionsCm: shipment.lengthCm && shipment.widthCm && shipment.heightCm
        ? { l: shipment.lengthCm, w: shipment.widthCm, h: shipment.heightCm } : null,
      courierName: shipment.courier?.name ?? null,
      externalAwb: shipment.externalRefs.find((r) => r.type === 'AWB')?.awb ?? null,
      isFragile: shipment.isFragile,
      handlingNotes: shipment.handlingNotes,
      printedAt: new Date(),
      currencySymbol: 'Rs.',
    };

    await this.prisma.shipmentLabel.upsert({
      where: { shipmentId_format_version: { shipmentId: shipment.id, format: 'PDF_4X6', version: 1 } },
      update: { printedCount: { increment: 1 }, lastPrintedAt: new Date() },
      create: { shipmentId: shipment.id, fileId: 0n, format: 'PDF_4X6', version: 1, printedCount: 1, lastPrintedAt: new Date() },
    });

    return data;
  }

  /** Renders the printable label. Same renderer the PDF pipeline will use. */
  async labelHtml(sellerId: number, trackingNumber: string, branchIds: number[] | null = null, skipAwbGate = false): Promise<string> {
    return renderLabelHtml(await this.labelData(sellerId, trackingNumber, branchIds, skipAwbGate), 'PDF_4X6');
  }

  /**
   * The same label as blocks for a Bluetooth roll printer.
   *
   * The waybill gate still applies: a strip printed before the carrier issued
   * its number is the same unusable parcel it is on a sheet.
   */
  async labelPrintDoc(sellerId: number, trackingNumber: string, branchIds: number[] | null = null, widthMm: PaperWidth = 58): Promise<PrintDoc> {
    return buildLabelDoc(await this.labelData(sellerId, trackingNumber, branchIds, false), widthMm);
  }

  // ═══ Counter receipt ════════════════════════════════════════════════════

  /**
   * Everything the receipt needs, gathered once.
   *
   * The label and the receipt read the same shipment but answer different
   * questions — one tells a rider where to go, the other tells a customer what
   * they were charged — so the receipt gets its own shaper rather than a
   * second mode bolted onto the label.
   */
  private async receiptData(sellerId: number, trackingNumber: string, branchIds: number[] | null, opts: { reprint?: boolean; issuedBy?: string | null } = {}): Promise<ReceiptData> {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    const currency = shipment.currency;
    const companyName = (await this.setting('company.name', 'LEOEX')) ?? 'LEOEX';
    const companyPhone = await this.setting('company.phone', null);

    // The lines a customer is entitled to see: what makes up the delivery
    // charge. What the carrier costs us and what the platform keeps are the
    // same number to them and our commercial position to everyone else, so
    // freight and platform margin are printed as one "Delivery charge" line.
    const lines = shipment.chargeLines;
    const deliveryMinor = customerChargeOf(lines) - sumTypes(lines, [...CUSTOMER_FEE_TYPES]);
    const charges: ReceiptCharge[] = [{ label: 'Delivery charge', amount: money(deliveryMinor, currency) }];
    for (const line of lines) {
      if (!CUSTOMER_FEE_TYPES.includes(line.type as (typeof CUSTOMER_FEE_TYPES)[number])) continue;
      if (line.amountMinor === 0n) continue;
      charges.push({ label: line.description ?? FEE_LABELS[line.type] ?? line.type.replace(/_/g, ' ').toLowerCase(), amount: money(line.amountMinor, currency), isDetail: true });
    }

    const totalCharge = customerChargeOf(lines);
    // Who pays is recorded on the order, so the receipt states it rather than
    // inferring it from the amounts. Inference breaks on a free delivery,
    // where a recipient-paid parcel collects exactly the goods and would read
    // as sender-paid — and a receipt that bills someone twice is worse than
    // no receipt.
    const collectMinor = shipment.codAmountMinor;
    const deliveryPaidByRecipient = shipment.order.deliveryPayer === 'RECIPIENT';
    const branchAddress = shipment.order.branch?.address;

    return {
      trackingNumber: number,
      companyName,
      companyPhone,
      branchName: shipment.order.branch?.name ?? null,
      branchAddress: branchAddress ? [branchAddress.line1, branchAddress.cityName].filter(Boolean).join(', ') : null,
      sellerName: shipment.order.seller.businessName,
      sender: shipment.order.customer
        ? { name: shipment.order.customer.name, phone: shipment.order.customer.phone ?? '' }
        : { name: shipment.order.seller.businessName, phone: shipment.order.seller.phone },
      recipient: {
        name: shipment.destAddress.contactName ?? shipment.order.recipient.name ?? 'Recipient',
        phone: shipment.destAddress.contactPhone ?? shipment.order.recipient.phone,
        address: [shipment.destAddress.line1, shipment.destAddress.line2, shipment.destAddress.cityName, shipment.destAddress.postalCode]
          .filter(Boolean).join(', '),
      },
      // The receipt goes to the sender's own customer. One helper decides what
      // they may be told about the carrier, so the service name cannot leak it
      // past a flag that hides the carrier's name.
      ...customerCarrierView({ courier: shipment.courier, serviceName: shipment.service?.name ?? null }),
      weightGrams: shipment.weightGrams,
      pieces: shipment.pieces,
      dimensionsCm: shipment.lengthCm && shipment.widthCm && shipment.heightCm
        ? { l: shipment.lengthCm, w: shipment.widthCm, h: shipment.heightCm } : null,
      isFragile: shipment.isFragile,
      declaredValue: shipment.declaredValueMinor > 0n ? money(shipment.declaredValueMinor, currency) : null,
      charges,
      dueNow: money(deliveryPaidByRecipient ? 0n : totalCharge, currency),
      collectOnDelivery: collectMinor > 0n ? money(collectMinor, currency) : null,
      deliveryPaidByRecipient,
      notes: shipment.handlingNotes ?? shipment.order.notes ?? null,
      issuedAt: new Date(),
      issuedBy: opts.issuedBy ?? null,
      trackUrl: `https://leoex.lk/track/${number}`,
      currencySymbol: 'Rs.',
      reprint: opts.reprint ?? false,
    };
  }

  /**
   * The printable counter receipt.
   *
   * Unlike the label there is no waybill gate: the customer paid and is
   * standing there, and making them wait for a carrier's system to issue a
   * number before they can have a receipt is not a policy anyone would defend.
   */
  async receiptHtml(sellerId: number, trackingNumber: string, branchIds: number[] | null = null, opts: { reprint?: boolean; issuedBy?: string | null } = {}): Promise<string> {
    return renderReceiptHtml(await this.receiptData(sellerId, trackingNumber, branchIds, opts));
  }

  /** Admin print: the admin surface guard already ran, so no seller scope. */
  async receiptHtmlUnscoped(trackingNumber: string, opts: { reprint?: boolean; issuedBy?: string | null } = {}): Promise<string> {
    return renderReceiptHtml(await this.receiptData(await this.sellerIdOfShipment(trackingNumber), trackingNumber, null, opts));
  }

  /** The same receipt as blocks for a Bluetooth roll printer. */
  async receiptPrintDoc(sellerId: number, trackingNumber: string, branchIds: number[] | null = null, opts: { reprint?: boolean; issuedBy?: string | null; widthMm?: PaperWidth } = {}): Promise<PrintDoc> {
    return buildReceiptDoc(await this.receiptData(sellerId, trackingNumber, branchIds, opts), opts.widthMm ?? 58);
  }

  // ═══ The carrier's own waybill ══════════════════════════════════════════

  /**
   * The shipment behind a tracking number, once ownership is proven.
   *
   * The waybill endpoints need the id and nothing else, and they must not be
   * reachable for another seller's parcel — so they go through the same check
   * every other seller read does rather than resolving the number themselves.
   */
  async ownedShipmentId(sellerId: number, trackingNumber: string, branchIds: number[] | null = null): Promise<{ id: bigint; number: string }> {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    return { id: shipment.id, number };
  }

  /**
   * The carrier's waybill as blocks, for a roll printer.
   *
   * The page itself is a `pdf` block: the app fetches it and rasterises it,
   * because a hub scans the page the carrier drew and a page we rebuilt is one
   * they cannot act on. On paper too narrow to carry the carrier's own bars
   * the doc also carries the same number as a sideways barcode — see
   * `buildWaybillDoc`.
   */
  async waybillPrintDoc(sellerId: number, trackingNumber: string, branchIds: number[] | null = null, widthMm: PaperWidth = 58): Promise<PrintDoc> {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    const row = await this.prisma.carrierWaybill.findUnique({
      where: { shipmentId: shipment.id },
      include: { courier: { select: { name: true } } },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'NO_WAYBILL',
        message: 'The carrier waybill for this parcel has not been uploaded yet. Our team adds it as soon as the carrier issues it.',
      });
    }
    // Nothing is opened or rendered here. Everything the strip needs was read
    // off the carrier's page when it was uploaded, so printing is a row read.
    const fields = (row.fields ?? null) as WaybillFields | null;
    return buildWaybillDoc({
      trackingNumber: number,
      awb: row.awb,
      routingCode: row.routingCode,
      isCod: row.isCod,
      codText: fields?.codText ?? null,
      service: fields?.service ?? null,
      weight: fields?.weight ?? null,
      pieces: fields?.pieces ?? null,
      description: fields?.description ?? null,
      deliveryType: fields?.deliveryType ?? null,
      printedOn: fields?.printedOn ?? null,
      orderType: fields?.orderType ?? null,
      recipient: fields?.recipient ?? null,
      shipper: fields?.shipper ?? null,
      qrText: row.qrText,
      courierName: row.courier?.name ?? shipment.courier?.name ?? null,
    }, widthMm);
  }

  /**
   * Texts the receipt to the sender.
   *
   * The number is the one on the booking — a walk-in customer's own phone, or
   * the seller's when nobody was recorded as the sender. An explicit
   * `to` overrides both, for the customer who gives a second number at the
   * counter; it is never stored, only texted.
   */
  async smsReceipt(sellerId: number, trackingNumber: string, branchIds: number[] | null, to?: string | null): Promise<{ sent: boolean; to: string | null; error: string | null }> {
    const data = await this.receiptData(sellerId, trackingNumber, branchIds);
    const typed = (to ?? '').trim();
    const target = typed || data.sender?.phone || null;
    if (!target) {
      throw new BadRequestException({ code: 'NO_PHONE_NUMBER', message: 'This booking has no sender phone number — type one to text the receipt' });
    }
    const freeTo = Boolean(typed) && !samePhone(typed, data.sender?.phone) && !samePhone(typed, data.recipient.phone);
    await this.assertSmsAllowance(sellerId, data.trackingNumber, freeTo ? 1 : 0, 1);
    const result = await this.notifications.sms(target, receiptSmsText({
      companyName: data.companyName,
      trackingNumber: data.trackingNumber,
      recipientName: data.recipient.name,
      dueNow: data.dueNow,
      collectOnDelivery: data.collectOnDelivery,
      trackUrl: data.trackUrl,
    }), { event: 'order.receipt', payload: { tracking_number: data.trackingNumber, seller_id: sellerId, free_to: freeTo } });
    return { sent: result.ok, to: target, error: result.error };
  }

  /**
   * Receipt and e-bill texts go out under the LEOEX sender ID at our cost, so
   * each is rationed: a few per parcel a day, and a daily allowance per shop
   * for numbers that are not on the booking. Counted from the notification
   * rows the sends themselves write.
   */
  private async assertSmsAllowance(sellerId: number, trackingNumber: string, freeNumbers: number, messages: number) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const events = { in: ['order.receipt', 'order.ebill'] };
    const perParcel = await this.prisma.notification.count({
      where: { companyId: 1, event: events, createdAt: { gte: since }, payload: { path: ['tracking_number'], equals: trackingNumber } },
    });
    if (perParcel + messages > SMS_PER_PARCEL_PER_DAY) {
      throw new BadRequestException({ code: 'SMS_LIMIT', message: `This parcel has already been texted ${perParcel} times today. Share the bill link instead.` });
    }
    if (freeNumbers > 0) {
      const free = await this.prisma.notification.count({
        where: { companyId: 1, event: events, createdAt: { gte: since }, AND: [{ payload: { path: ['seller_id'], equals: sellerId } }, { payload: { path: ['free_to'], equals: true } }] },
      });
      if (free + freeNumbers > SMS_FREE_NUMBERS_PER_DAY) {
        throw new BadRequestException({ code: 'SMS_LIMIT', message: 'Your shop has reached today\'s limit for texting numbers that are not on the booking. Use the booking\'s own number, or try again tomorrow.' });
      }
    }
  }

  // ═══ E-bill and parcel photos ══════════════════════════════════════════

  /** `files` rows are found by what they belong to; this is what a parcel photo belongs to. */
  private static readonly PHOTO_OWNER = 'ShipmentPhoto';

  private photoRows(shipmentId: bigint) {
    return this.prisma.fileObject.findMany({
      where: { ownerType: SellerService.PHOTO_OWNER, ownerId: shipmentId },
      orderBy: { id: 'asc' },
      select: { id: true, objectKey: true, filename: true, mime: true, sizeBytes: true, checksum: true, createdAt: true },
    });
  }

  private photoView(number: string, f: { id: bigint; createdAt: Date; sizeBytes: number }) {
    return { id: f.id.toString(), taken_at: f.createdAt, size_bytes: f.sizeBytes, url: `https://leoex.lk${ebillPhotoPath(number, f.id)}` };
  }

  /** The photos on a parcel and the link that shows them, for the shop's own screens. */
  async parcelPhotos(sellerId: number, trackingNumber: string, branchIds: number[] | null = null) {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    const rows = await this.photoRows(shipment.id);
    return { tracking_number: number, bill_url: ebillUrl(number), max: MAX_PARCEL_PHOTOS, photos: rows.map((f) => this.photoView(number, f)) };
  }

  /**
   * Adds a photo of the parcel, taken open at the counter.
   *
   * There is no way to take one off again. The photo is the record of what
   * was handed over, and a record the shop can quietly swap after a complaint
   * settles nothing.
   */
  async addParcelPhoto(sellerId: number, trackingNumber: string, branchIds: number[] | null, file: UploadLike | undefined, userId: bigint) {
    const { shipment, number } = await this.ownedShipment(sellerId, trackingNumber, branchIds);
    assertDocumentUpload(file);
    if (!(PARCEL_PHOTO_MIMES as readonly string[]).includes(file.mimetype)) {
      throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'A parcel photo must be a JPG, PNG or WEBP picture' });
    }
    const have = await this.photoRows(shipment.id);
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    // The same picture again — a second tap, or a retry on a bad signal — is
    // the photo that is already there, not a second one.
    const same = have.find((f) => f.checksum === checksum);
    if (same) return { ...this.photoView(number, same), bill_url: ebillUrl(number), count: have.length, duplicate: true };
    if (have.length >= MAX_PARCEL_PHOTOS) {
      throw new ConflictException({ code: 'PHOTO_LIMIT', message: `This parcel already has ${MAX_PARCEL_PHOTOS} photos` });
    }

    const stored = await persistUpload('parcel-photos', file);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const f = await tx.fileObject.create({
          data: {
            companyId: 1, bucket: 'parcel-photos', objectKey: stored.objectKey, filename: stored.filename,
            mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum,
            ownerType: SellerService.PHOTO_OWNER, ownerId: shipment.id, isPublic: false, uploadedBy: userId,
          },
        });
        // Two uploads racing each other both passed the count above. Counted
        // again inside the transaction, the later one is turned away.
        const now = await tx.fileObject.count({ where: { ownerType: SellerService.PHOTO_OWNER, ownerId: shipment.id, id: { lte: f.id } } });
        if (now > MAX_PARCEL_PHOTOS) throw new ConflictException({ code: 'PHOTO_LIMIT', message: `This parcel already has ${MAX_PARCEL_PHOTOS} photos` });
        return f;
      });
      return { ...this.photoView(number, row), bill_url: ebillUrl(number), count: have.length + 1, duplicate: false };
    } catch (e) {
      await deleteObject(stored.objectKey);
      throw e;
    }
  }

  /**
   * Texts the e-bill link.
   *
   * To the customer who handed the parcel over, by default — the number typed
   * on the booking. `to` sends it somewhere else for this one message, and
   * `recipient` sends it to the person the parcel is going to as well.
   * Each number is texted once per call however many ways it was named.
   */
  async sendEbill(sellerId: number, trackingNumber: string, branchIds: number[] | null, opts: { to?: string | null; recipient?: boolean } = {}) {
    const data = await this.receiptData(sellerId, trackingNumber, branchIds);
    const billUrl = ebillUrl(data.trackingNumber);
    const typed = (opts.to ?? '').trim();
    const targets: string[] = [];
    const add = (n: string | null | undefined) => {
      const v = (n ?? '').trim();
      if (v && !targets.some((t) => t.replace(/\D/g, '').slice(-9) === v.replace(/\D/g, '').slice(-9))) targets.push(v);
    };
    add(typed || data.sender?.phone);
    if (opts.recipient) add(data.recipient.phone);
    if (!targets.length) {
      throw new BadRequestException({ code: 'NO_PHONE_NUMBER', message: 'This booking has no customer phone number — type one to send the bill' });
    }
    const isFree = (t: string) => !samePhone(t, data.sender?.phone) && !samePhone(t, data.recipient.phone);
    await this.assertSmsAllowance(sellerId, data.trackingNumber, targets.filter(isFree).length, targets.length);
    const text = receiptSmsText({
      companyName: data.companyName,
      trackingNumber: data.trackingNumber,
      recipientName: data.recipient.name,
      dueNow: data.dueNow,
      collectOnDelivery: data.collectOnDelivery,
      trackUrl: data.trackUrl,
      billUrl,
    });
    const results: { to: string; sent: boolean; error: string | null }[] = [];
    for (const target of targets) {
      const r = await this.notifications.sms(target, text, { event: 'order.ebill', payload: { tracking_number: data.trackingNumber, seller_id: sellerId, free_to: isFree(target) } });
      results.push({ to: target, sent: r.ok, error: r.error });
    }
    return { bill_url: billUrl, sent: results.some((r) => r.sent), results };
  }

  /**
   * The e-bill page itself, for whoever holds the link.
   *
   * A wrong signature and a number that does not exist get the same answer,
   * so the page cannot be used to find out which tracking numbers are real.
   */
  async ebillHtml(trackingNumber: string, token: string): Promise<string> {
    const { sellerId, number } = await this.ebillShipment(trackingNumber, token);
    const data = await this.receiptData(sellerId, number, null);
    const { shipment } = await this.ownedShipment(sellerId, number, null);
    const photos = await this.photoRows(shipment.id);
    return renderReceiptHtml({
      ...data,
      // The day it was booked, not the day the link was opened.
      issuedAt: shipment.createdAt,
      ebill: true,
      photos: photos.map((f) => ({ src: ebillPhotoPath(number, f.id), takenAt: f.createdAt })),
    });
  }

  /** One photo of one bill. The id must belong to the parcel the link was signed for. */
  async ebillPhoto(trackingNumber: string, token: string, fileId: string) {
    if (!/^\d{1,18}$/.test(fileId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    const { shipmentId } = await this.ebillShipment(trackingNumber, token);
    const f = await this.prisma.fileObject.findFirst({
      where: { id: BigInt(fileId), ownerType: SellerService.PHOTO_OWNER, ownerId: shipmentId },
      select: { objectKey: true, mime: true, sizeBytes: true, filename: true },
    });
    if (!f) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    return f;
  }

  private async ebillShipment(trackingNumber: string, token: string): Promise<{ sellerId: number; shipmentId: bigint; number: string }> {
    const gone = () => new NotFoundException({ code: 'NOT_FOUND', message: 'This bill link is not valid' });
    const resolved = /^[A-Za-z0-9-]{6,32}$/.test(trackingNumber) ? await this.tracking.resolve(trackingNumber) : null;
    // Signed over the number as we hold it, never as the link spelt it.
    if (!resolved || !ebillTokenMatches(resolved.number, token)) throw gone();
    const s = await this.prisma.shipment.findUnique({ where: { id: resolved.shipmentId }, select: { id: true, order: { select: { sellerId: true } } } });
    if (!s) throw gone();
    return { sellerId: s.order.sellerId, shipmentId: s.id, number: resolved.number };
  }

  private async sellerIdOfShipment(trackingNumber: string): Promise<number> {
    const resolved = await this.tracking.resolve(trackingNumber);
    if (!resolved) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Shipment not found' });
    const s = await this.prisma.shipment.findUniqueOrThrow({ where: { id: resolved.shipmentId }, select: { order: { select: { sellerId: true } } } });
    return s.order.sellerId;
  }

  private async setting(key: string, fallback: string | null): Promise<string | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key } } });
    return row?.value ? String(row.value) : fallback;
  }

  async branches(sellerId: number) {
    const rows = await this.prisma.branch.findMany({
      where: { sellerId, deletedAt: null },
      include: {
        address: { select: { line1: true, cityName: true, cityId: true } },
        _count: { select: { orders: true, staff: true } },
      },
      orderBy: { name: 'asc' },
    });
    return rows.map((b) => ({
      id: b.id, name: b.name, code: b.code, phone: b.phone,
      is_active: b.isActive,
      address: b.address ? `${b.address.line1}, ${b.address.cityName}` : null,
      city_id: b.address?.cityId ?? null,
      orders: b._count.orders, staff: b._count.staff,
    }));
  }

  async cod(sellerId: number, skip: number, take: number, branchIds: number[] | null = null) {
    // A branch login sees its own branches' cash only.
    const where = { sellerId, ...(branchIds ? { shipment: { order: { branchId: { in: branchIds } } } } : {}) };
    const [rows, total, totals] = await Promise.all([
      this.prisma.codTransaction.findMany({
        where, skip, take, orderBy: { createdAt: 'desc' },
        include: {
          shipment: { select: { trackingNumber: { select: { number: true } }, destAddress: { select: { contactName: true } }, order: { select: { recipient: { select: { name: true } } } } } },
          courier: { select: { name: true } },
        },
      }),
      this.prisma.codTransaction.count({ where }),
      this.prisma.codTransaction.groupBy({
        by: ['status'], where,
        _sum: { expectedMinor: true, collectedMinor: true }, _count: true,
      }),
    ]);

    return {
      rows: rows.map((c) => ({
        tracking_number: c.shipment.trackingNumber?.number,
        recipient: c.shipment.destAddress.contactName ?? c.shipment.order.recipient.name,
        courier: c.courier.name,
        expected_minor: c.expectedMinor.toString(),
        collected_minor: c.collectedMinor.toString(),
        status: c.status,
        collected_at: c.collectedAt,
        remitted_at: c.remittedAt,
      })),
      total,
      summary: totals.map((t) => ({
        status: t.status, count: t._count,
        expected_minor: (t._sum.expectedMinor ?? 0n).toString(),
        collected_minor: (t._sum.collectedMinor ?? 0n).toString(),
      })),
    };
  }
}
