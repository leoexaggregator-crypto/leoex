import { BadRequestException, Injectable } from '@nestjs/common';
import { money } from '@avc/money';
import { PrismaService } from '../../common/prisma.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { applyRateMode, computeQuote, PricingError, type RateContext } from '../pricing/pricing-engine.js';

/**
 * A seller's effective rate card, computed by the pricing engine itself.
 *
 * Every cell is a real quote taken at the top of its weight slab with no COD,
 * so the grid can never disagree with what a booking is charged. This was the
 * seller portal's `/rates` endpoint until the admin agreement needed exactly
 * the same numbers — two implementations of "what does this shop pay" is how a
 * signed contract and a live invoice end up disagreeing.
 */
@Injectable()
export class SellerRatesService {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService) {}

  async build(sellerId: number) {
    const seller = await this.prisma.seller.findUniqueOrThrow({
      where: { id: sellerId },
      include: { pricing: { where: { effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] }, orderBy: { effectiveFrom: 'desc' }, take: 1, include: { plan: true } } },
    });
    const plan = seller.pricing[0]?.plan;
    if (!plan) {
      throw new BadRequestException({ code: 'NO_PRICING_PLAN', message: 'No pricing plan has been assigned yet — rates appear once your account is approved' });
    }

    const [zones, slabs, couriers, feeRules] = await Promise.all([
      this.prisma.zone.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, include: { _count: { select: { cities: true } } } }),
      this.prisma.weightSlab.findMany({ where: { companyId: 1 }, orderBy: [{ sort: 'asc' }, { fromGrams: 'asc' }] }),
      this.prisma.courier.findMany({
        where: { isActive: true, archivedAt: null, rateCards: { some: { status: 'PUBLISHED' } } },
        orderBy: { priority: 'asc' },
        include: { services: { where: { isActive: true }, orderBy: { id: 'asc' } } },
      }),
      this.prisma.feeRule.findMany({
        where: { isActive: true, feeType: { in: ['COD', 'RETURN'] }, OR: [{ planId: plan.id }, { sellerId }, { planId: null, sellerId: null }] },
        orderBy: { specificity: 'desc' },
      }),
    ]);

    const at = new Date();
    const cards = [];
    const international: { courier_id: number; courier: string; service: string; countries: { id: number; iso2: string; name: string }[]; cells: { country_id: number; weight_slab_id: number; customer_charge_minor: string | null }[] }[] = [];
    const activeCountries = await this.prisma.country.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, iso2: true, name: true } });
    for (const courier of couriers) {
      const domestic = courier.services.find((s) => s.scope === 'DOMESTIC');
      const intl = courier.services.find((s) => s.scope === 'INTERNATIONAL');
      const rules = await this.orders.ruleSetFor(courier.id, plan.id, sellerId, plan.maxSellerMarginMinor, plan.spreadSellerShareBp);
      if (domestic) {
        const cells: { zone_id: number; weight_slab_id: number; customer_charge_minor: string | null; seller_profit_minor: string | null; reason: string | null }[] = [];
        for (const zone of zones) {
          for (const slab of slabs) {
            const ctx: RateContext = {
              sellerId, branchId: null, planId: plan.id, courierId: courier.id, courierServiceId: domestic.id,
              zoneId: zone.id, countryId: zone.countryId, weightSlabId: slab.id,
              weightGrams: slab.fromGrams > 1000 ? slab.fromGrams - 1 : slab.toGrams, declaredValueMinor: 0n, codAmountMinor: 0n,
              currency: seller.currency, at,
            };
            try {
              const q = computeQuote(ctx, rules);
              // The seller's own share (plan revenue share + any uplift) — never the carrier cost or our margin.
              cells.push({ zone_id: zone.id, weight_slab_id: slab.id, customer_charge_minor: q.customerCharge.minor.toString(), seller_profit_minor: q.sellerMargin.minor.toString(), reason: null });
            } catch (e) {
              cells.push({ zone_id: zone.id, weight_slab_id: slab.id, customer_charge_minor: null, seller_profit_minor: null, reason: e instanceof PricingError ? e.code : 'UNAVAILABLE' });
            }
          }
        }
        cards.push({ courier_id: courier.id, courier: courier.name, service: domestic.name, cells });
      }
      if (intl) {
        // Only countries this carrier actually prices, so the seller does not see a wall of dashes.
        const priced = new Set(rules.pricingRules.filter((r) => r.countryId != null && r.zoneId == null).map((r) => r.countryId!));
        const countries = activeCountries.filter((c) => priced.has(c.id));
        const cells: { country_id: number; weight_slab_id: number; customer_charge_minor: string | null }[] = [];
        for (const c of countries) {
          for (const slab of slabs) {
            const ctx: RateContext = {
              sellerId, branchId: null, planId: plan.id, courierId: courier.id, courierServiceId: intl.id,
              zoneId: null, countryId: c.id, weightSlabId: slab.id,
              weightGrams: slab.fromGrams > 1000 ? slab.fromGrams - 1 : slab.toGrams, declaredValueMinor: 0n, codAmountMinor: 0n, currency: seller.currency, at,
            };
            try { cells.push({ country_id: c.id, weight_slab_id: slab.id, customer_charge_minor: computeQuote(ctx, rules).customerCharge.minor.toString() }); }
            catch { cells.push({ country_id: c.id, weight_slab_id: slab.id, customer_charge_minor: null }); }
          }
        }
        if (countries.length > 0) international.push({ courier_id: courier.id, courier: courier.name, service: intl.name, countries, cells });
      }
    }

    const pick = (type: 'COD' | 'RETURN') => {
      const r = feeRules.filter((f) => f.feeType === type && f.courierId == null && (f.sellerId == null || f.sellerId === sellerId) && (f.planId == null || f.planId === plan.id))
        .sort((a, b) => (b.sellerId != null ? 64 : 0) + (b.planId != null ? 1 : 0) - ((a.sellerId != null ? 64 : 0) + (a.planId != null ? 1 : 0)))[0];
      if (!r) return null;
      // Worked example on Rs. 5,000 so the seller sees a number, not a formula.
      const example = applyRateMode(money(500_000n, seller.currency), r, seller.currency);
      return {
        mode: r.mode, flat_minor: r.flatMinor.toString(), percent_bp: r.percentBp,
        min_minor: r.minMinor?.toString() ?? null, max_minor: r.maxMinor?.toString() ?? null,
        example_on_minor: '500000', example_fee_minor: example.minor.toString(),
      };
    };

    return {
      plan: { name: plan.name, description: plan.description },
      currency: seller.currency,
      zones: zones.map((z) => ({ id: z.id, code: z.code, name: z.name, cities: z._count.cities })),
      slabs: slabs.map((s) => ({ id: s.id, label: s.label, from_grams: s.fromGrams, to_grams: s.toGrams })),
      cards,
      international,
      cod_fee: pick('COD'),
      return_fee: pick('RETURN'),
      note: 'Prices are what your customer pays for delivery, before any COD handling fee deducted from your settlement. Your profit is your share of each delivery charge, paid to you when the parcel is delivered. Heavier parcels above the top slab are charged per extra kilogram.',
    };
  }
}

export type SellerRates = Awaited<ReturnType<SellerRatesService['build']>>;
