import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type DeliveryPayer } from '@prisma/client';
import { format, money, type Money } from '@avc/money';
import type { ChargeType, Party } from '@avc/shared-types';
import { PrismaService } from '../../common/prisma.service.js';
import { queueWhatsAppStatus } from '../whatsapp/whatsapp-queue.js';
import { canonicalPhone } from '../../common/phone.js';
import { matchTown } from '../../common/town-match.js';
import { TrackingNumberService } from '../tracking/tracking-number.service.js';
import { CarrierGatewayService } from '../carrier-gateway/carrier-gateway.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { checkCredit, sellerAccount as computeAccount, type SellerAccount } from '../ledger/seller-account.js';
import { CUSTOMER_CHARGE_TYPES, FREIGHT_TYPES, customerChargeOf, sumTypes } from '../../common/charges.js';
import { outboundOwedBySeller, readOutboundLegBilling } from '../settlement/return-policy.js';
import { SELLER_REMITTANCE } from '../settlement/collections.js';
import {
  computeQuote, type FeeRuleRow, type MarginRuleRow, type PricingRuleRow,
  type Quote, type RateContext, type RuleSet,
} from '../pricing/pricing-engine.js';

export interface CreateOrderInput {
  readonly sellerId: number;
  readonly branchId: number;
  readonly courierServiceId: number;
  /** Who the parcel is delivered to. */
  readonly recipient: {
    readonly name: string;
    readonly phone: string;
    readonly email?: string | null;
  };
  /**
   * Who handed the parcel over. Either an existing row from this seller's
   * customer list (`id`), or a name and phone to look up and create on the
   * fly. Null on legacy clients that only know about the recipient.
   */
  readonly customer?: {
    readonly id?: bigint | null;
    readonly name?: string | null;
    readonly phone?: string | null;
    readonly email?: string | null;
    readonly nic?: string | null;
    readonly addressLine1?: string | null;
    readonly cityId?: number | null;
  } | null;
  readonly destination: {
    readonly line1: string;
    readonly line2?: string | null;
    /** A city we know (domestic). Either this or countryId + cityName. */
    readonly cityId?: number | null;
    /** International: the destination country and the city as typed. */
    readonly countryId?: number | null;
    readonly cityName?: string | null;
    readonly postalCode?: string | null;
    readonly latitude?: number | null;
    readonly longitude?: number | null;
  };
  readonly parcel: {
    readonly weightGrams: number;
    readonly lengthCm?: number | null;
    readonly widthCm?: number | null;
    readonly heightCm?: number | null;
    readonly pieces?: number;
    readonly declaredValueMinor?: bigint;
    readonly isFragile?: boolean;
  };
  readonly codAmountMinor: bigint;
  /**
   * Who hands over the delivery charge. Omitted means "whatever this seller's
   * terms say" — an installed app that has never heard of the field keeps
   * booking exactly as it did.
   */
  readonly deliveryPayer?: DeliveryPayer | null;
  readonly sellerReference?: string | null;
  readonly notes?: string | null;
  readonly createdBy: bigint;
}

/**
 * A booking whose carrier is not decided yet — because nothing could price it.
 * The same shape as a real booking with the one field that needs a quote made
 * optional, so a draft and the order it becomes are never two different forms.
 */
export type PendingOrderInput = Omit<CreateOrderInput, 'courierServiceId'> & {
  readonly courierServiceId?: number | null;
};

/**
 * Failures that mean "we cannot price this route yet", as opposed to "this
 * booking is wrong".
 *
 * The distinction decides whether the counter loses what they typed. An
 * unmapped city, a carrier network that does not reach the town, a seller with
 * no plan yet — none of those are the customer's mistake and none of them are
 * fixable at the counter, so the booking is parked for staff instead of thrown
 * away. A blocked customer or a missing recipient phone stays an error: those
 * the person standing there can actually correct.
 */
const DRAFTABLE_CODES: ReadonlySet<string> = new Set([
  'CITY_NOT_FOUND',
  'DESTINATION_REQUIRED',
  'SERVICE_UNAVAILABLE_FOR_ROUTE',
  'COUNTRY_NOT_SERVED',
  'NO_PRICING_PLAN',
  'BRANCH_ADDRESS_MISSING',
  // A seller over their credit limit is the other way a booking dies with the
  // customer still at the counter. Parking it means the parcel is waiting the
  // moment the account is settled, rather than being retyped from memory.
  'CREDIT_LIMIT_EXCEEDED',
]);

/** The stored form of a parked booking: JSON, so every bigint travels as a string. */
export interface OrderDraftPayload {
  sellerId: number;
  branchId: number;
  courierServiceId: number | null;
  recipient: { name: string; phone: string; email: string | null };
  customer: {
    id: string | null; name: string | null; phone: string | null; email: string | null;
    nic: string | null; addressLine1: string | null; cityId: number | null;
  } | null;
  destination: {
    line1: string; line2: string | null; cityId: number | null; countryId: number | null;
    cityName: string | null; postalCode: string | null; latitude: number | null; longitude: number | null;
  };
  parcel: {
    weightGrams: number; lengthCm: number | null; widthCm: number | null; heightCm: number | null;
    pieces: number; declaredValueMinor: string; isFragile: boolean;
  };
  codAmountMinor: string;
  deliveryPayer: DeliveryPayer | null;
  sellerReference: string | null;
  notes: string | null;
  createdBy: string;
}

/** `CreateOrderInput` → the JSON that is stored. */
export function toDraftPayload(input: PendingOrderInput): OrderDraftPayload {
  return {
    sellerId: input.sellerId,
    branchId: input.branchId,
    courierServiceId: input.courierServiceId ?? null,
    recipient: { name: input.recipient.name, phone: input.recipient.phone, email: input.recipient.email ?? null },
    customer: input.customer
      ? {
        id: input.customer.id != null ? input.customer.id.toString() : null,
        name: input.customer.name ?? null, phone: input.customer.phone ?? null,
        email: input.customer.email ?? null, nic: input.customer.nic ?? null,
        addressLine1: input.customer.addressLine1 ?? null, cityId: input.customer.cityId ?? null,
      }
      : null,
    destination: {
      line1: input.destination.line1, line2: input.destination.line2 ?? null,
      cityId: input.destination.cityId ?? null, countryId: input.destination.countryId ?? null,
      cityName: input.destination.cityName ?? null, postalCode: input.destination.postalCode ?? null,
      latitude: input.destination.latitude ?? null, longitude: input.destination.longitude ?? null,
    },
    parcel: {
      weightGrams: input.parcel.weightGrams,
      lengthCm: input.parcel.lengthCm ?? null, widthCm: input.parcel.widthCm ?? null, heightCm: input.parcel.heightCm ?? null,
      pieces: input.parcel.pieces ?? 1,
      declaredValueMinor: (input.parcel.declaredValueMinor ?? 0n).toString(),
      isFragile: input.parcel.isFragile ?? false,
    },
    codAmountMinor: input.codAmountMinor.toString(),
    deliveryPayer: input.deliveryPayer ?? null,
    sellerReference: input.sellerReference ?? null,
    notes: input.notes ?? null,
    createdBy: input.createdBy.toString(),
  };
}

/**
 * The stored JSON → a real booking, with whatever the admin corrected applied
 * on top. Everything else is exactly what was typed at the counter, which is
 * the whole point of having kept it.
 */
export function fromDraftPayload(
  payload: OrderDraftPayload,
  overrides: { courierServiceId: number; cityId?: number | null; createdBy: bigint },
): CreateOrderInput {
  return {
    sellerId: payload.sellerId,
    branchId: payload.branchId,
    courierServiceId: overrides.courierServiceId,
    recipient: payload.recipient,
    customer: payload.customer
      ? { ...payload.customer, id: payload.customer.id != null ? BigInt(payload.customer.id) : null }
      : null,
    destination: {
      ...payload.destination,
      cityId: overrides.cityId !== undefined ? overrides.cityId : payload.destination.cityId,
    },
    parcel: { ...payload.parcel, declaredValueMinor: BigInt(payload.parcel.declaredValueMinor) },
    codAmountMinor: BigInt(payload.codAmountMinor),
    deliveryPayer: payload.deliveryPayer,
    sellerReference: payload.sellerReference,
    notes: payload.notes,
    // The order is booked by the staff member who released it, not by whoever
    // was at the counter days ago — an audit trail that says otherwise is a lie.
    createdBy: overrides.createdBy,
  };
}

/** The machine code inside a thrown `BadRequestException({ code, message })`, if it has one. */
function errorCode(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  return typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string'
    ? (body as { code: string }).code
    : null;
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && body !== null && typeof (body as { message?: unknown }).message === 'string') {
      return (body as { message: string }).message;
    }
  }
  return error instanceof Error ? error.message : 'Could not be priced';
}

/**
 * One shape on the way in.
 *
 * A phone number typed as `+94 77 123 4567`, `94771234567` or `771234567` is
 * the same customer as `0771234567`, but stored as typed it is a different
 * `recipients` row, a different `customers` row, and a lookup that misses. The
 * canonical form is applied here, once, at the edge of the booking path —
 * before it is used as a unique key, written to a row, or frozen into a parked
 * draft. Anything that is not a recognisable Sri Lankan number is left exactly
 * as typed: refusing it outright would stop a booking the counter staff can see
 * is fine.
 */
export function withCanonicalPhones(input: CreateOrderInput): CreateOrderInput {
  const fix = (value: string | null | undefined): string | null =>
    value == null ? null : (canonicalPhone(value) ?? value.trim());
  return {
    ...input,
    recipient: { ...input.recipient, phone: fix(input.recipient.phone) ?? input.recipient.phone },
    customer: input.customer ? { ...input.customer, phone: fix(input.customer.phone) } : input.customer,
  };
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly trackingNumbers: TrackingNumberService,
    private readonly gateway: CarrierGatewayService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Prices every eligible carrier-service combination.
   *
   * A carrier failing a serviceability gate is excluded from the seller's view
   * but the reason is returned for admin diagnostics — "why did DHL not appear"
   * is a question that must be answerable.
   */
  async quote(input: {
    sellerId: number;
    branchId: number;
    destCityId?: number | null;
    destCountryId?: number | null;
    weightGrams: number;
    codAmountMinor: bigint;
    declaredValueMinor: bigint;
  }): Promise<{
    options: { courierId: number; serviceId: number; courierName: string; serviceName: string; quote: Quote; transitHours: [number, number] }[];
    excluded: { courierName: string; reason: string }[];
  }> {
    const seller = await this.prisma.seller.findUnique({
      where: { id: input.sellerId },
      include: { pricing: { where: { effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] }, orderBy: { effectiveFrom: 'desc' }, take: 1, include: { plan: true } } },
    });
    if (!seller) throw new NotFoundException({ code: 'SELLER_NOT_FOUND', message: 'Seller not found' });
    if (seller.status !== 'APPROVED') {
      throw new BadRequestException({
        code: 'SELLER_NOT_APPROVED',
        message: `This account is ${seller.status.toLowerCase()} and cannot create shipments`,
      });
    }
    const plan = seller.pricing[0]?.plan;
    if (!plan) {
      throw new BadRequestException({
        code: 'NO_PRICING_PLAN',
        message: 'No pricing plan is assigned to this seller',
      });
    }

    // The branch is loaded through the seller, never by id alone: a branch id
    // is guessable, and quoting — let alone booking — from another merchant's
    // pickup address would leak their location and bill them for the parcel.
    const branch = await this.prisma.branch.findFirst({
      where: { id: input.branchId, sellerId: input.sellerId, deletedAt: null, isActive: true },
      include: { address: { select: { cityId: true, countryId: true } } },
    });
    if (!branch) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'That branch does not belong to this seller or is inactive' });
    }
    const originCityId = branch.address?.cityId;
    if (!originCityId) {
      throw new BadRequestException({
        code: 'BRANCH_ADDRESS_MISSING',
        message: 'This branch has no pickup address with a city',
      });
    }

    // Heavier than the top slab: price it on the top slab (whose per-kg rate
    // extends beyond its ceiling) rather than refusing every carrier.
    const weightSlab = await this.prisma.weightSlab.findFirst({
      where: { companyId: 1, fromGrams: { lte: input.weightGrams }, toGrams: { gte: input.weightGrams } },
    }) ?? await this.prisma.weightSlab.findFirst({ where: { companyId: 1, toGrams: { lt: input.weightGrams } }, orderBy: { toGrams: 'desc' } });

    const destCity = input.destCityId
      ? await this.prisma.city.findUnique({ where: { id: input.destCityId }, select: { countryId: true, zoneId: true } })
      : null;
    if (input.destCityId && !destCity) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'Delivery city not found' });
    const destCountryId = destCity?.countryId ?? input.destCountryId ?? null;
    if (!destCountryId) {
      throw new BadRequestException({ code: 'DESTINATION_REQUIRED', message: 'Choose a delivery city, or a country for international delivery' });
    }
    // Crossing a border is what decides which services compete: an
    // international service never quotes a local parcel, and a local one never
    // quotes a parcel to Dubai — however cheap either would be.
    const international = destCountryId !== branch.address!.countryId;
    if (international) {
      const dest = await this.prisma.country.findUnique({ where: { id: destCountryId }, select: { isActive: true } });
      if (!dest?.isActive) throw new BadRequestException({ code: 'COUNTRY_NOT_SERVED', message: 'We do not deliver to that country yet' });
    } else if (!input.destCityId) {
      // A domestic route is priced off the destination city's zone, and the
      // zone lookups below filter by city id. A missing id there is not an
      // empty result in Prisma — it drops the condition and matches the first
      // zone city of that carrier, which would quote a real price for a
      // destination nobody resolved. Refuse instead: the counter's town is not
      // on the list yet, which is a draftable reason, not a price.
      throw new BadRequestException({
        code: 'DESTINATION_REQUIRED',
        message: 'That delivery town is not on our list yet, so we cannot price it here',
      });
    }

    // A quote is pure rate-card arithmetic — it never calls the carrier's API —
    // so a tripped circuit breaker (a booking concern) must not hide the
    // carrier from the price list. Booking handles availability and falls back
    // to the manual queue when an API is down or not yet configured.
    const services = await this.prisma.courierService.findMany({
      where: { isActive: true, scope: international ? 'INTERNATIONAL' : 'DOMESTIC', courier: { isActive: true, archivedAt: null } },
      include: { courier: true },
      orderBy: { courier: { priority: 'asc' } },
    });

    const options: Awaited<ReturnType<OrdersService['quote']>>['options'] = [];
    const excluded: { courierName: string; reason: string }[] = [];

    for (const service of services) {
      const gate = international
        ? this.serviceableInternational(service, input)
        : await this.serviceable(service, originCityId, { ...input, destCityId: input.destCityId! }, destCity?.zoneId ?? null);
      if (!gate.ok) {
        excluded.push({ courierName: service.courier.name, reason: gate.reason });
        continue;
      }

      const ctx: RateContext = {
        sellerId: input.sellerId,
        branchId: input.branchId,
        planId: plan.id,
        courierId: service.courierId,
        courierServiceId: service.id,
        zoneId: gate.zoneId,
        countryId: destCountryId,
        weightSlabId: weightSlab?.id ?? null,
        weightGrams: input.weightGrams,
        declaredValueMinor: input.declaredValueMinor,
        codAmountMinor: input.codAmountMinor,
        currency: seller.currency,
        at: new Date(),
      };

      try {
        const rules = await this.ruleSetFor(service.courierId, plan.id, input.sellerId, plan.maxSellerMarginMinor, plan.spreadSellerShareBp);
        options.push({
          courierId: service.courierId,
          serviceId: service.id,
          courierName: service.courier.name,
          serviceName: service.name,
          quote: computeQuote(ctx, rules),
          transitHours: [service.transitMinHours, service.transitMaxHours],
        });
      } catch (error) {
        excluded.push({
          courierName: service.courier.name,
          reason: error instanceof Error ? error.message : 'Pricing failed',
        });
      }
    }

    return { options, excluded };
  }

  /** International: no zones — the rate card (by country) is the serviceability. */
  private serviceableInternational(
    service: { supportsCod: boolean; minWeightGrams: number; maxWeightGrams: number; maxValueMinor: bigint | null },
    input: { weightGrams: number; codAmountMinor: bigint; declaredValueMinor: bigint },
  ): { ok: true; zoneId: number | null } | { ok: false; reason: string } {
    if (input.weightGrams < service.minWeightGrams || input.weightGrams > service.maxWeightGrams) {
      return { ok: false, reason: `Weight ${input.weightGrams}g is outside this service's ${service.minWeightGrams}-${service.maxWeightGrams}g range` };
    }
    if (input.codAmountMinor > 0n) {
      return { ok: false, reason: 'Cash on delivery is not available for international parcels' };
    }
    if (service.maxValueMinor != null && input.declaredValueMinor > service.maxValueMinor) {
      return { ok: false, reason: 'Declared value exceeds this service limit' };
    }
    return { ok: true, zoneId: null };
  }

  private async serviceable(
    service: { id: number; courierId: number; supportsCod: boolean; minWeightGrams: number; maxWeightGrams: number; maxValueMinor: bigint | null },
    originCityId: number,
    input: { destCityId: number; weightGrams: number; codAmountMinor: bigint; declaredValueMinor: bigint },
    mappedZoneId: number | null = null,
  ): Promise<{ ok: true; zoneId: number | null } | { ok: false; reason: string }> {
    if (input.weightGrams < service.minWeightGrams || input.weightGrams > service.maxWeightGrams) {
      return { ok: false, reason: `Weight ${input.weightGrams}g is outside this service's ${service.minWeightGrams}-${service.maxWeightGrams}g range` };
    }
    if (input.codAmountMinor > 0n && !service.supportsCod) {
      return { ok: false, reason: 'This service does not support COD' };
    }
    if (service.maxValueMinor != null && input.declaredValueMinor > service.maxValueMinor) {
      return { ok: false, reason: 'Declared value exceeds this service limit' };
    }

    const [originZone, destZone] = await Promise.all([
      this.prisma.courierZoneCity.findFirst({
        where: { cityId: originCityId, zone: { courierId: service.courierId } },
        select: { courierZoneId: true, zone: { select: { code: true } } },
      }),
      this.prisma.courierZoneCity.findFirst({
        where: { cityId: input.destCityId, zone: { courierId: service.courierId } },
        select: { courierZoneId: true, zone: { select: { code: true } } },
      }),
    ]);

    // An unresolvable destination is a hard failure with a clear message, never
    // a silent fallback to a default rate.
    if (!originZone) return { ok: false, reason: 'Pickup city is not in this carrier network' };
    if (!destZone) return { ok: false, reason: 'Delivery city is not in this carrier network' };

    const serviceability = await this.prisma.courierServiceability.findUnique({
      where: {
        courierServiceId_originZoneId_destZoneId: {
          courierServiceId: service.id,
          originZoneId: originZone.courierZoneId,
          destZoneId: destZone.courierZoneId,
        },
      },
    });
    if (serviceability && !serviceability.isServiceable) {
      return { ok: false, reason: 'This route is not serviced' };
    }
    if (input.codAmountMinor > 0n && serviceability && !serviceability.codAllowed) {
      return { ok: false, reason: 'COD is not allowed on this route' };
    }
    if (serviceability?.maxWeightGrams != null && input.weightGrams > serviceability.maxWeightGrams) {
      return { ok: false, reason: `This route takes parcels up to ${(serviceability.maxWeightGrams / 1000).toFixed(1)} kg` };
    }
    if (serviceability?.maxCodMinor != null && input.codAmountMinor > serviceability.maxCodMinor) {
      return { ok: false, reason: `COD on this route is limited to Rs. ${(Number(serviceability.maxCodMinor) / 100).toLocaleString('en-LK')}` };
    }

    // The city's own platform zone (admin-mapped, Curfox-style) wins. Matching
    // the carrier zone code is only the fallback for cities nobody has mapped.
    if (mappedZoneId != null) return { ok: true, zoneId: mappedZoneId };
    const platformZone = await this.prisma.zone.findFirst({
      where: { companyId: 1, code: destZone.zone.code },
      select: { id: true },
    });
    return { ok: true, zoneId: platformZone?.id ?? null };
  }

  async ruleSetFor(
    courierId: number, planId: number, sellerId: number, maxSellerMarginMinor: bigint | null, spreadSellerShareBp = 0,
  ): Promise<RuleSet> {
    const [pricingRules, marginRules, feeRules, floor, tax] = await Promise.all([
      this.prisma.pricingRule.findMany({
        where: {
          isActive: true,
          rateCard: { courierId, status: 'PUBLISHED' },
          OR: [{ sellerId: null }, { sellerId }],
        },
        include: { weightSlab: { select: { toGrams: true } } },
      }),
      this.prisma.marginRule.findMany({
        where: { isActive: true, OR: [{ planId }, { sellerId }, { planId: null, sellerId: null }, { courierId }] },
      }),
      this.prisma.feeRule.findMany({
        // A rule with no scope at all is the platform-wide default and must be
        // in play, exactly as it is for margin rules.
        where: { isActive: true, OR: [{ planId }, { sellerId }, { courierId }, { planId: null, sellerId: null, courierId: null }] },
      }),
      this.prisma.systemSetting.findUnique({
        where: { companyId_key: { companyId: 1, key: 'pricing.minPlatformMarginMinor' } },
      }),
      // The engine has always supported tax; the setting was never passed in.
      this.prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: 'tax.bp' } } }),
    ]);

    return {
      pricingRules: pricingRules.map((r): PricingRuleRow => ({
        id: r.id, sellerId: r.sellerId, branchId: r.branchId,
        courierServiceId: r.courierServiceId, zoneId: r.zoneId, countryId: r.countryId,
        weightSlabId: r.weightSlabId, planId: r.planId,
        baseMinor: r.baseMinor, perUnitMinor: r.perUnitMinor, unitGrams: r.unitGrams,
        fuelSurchargeBp: r.fuelSurchargeBp, remoteAreaMinor: r.remoteAreaMinor,
        currency: r.currency, specificity: r.specificity,
        effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, isActive: r.isActive,
        slabToGrams: r.weightSlab?.toGrams ?? null, includedGrams: r.includedGrams, sellBaseMinor: r.sellBaseMinor, sellPerUnitMinor: r.sellPerUnitMinor,
      })),
      marginRules: marginRules.map((r): MarginRuleRow => ({
        id: r.id, party: r.party as Party, mode: r.mode,
        flatMinor: r.flatMinor, percentBp: r.percentBp,
        minMinor: r.minMinor, maxMinor: r.maxMinor,
        slabs: r.slabs as MarginRuleRow['slabs'],
        currency: r.currency, specificity: r.specificity,
        planId: r.planId, sellerId: r.sellerId, courierId: r.courierId, countryId: r.countryId,
        effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, isActive: r.isActive,
      })),
      feeRules: feeRules.map((r): FeeRuleRow => ({
        id: r.id, feeType: r.feeType, mode: r.mode,
        flatMinor: r.flatMinor, percentBp: r.percentBp,
        minMinor: r.minMinor, maxMinor: r.maxMinor,
        currency: r.currency, specificity: r.specificity,
        planId: r.planId, sellerId: r.sellerId, courierId: r.courierId,
        effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, isActive: r.isActive,
      })),
      maxSellerMarginMinor,
      spreadSellerShareBp,
      minPlatformMarginMinor: floor?.value ? BigInt(String(floor.value)) : null,
      taxBp: Number.isFinite(Number(tax?.value)) && Number(tax?.value) > 0 ? Math.round(Number(tax?.value)) : 0,
    };
  }

  /**
   * Creates the order and shipment.
   *
   * One transaction covers: customer, address, order, tracking number,
   * shipment, and the frozen charge lines. Either all of it exists or none of
   * it does — a shipment without a tracking number, or with a price that was
   * never recorded, is not a state the system can be in.
   */
  async create(rawInput: CreateOrderInput) {
    const input = withCanonicalPhones(rawInput);
    const priced = await this.quote({
      sellerId: input.sellerId,
      branchId: input.branchId,
      destCityId: input.destination.cityId ?? null,
      destCountryId: input.destination.countryId ?? null,
      weightGrams: input.parcel.weightGrams,
      codAmountMinor: input.codAmountMinor,
      declaredValueMinor: input.parcel.declaredValueMinor ?? 0n,
    });

    const chosen = priced.options.find((o) => o.serviceId === input.courierServiceId);
    if (!chosen) {
      throw new BadRequestException({
        code: 'SERVICE_UNAVAILABLE_FOR_ROUTE',
        message: 'That courier service is not available for this shipment',
        details: priced.excluded,
      });
    }

    const knownCity = input.destination.cityId
      ? await this.prisma.city.findUnique({ where: { id: input.destination.cityId }, select: { id: true, name: true, district: true, countryId: true } })
      : null;
    if (input.destination.cityId && !knownCity) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'Delivery city not found' });
    const cityName = knownCity?.name ?? input.destination.cityName?.trim();
    const countryId = knownCity?.countryId ?? input.destination.countryId;
    if (!cityName || !countryId) throw new BadRequestException({ code: 'DESTINATION_REQUIRED', message: 'An international address needs a country and a city' });
    const city = { id: knownCity?.id ?? null, name: cityName, district: knownCity?.district ?? null, countryId };

    // Who pays the delivery charge decides what the rider collects. The
    // recipient paying means goods + delivery come off them at the door;
    // the sender paying means only the goods are collected and the charge is
    // netted off the seller's settlement.
    //
    // The seller's `codMode` is the default, not the rule: the counter can say
    // otherwise for the parcel in front of them.
    const sellerTerms = await this.prisma.seller.findUniqueOrThrow({
      where: { id: input.sellerId },
      select: { codMode: true, currency: true, creditLimitMinor: true },
    });
    //
    // When the caller says nothing — an installed app, an integration written
    // before the field existed — the fallback reproduces the old arithmetic
    // exactly: COD-inclusive folded the charge in only when there were goods
    // to collect, so a prepaid parcel collected nothing at the door. Defaulting
    // those to RECIPIENT would silently start sending riders to collect a fee
    // from people who were never told to expect one.
    const deliveryPayer: DeliveryPayer = input.deliveryPayer
      ?? (sellerTerms.codMode === 'COD_INCLUSIVE' && input.codAmountMinor > 0n ? 'RECIPIENT' : 'SENDER');
    const collectMinor = deliveryPayer === 'RECIPIENT'
      ? input.codAmountMinor + chosen.quote.customerCharge.minor
      : input.codAmountMinor;

    // Credit gate. Checked after pricing because the charge itself counts
    // against the limit, and before anything is written because a booking that
    // is refused must leave no trace of a shipment behind it.
    const account = await this.sellerAccount(input.sellerId, sellerTerms.currency, sellerTerms.creditLimitMinor);
    const verdict = checkCredit(account, chosen.quote.customerCharge);
    if (!verdict.ok) {
      throw new BadRequestException({
        code: 'CREDIT_LIMIT_EXCEEDED',
        message: `This account owes ${format(verdict.outstanding, 'Rs.')} against a ${format(verdict.creditLimit, 'Rs.')} credit limit, and this parcel would take it to ${format(verdict.wouldBe, 'Rs.')}`,
        details: {
          outstanding_minor: verdict.outstanding.minor.toString(),
          credit_limit_minor: verdict.creditLimit.minor.toString(),
          would_be_minor: verdict.wouldBe.minor.toString(),
          charge_minor: chosen.quote.customerCharge.minor.toString(),
        },
      });
    }

    // A shop's own order number is unique per shop. Without this check the
    // unique index answers with a bare "This record already exists", which a
    // counter reads as "the parcel is already booked" and retries forever.
    if (input.sellerReference) {
      const clash = await this.prisma.order.findFirst({
        where: { sellerId: input.sellerId, sellerReference: input.sellerReference },
        select: { shipments: { take: 1, select: { trackingNumber: { select: { number: true } } } } },
      });
      if (clash) {
        const tracking = clash.shipments[0]?.trackingNumber?.number;
        throw new ConflictException({
          code: 'REFERENCE_TAKEN',
          message: `Your reference "${input.sellerReference}" is already on another order${tracking ? ` (${tracking})` : ''}. Change "Your reference" or leave it blank.`,
          details: { reference: input.sellerReference, tracking_number: tracking ?? null },
        });
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      // A recipient row is shared across every seller who ships to that phone
      // number. One seller's booking must not rewrite what another seller (or
      // the recipient, in the app) recorded — only blanks are filled in. The
      // name and phone this seller typed still go on the address and label.
      const existing = await tx.recipient.findUnique({
        where: { companyId_phone: { companyId: 1, phone: input.recipient.phone } },
        select: { id: true, name: true, email: true },
      });
      const recipient = existing
        ? await tx.recipient.update({
          where: { id: existing.id },
          data: {
            name: existing.name ? undefined : input.recipient.name,
            email: existing.email ? undefined : (input.recipient.email ?? undefined),
          },
        })
        : await tx.recipient.create({
          data: {
            companyId: 1, phone: input.recipient.phone,
            name: input.recipient.name, email: input.recipient.email ?? null,
          },
        });

      const customer = await this.resolveCustomer(tx, input.sellerId, input.customer, input.createdBy);

      const address = await tx.address.create({
        data: {
          companyId: 1, recipientId: recipient.id,
          line1: input.destination.line1, line2: input.destination.line2 ?? null,
          cityId: city.id, cityName: city.name, district: city.district,
          postalCode: input.destination.postalCode ?? null, countryId: city.countryId,
          latitude: input.destination.latitude ?? null, longitude: input.destination.longitude ?? null,
          contactName: input.recipient.name, contactPhone: input.recipient.phone,
        },
      });

      const order = await tx.order.create({
        data: {
          companyId: 1, sellerId: input.sellerId, branchId: input.branchId,
          recipientId: recipient.id, customerId: customer?.id ?? null,
          sellerReference: input.sellerReference ?? null,
          status: 'CONFIRMED', deliveryPayer, codAmountMinor: input.codAmountMinor,
          notes: input.notes ?? null, createdBy: input.createdBy, confirmedAt: new Date(),
        },
      });

      // The number is issued here — before the carrier is contacted at all.
      const tracking = await this.trackingNumbers.issue(tx);

      const pickupLocation = await tx.pickupLocation.findFirst({
        where: { branchId: input.branchId, isActive: true },
        select: { id: true },
      });

      const shipment = await tx.shipment.create({
        data: {
          companyId: 1, orderId: order.id,
          courierId: chosen.courierId, courierServiceId: chosen.serviceId,
          status: 'CONFIRMED', statusRank: 20, bookingState: 'PENDING',
          weightGrams: input.parcel.weightGrams,
          lengthCm: input.parcel.lengthCm ?? null,
          widthCm: input.parcel.widthCm ?? null,
          heightCm: input.parcel.heightCm ?? null,
          pieces: input.parcel.pieces ?? 1,
          declaredValueMinor: input.parcel.declaredValueMinor ?? 0n,
          codAmountMinor: collectMinor,
          isFragile: input.parcel.isFragile ?? false,
          pickupLocationId: pickupLocation?.id ?? null,
          destAddressId: address.id,
          etaAt: new Date(Date.now() + chosen.transitHours[1] * 3_600_000),
        },
      });

      await tx.trackingNumber.update({
        where: { number: tracking.number },
        data: { shipmentId: shipment.id },
      });

      // The first thing the WhatsApp service hears about this parcel. Queued
      // here, after the tracking number is attached — the service has no other
      // way to identify a delivery.
      await queueWhatsAppStatus(tx, { shipmentId: shipment.id, status: 'CONFIRMED', trackingNumber: tracking.number });

      // Freeze the quote. This is what makes a rate card edited tomorrow
      // unable to change what this shipment costs.
      await tx.chargeLine.createMany({
        data: chosen.quote.lines.map((line) => ({
          shipmentId: shipment.id,
          type: line.type as ChargeType,
          amountMinor: line.amount.minor,
          currency: line.amount.currency,
          payer: line.payer as Party,
          payee: line.payee as Party,
          pricingRuleId: line.pricingRuleId != null ? BigInt(line.pricingRuleId) : null,
          description: line.description,
        })),
      });

      await tx.trackingEvent.create({
        data: {
          companyId: 1, shipmentId: shipment.id, internalStatus: 'CONFIRMED', rank: 20,
          description: 'Order confirmed and ready for pickup',
          occurredAt: new Date(), source: 'SYSTEM', isCustomerVisible: true,
        },
      });

      if (collectMinor > 0n) {
        await tx.codTransaction.create({
          data: {
            companyId: 1, shipmentId: shipment.id, courierId: chosen.courierId,
            sellerId: input.sellerId, expectedMinor: collectMinor, status: 'PENDING',
          },
        });
      }

      // A manual carrier gets a work-queue task instead of an API call. The
      // rest of this method did not need to know which kind it was.
      const courier = await tx.courier.findUnique({
        where: { id: chosen.courierId },
        select: { integrationType: true },
      });
      if (courier?.integrationType === 'MANUAL') {
        await tx.manualBookingTask.create({
          data: {
            companyId: 1, shipmentId: shipment.id, courierId: chosen.courierId,
            status: 'OPEN', slaDueAt: new Date(Date.now() + 4 * 3_600_000),
          },
        });
      }

      return {
        order_id: order.id,
        tracking_number: tracking.number,
        shipment_id: shipment.id,
        courier: chosen.courierName,
        service: chosen.serviceName,
        customer_charge: {
          amount_minor: chosen.quote.customerCharge.minor.toString(),
          currency: chosen.quote.customerCharge.currency,
        },
        estimated_delivery: shipment.etaAt,
        booking_state: shipment.bookingState,
        integration_type: courier?.integrationType ?? 'MANUAL',
      };
    });

    // An API carrier is booked right after commit, off the request path: the
    // seller already holds a tracking number and a label, and if the carrier
    // is slow or down the sync loop retries and finally hands it to a person.
    const { integration_type: integrationType, ...result } = created;
    this.notifications.orderCreated(created.shipment_id).catch((e) => this.logger.warn(`notify order ${created.shipment_id}: ${(e as Error).message}`));
    if (integrationType === 'API') {
      void this.gateway.bookShipment(created.shipment_id, `order-${created.tracking_number}`).catch((err) => {
        this.logger.warn(`Immediate booking of ${created.tracking_number} failed: ${(err as Error)?.message ?? err}`);
      });
    }
    return result;
  }

  // ═══ Seller credit ══════════════════════════════════════════════════════

  /**
   * What this seller owes the platform right now.
   *
   * Read off the same rows the settlement statement is built from — charge
   * lines, COD transactions and approved adjustments — restricted to parcels
   * that have not been settled yet and were not cancelled. A settled parcel is
   * closed business; a cancelled one had its charge lines reversed, and since
   * reversals are negative rows a plain sum is already the net.
   */
  /** The payer a booking form for this seller should open on. */
  async defaultPayerFor(sellerId: number): Promise<DeliveryPayer> {
    const seller = await this.prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { codMode: true } });
    return seller.codMode === 'COD_INCLUSIVE' ? 'RECIPIENT' : 'SENDER';
  }

  async sellerAccount(sellerId: number, currency?: string, creditLimitMinor?: bigint): Promise<SellerAccount> {
    let seller = currency != null && creditLimitMinor != null
      ? { currency, creditLimitMinor }
      : null;
    if (!seller) {
      seller = await this.prisma.seller.findUniqueOrThrow({
        where: { id: sellerId },
        select: { currency: true, creditLimitMinor: true },
      });
    }

    // "Open" is: this seller's parcel, not cancelled, and not already paid out
    // on a settlement that is still alive.
    // Cancelled parcels stay in: one stopped before pickup has every charge
    // line reversed and nets to zero, while one cancelled after the carrier
    // collected it is a parcel that went out and came back — the seller was
    // told "the delivery charge stands", and this is where it stands.
    const openShipments = {
      order: { sellerId },
      settlementItems: { none: { settlement: { status: { not: 'FAILED' as const } } } },
    };

    // The same open set, narrowed to parcels whose sender paid at the counter.
    // Those charges are already in the shop's till, which is a different fact
    // about the balance than a charge still riding on an undelivered parcel.
    const counterShipments = { ...openShipments, order: { sellerId, deliveryPayer: 'SENDER' as const } };

    // Parcels that are finished but never arrived — returned or failed. They
    // are still "open" (nothing has settled them) but they are not exposure:
    // the shop earned no margin, there is no COD, and what they owe is
    // whatever the outbound-leg policy says rather than the whole delivery
    // charge. Split out so this balance says the same thing the seller's
    // statement and the ledger posting on the return say.
    const closedUndelivered = { ...openShipments, deliveredAt: null, status: { in: ['RETURNED' as const, 'FAILED' as const, 'CANCELLED' as const] } };

    const billing = await readOutboundLegBilling(this.prisma);
    const counterClosed = { ...closedUndelivered, order: { sellerId, deliveryPayer: 'SENDER' as const } };
    // A return the carrier caused is never billed to the seller — the ledger
    // posts it as NONE — so only the rest go through the outbound-leg policy.
    const notAtFault = { returns: { none: { carrierAtFault: true } } };
    // Still on the road: not delivered and not finished any other way. The
    // statement computes its "in flight" from the same set, separately.
    const onTheRoad = { ...openShipments, deliveredAt: null, status: { notIn: ['CANCELLED' as const, 'RETURNED' as const, 'FAILED' as const] } };
    const [chargeSums, closedSums, counterSums, counterClosedSums, billedSums, counterBilledSums, codSum, adjustments, lastSettlement, unpaid, roadSums] = await Promise.all([
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: openShipments },
        _sum: { amountMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: closedUndelivered },
        _sum: { amountMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: counterShipments },
        _sum: { amountMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: counterClosed },
        _sum: { amountMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: { ...closedUndelivered, ...notAtFault } },
        _sum: { amountMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: { ...counterClosed, ...notAtFault } },
        _sum: { amountMinor: true },
      }),
      this.prisma.codTransaction.aggregate({
        where: {
          sellerId,
          // A disputed or written-off collection is still the seller's money
          // in the ledger — the platform bears a lost COD — so it stays in the
          // balance; dropping it made the shop suddenly look in debt.
          status: { in: ['COLLECTED', 'IN_REMITTANCE', 'REMITTED', 'DISPUTED', 'WRITTEN_OFF'] },
          shipment: { settlementItems: { none: { settlement: { status: { not: 'FAILED' } } } } },
        },
        _sum: { collectedMinor: true },
      }),
      this.prisma.adjustment.findMany({
        where: { sellerId, settlementId: null, approvedBy: { not: null } },
        select: { amountMinor: true, direction: true, reasonCode: true },
      }),
      // What the newest live statement could not pay. The parcels behind it
      // are already on a settlement and so no longer in the open set, which is
      // exactly why it has to be added back by hand — otherwise the debt lives
      // on the statement and nowhere in the balance the credit limit reads.
      this.prisma.settlement.findFirst({
        where: { sellerId, status: { not: 'FAILED' } },
        orderBy: [{ periodTo: 'desc' }, { id: 'desc' }],
        select: { carryForwardMinor: true },
      }),
      // Run, not yet paid: the ledger still owes it, so the balance must too.
      this.prisma.settlement.aggregate({
        where: { sellerId, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING'] }, netMinor: { gt: 0 } },
        _sum: { netMinor: true },
      }),
      this.prisma.chargeLine.groupBy({
        by: ['type'],
        where: { shipment: onTheRoad },
        _sum: { amountMinor: true },
      }),
    ]);

    const totals = (rows: { type: string; _sum: { amountMinor: bigint | null } }[]) => {
      const byType = new Map(rows.map((r) => [r.type as string, r._sum.amountMinor ?? 0n]));
      return (types: readonly string[]) => types.reduce((acc, t) => acc + (byType.get(t) ?? 0n), 0n);
    };
    const sumOf = totals(chargeSums);
    const closedOf = totals(closedSums);
    const counterOf = totals(counterSums);
    const counterClosedOf = totals(counterClosedSums);
    const billedOf = totals(billedSums);
    const counterBilledOf = totals(counterBilledSums);
    const roadOf = totals(roadSums);

    // Take the returned parcels out at full charge, then add back only the
    // slice the policy actually bills. Their margin and COD fee come off too:
    // neither was earned on a parcel that came back.
    const deliveryCharges = sumOf(CUSTOMER_CHARGE_TYPES)
      - closedOf(CUSTOMER_CHARGE_TYPES)
      + outboundOwedBySeller(billing, billedOf(FREIGHT_TYPES), billedOf(CUSTOMER_CHARGE_TYPES), billedOf(['SELLER_MARGIN']));

    return computeAccount({
      currency: seller.currency,
      creditLimit: money(seller.creditLimitMinor, seller.currency),
      deliveryCharges: money(deliveryCharges, seller.currency),
      sellerMargin: money(sumOf(['SELLER_MARGIN']) - closedOf(['SELLER_MARGIN']), seller.currency),
      serviceFees: money(sumOf(['COD_FEE', 'RETURN_FEE']) - closedOf(['COD_FEE']), seller.currency),
      codCollected: money(codSum._sum.collectedMinor ?? 0n, seller.currency),
      // A credit reduces what they owe us, a debit increases it.
      adjustments: money(
        adjustments.reduce((acc, a) => acc + (a.direction === 'CREDIT' ? a.amountMinor : -a.amountMinor), 0n),
        seller.currency,
      ),
      carryForward: money(lastSettlement?.carryForwardMinor ?? 0n, seller.currency),
      awaitingPayout: money(unpaid._sum.netMinor ?? 0n, seller.currency),
      senderPaidCharges: money(counterOf(CUSTOMER_CHARGE_TYPES), seller.currency),
      // What of the counter cash is theirs. On a parcel that arrived, their
      // margin. On one that came back there is no margin — they owe only what
      // the outbound-leg policy bills, so the rest of what the sender paid
      // stays with them. Using the margin there told a shop it held more of
      // our cash than the balance says it owes.
      senderPaidMargin: money(
        counterOf(['SELLER_MARGIN']) - counterClosedOf(['SELLER_MARGIN'])
          + counterClosedOf(CUSTOMER_CHARGE_TYPES)
          - outboundOwedBySeller(billing, counterBilledOf(FREIGHT_TYPES), counterBilledOf(CUSTOMER_CHARGE_TYPES), counterBilledOf(['SELLER_MARGIN'])),
        seller.currency,
      ),
      inFlight: money(roadOf(['SELLER_MARGIN']) - roadOf(CUSTOMER_CHARGE_TYPES) - roadOf(['COD_FEE', 'RETURN_FEE']), seller.currency),
      paidIn: money(
        adjustments.reduce((acc, a) => acc + (a.reasonCode === SELLER_REMITTANCE && a.direction === 'CREDIT' ? a.amountMinor : 0n), 0n),
        seller.currency,
      ),
    });
  }

  /**
   * The parcels behind the counter-cash figure.
   *
   * "You are holding Rs 12,400 of ours" is only useful if the seller can see
   * which parcels make it up and check it against their till. Newest first,
   * capped — a shop that has hundreds of these has a settlement problem, not
   * a listing problem.
   */
  async counterCashParcels(sellerId: number, branchIds: readonly number[] | null, take = 100) {
    const rows = await this.prisma.shipment.findMany({
      where: {
        order: {
          sellerId,
          deliveryPayer: 'SENDER',
          ...(branchIds ? { branchId: { in: [...branchIds] } } : {}),
        },
        // Cancelled after pickup still has its charge standing, and the
        // headline counts it — so the list has to, or it stops adding up.
        OR: [{ status: { not: 'CANCELLED' } }, { status: 'CANCELLED', chargeLines: { some: { type: 'COURIER_COST' }, none: { type: 'COURIER_COST', isReversal: true } } }],
        settlementItems: { none: { settlement: { status: { not: 'FAILED' } } } },
      },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true, currency: true, createdAt: true, status: true, deliveredAt: true,
        returns: { where: { carrierAtFault: true }, select: { id: true }, take: 1 },
        trackingNumber: { select: { number: true } },
        chargeLines: { select: { type: true, amountMinor: true } },
        order: { select: { recipient: { select: { name: true } }, customer: { select: { name: true } } } },
        destAddress: { select: { cityName: true } },
      },
    });

    const billing = await readOutboundLegBilling(this.prisma);
    return rows.map((s) => {
      const charge = customerChargeOf(s.chargeLines);
      // Same rule as the headline: a parcel that came back owes only the
      // outbound-leg slice, and the rest of what the sender paid is theirs.
      const cameBack = s.deliveredAt == null && ['RETURNED', 'FAILED', 'CANCELLED'].includes(s.status);
      const margin = cameBack
        ? charge - outboundOwedBySeller(s.returns.length ? 'NONE' : billing, sumTypes(s.chargeLines, FREIGHT_TYPES), charge, sumTypes(s.chargeLines, ['SELLER_MARGIN']))
        : s.chargeLines.filter((c) => c.type === 'SELLER_MARGIN').reduce((a, c) => a + c.amountMinor, 0n);
      return {
        tracking_number: s.trackingNumber?.number ?? String(s.id),
        status: s.status,
        recipient: s.order.recipient?.name ?? null,
        sender: s.order.customer?.name ?? null,
        city: s.destAddress?.cityName ?? null,
        // What the shop took, what is theirs, and what the settlement reclaims.
        collected_minor: charge.toString(),
        yours_minor: margin.toString(),
        owed_minor: (charge - margin > 0n ? charge - margin : 0n).toString(),
        currency: s.currency,
        created_at: s.createdAt,
      };
    });
  }

  // ═══ Parked bookings ════════════════════════════════════════════════════

  /**
   * Books, or parks the booking when nothing can price it.
   *
   * This is what the counter calls. A city nobody has mapped to a zone yet
   * used to end the booking with an error, and the customer who is already
   * walking out of the shop is not going to dictate their address again — so
   * an unpriceable route now produces a parked draft and a reference to hand
   * over, and platform staff finish it from the review queue.
   *
   * Only the reasons in `DRAFTABLE_CODES` are parked. A booking that is simply
   * wrong still fails at the counter, where it can be corrected.
   */
  async createOrDraft(rawPending: PendingOrderInput): Promise<
    | Awaited<ReturnType<OrdersService['create']>>
    | { pending: true; draft_id: string; reason_code: string; reason: string; message: string }
  > {
    // Parked drafts are replayed through `create` later, so the number is
    // canonicalised before it is frozen into the payload too.
    const input: PendingOrderInput = {
      ...rawPending,
      recipient: { ...rawPending.recipient, phone: canonicalPhone(rawPending.recipient.phone) ?? rawPending.recipient.phone },
      customer: rawPending.customer
        ? { ...rawPending.customer, phone: rawPending.customer.phone == null ? null : (canonicalPhone(rawPending.customer.phone) ?? rawPending.customer.phone.trim()) }
        : rawPending.customer,
    };
    if (input.courierServiceId != null) {
      try {
        return await this.create({ ...input, courierServiceId: input.courierServiceId });
      } catch (error) {
        const code = errorCode(error);
        if (!code || !DRAFTABLE_CODES.has(code)) throw error;
        return this.saveDraft(input, { code, message: errorMessage(error) });
      }
    }

    // No service chosen: the caller already knows this route cannot be priced
    // (an unlisted town typed into the city box). Confirm that before parking
    // it, so a bookable parcel is never silently downgraded to a draft.
    try {
      const priced = await this.quote({
        sellerId: input.sellerId,
        branchId: input.branchId,
        destCityId: input.destination.cityId ?? null,
        destCountryId: input.destination.countryId ?? null,
        weightGrams: input.parcel.weightGrams,
        codAmountMinor: input.codAmountMinor,
        declaredValueMinor: input.parcel.declaredValueMinor ?? 0n,
      });
      if (priced.options.length > 0) {
        throw new BadRequestException({
          code: 'ROUTE_IS_BOOKABLE',
          message: 'This route can be priced — choose a delivery option and book it instead of saving it as pending',
          details: priced.options.map((o) => ({ service_id: o.serviceId, courier: o.courierName })),
        });
      }
      return this.saveDraft(input, {
        code: 'SERVICE_UNAVAILABLE_FOR_ROUTE',
        message: priced.excluded[0]?.reason ?? 'No carrier serves this route yet',
      });
    } catch (error) {
      const code = errorCode(error);
      if (!code || !DRAFTABLE_CODES.has(code)) throw error;
      return this.saveDraft(input, { code, message: errorMessage(error) });
    }
  }

  /**
   * Parks the booking verbatim and tells the customer we have it.
   *
   * The draft carries no tracking number: it is not a shipment, nothing has
   * been priced and no carrier has been promised anything. The reference the
   * counter reads out is the draft's own id, which is what the review queue
   * is searched by.
   */
  /**
   * The town a draft's typed name means, when exactly one town on the list
   * fits it ("rathnapura" → Ratnapura). It only pre-fills the review queue:
   * the draft stays a draft and staff still price and convert it. The towns
   * searched are the draft's country, or Sri Lanka when none was sent.
   */
  private async guessDraftCity(typed: string | null, countryId: number | null) {
    if (!typed) return null;
    const towns = await this.prisma.city.findMany({
      where: { isActive: true, ...(countryId ? { countryId } : { country: { iso2: 'LK' } }) },
      select: { id: true, name: true, district: true },
    });
    return matchTown(typed, towns).town;
  }

  private async saveDraft(input: PendingOrderInput, reason: { code: string; message: string }) {
    const typed = input.destination.cityName?.trim() || null;
    const city = input.destination.cityId
      ? await this.prisma.city.findUnique({ where: { id: input.destination.cityId }, select: { id: true, name: true, district: true } })
      : await this.guessDraftCity(typed, input.destination.countryId ?? null);
    // A town matched from the typed name keeps the typed name as its label,
    // so the review queue shows what the counter wrote next to the town the
    // match chose, and staff can still pick another before converting.
    const cityLabel = city && !typed
      ? [city.name, city.district && city.district !== city.name ? city.district : null].filter(Boolean).join(' — ')
      : typed;

    const draft = await this.prisma.orderDraft.create({
      data: {
        companyId: 1,
        sellerId: input.sellerId,
        branchId: input.branchId,
        status: 'OPEN',
        reasonCode: reason.code,
        reason: reason.message,
        payload: toDraftPayload(input) as unknown as Prisma.InputJsonValue,
        recipientName: input.recipient.name,
        recipientPhone: input.recipient.phone,
        cityLabel,
        destCityId: city?.id ?? null,
        weightGrams: input.parcel.weightGrams,
        codAmountMinor: input.codAmountMinor,
        createdBy: input.createdBy,
      },
      select: { id: true },
    });

    this.logger.warn(`Order parked as draft ${draft.id} for seller ${input.sellerId}: ${reason.code} — ${reason.message}`);
    void this.notifications.orderDraftSaved(draft.id).catch((e) => this.logger.warn(`notify draft ${draft.id}: ${(e as Error).message}`));

    return {
      pending: true as const,
      draft_id: draft.id.toString(),
      reason_code: reason.code,
      reason: reason.message,
      // The staff-facing message says what happened; `reason` above carries
      // why, and the two are not the same sentence — a booking held on credit
      // needs the account settling, not a city mapping.
      message: reason.code === 'CREDIT_LIMIT_EXCEEDED'
        ? `Saved as pending — reference PND-${draft.id}. Nothing you typed is lost. The parcel goes out as soon as the account is settled, and the sender is texted the tracking number then.`
        : `Saved as pending — reference PND-${draft.id}. Nothing you typed is lost. Our team confirms the price and the carrier, and the sender is texted the tracking number as soon as it is booked.`,
    };
  }

  /**
   * Prices a parked booking again, optionally against a city the admin has
   * just mapped. Read-only: the draft is untouched until it is converted.
   */
  async quoteDraft(draftId: bigint, cityId?: number | null) {
    const draft = await this.openDraft(draftId);
    const payload = draft.payload as unknown as OrderDraftPayload;
    const destCityId = cityId !== undefined && cityId !== null ? cityId : payload.destination.cityId;
    return this.quote({
      sellerId: payload.sellerId,
      branchId: payload.branchId,
      destCityId: destCityId ?? null,
      destCountryId: payload.destination.countryId ?? null,
      weightGrams: payload.parcel.weightGrams,
      codAmountMinor: BigInt(payload.codAmountMinor),
      declaredValueMinor: BigInt(payload.parcel.declaredValueMinor),
    });
  }

  /**
   * Releases a parked booking as a real order.
   *
   * The payload is replayed through `create`, so a draft gets the same
   * pricing, serviceability and COD arithmetic as a booking made at the
   * counter — there is no second, laxer path into the shipment table. If it
   * still cannot be priced the draft stays open and the admin sees why.
   */
  async convertDraft(draftId: bigint, opts: { courierServiceId: number; cityId?: number | null; actorUserId: bigint; note?: string | null }) {
    const draft = await this.openDraft(draftId);
    const payload = draft.payload as unknown as OrderDraftPayload;
    const created = await this.create(fromDraftPayload(payload, {
      courierServiceId: opts.courierServiceId,
      cityId: opts.cityId,
      createdBy: opts.actorUserId,
    }));

    await this.prisma.orderDraft.update({
      where: { id: draft.id },
      data: {
        status: 'CONVERTED',
        resolvedBy: opts.actorUserId,
        resolvedAt: new Date(),
        resolutionNote: opts.note ?? null,
        convertedOrderId: created.order_id,
        convertedTrackingNumber: created.tracking_number,
        destCityId: opts.cityId !== undefined && opts.cityId !== null ? opts.cityId : draft.destCityId,
      },
    });
    // The sender was told "shortly" when the parcel was parked. This is the
    // other half of that promise.
    void this.notifications.orderDraftConverted(draft.id).catch((e) => this.logger.warn(`notify draft ${draft.id} converted: ${(e as Error).message}`));
    return { ...created, draft_id: draft.id.toString() };
  }

  /** Closes a parked booking that will never be shipped. Nothing is deleted — the payload stays readable. */
  async discardDraft(draftId: bigint, actorUserId: bigint, note: string) {
    const draft = await this.openDraft(draftId);
    await this.prisma.orderDraft.update({
      where: { id: draft.id },
      data: { status: 'DISCARDED', resolvedBy: actorUserId, resolvedAt: new Date(), resolutionNote: note },
    });
    return { discarded: true, draft_id: draft.id.toString() };
  }

  /**
   * What a seller sees of their own parked bookings — open ones, plus any
   * booked in the last week so the reference they read out to a customer can
   * still be looked up after we finished it.
   */
  async sellerDrafts(sellerId: number, branchIds: readonly number[] | null) {
    const rows = await this.prisma.orderDraft.findMany({
      where: {
        companyId: 1, sellerId,
        ...(branchIds ? { branchId: { in: [...branchIds] } } : {}),
        OR: [
          { status: 'OPEN' },
          { status: 'CONVERTED', resolvedAt: { gt: new Date(Date.now() - 7 * 86_400_000) } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { branch: { select: { name: true } } },
    });
    return rows.map((d) => ({
      id: d.id.toString(),
      reference: `PND-${d.id}`,
      status: d.status,
      // The seller cannot fix an unmapped zone, so they are told what is
      // happening rather than what went wrong inside our pricing.
      note: d.status === 'CONVERTED'
        ? `Booked as ${d.convertedTrackingNumber}`
        : 'Our team is confirming the delivery charge for this town.',
      recipient_name: d.recipientName,
      recipient_phone: d.recipientPhone,
      city_label: d.cityLabel,
      branch: d.branch?.name ?? null,
      weight_grams: d.weightGrams,
      cod_minor: d.codAmountMinor.toString(),
      tracking_number: d.convertedTrackingNumber,
      created_at: d.createdAt,
    }));
  }

  private async openDraft(draftId: bigint) {
    const draft = await this.prisma.orderDraft.findUnique({ where: { id: draftId } });
    if (!draft) throw new NotFoundException({ code: 'DRAFT_NOT_FOUND', message: 'That pending booking does not exist' });
    if (draft.status !== 'OPEN') {
      throw new BadRequestException({
        code: 'DRAFT_ALREADY_RESOLVED',
        message: draft.status === 'CONVERTED'
          ? `This pending booking was already booked as ${draft.convertedTrackingNumber ?? 'a shipment'}`
          : 'This pending booking was already discarded',
      });
    }
    return draft;
  }

  /**
   * Resolves the party that handed the parcel over.
   *
   * An `id` is looked up inside the seller's own list — a customer id from
   * another merchant must not be attachable, or one seller could read another's
   * customer names off their own shipment list. A bare name and phone is
   * upserted, so booking for a walk-in is one form rather than two.
   *
   * Only blank fields on an existing row are filled in: a booking clerk typing
   * a short name must not overwrite the record the seller curated.
   */
  private async resolveCustomer(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    sellerId: number,
    customer: CreateOrderInput['customer'],
    createdBy: bigint,
  ): Promise<{ id: bigint } | null> {
    if (!customer) return null;

    if (customer.id != null) {
      const row = await tx.customer.findFirst({
        where: { id: customer.id, companyId: 1, sellerId },
        select: { id: true, blockedAt: true },
      });
      if (!row) throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND', message: 'That customer does not belong to this seller' });
      if (row.blockedAt) throw new BadRequestException({ code: 'CUSTOMER_BLOCKED', message: 'This customer is blocked and cannot be booked against' });
      return { id: row.id };
    }

    const phone = customer.phone?.trim();
    const name = customer.name?.trim();
    if (!phone || !name) {
      throw new BadRequestException({ code: 'CUSTOMER_REQUIRED', message: 'A customer needs a name and a phone number' });
    }

    const existing = await tx.customer.findUnique({
      where: { companyId_sellerId_phone: { companyId: 1, sellerId, phone } },
      select: { id: true, blockedAt: true, email: true, nic: true, addressLine1: true, cityId: true },
    });
    if (!existing) {
      return tx.customer.create({
        data: {
          companyId: 1, sellerId, name, phone,
          email: customer.email?.trim() || null,
          nic: customer.nic?.trim() || null,
          addressLine1: customer.addressLine1?.trim() || null,
          cityId: customer.cityId ?? null,
          createdBy,
        },
        select: { id: true },
      });
    }
    if (existing.blockedAt) throw new BadRequestException({ code: 'CUSTOMER_BLOCKED', message: 'This customer is blocked and cannot be booked against' });
    return tx.customer.update({
      where: { id: existing.id },
      data: {
        email: existing.email ? undefined : (customer.email?.trim() || undefined),
        nic: existing.nic ? undefined : (customer.nic?.trim() || undefined),
        addressLine1: existing.addressLine1 ? undefined : (customer.addressLine1?.trim() || undefined),
        cityId: existing.cityId ? undefined : (customer.cityId ?? undefined),
      },
      select: { id: true },
    });
  }
}
