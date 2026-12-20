import { BadRequestException, Body, Controller, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { money } from '@avc/money';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { CUSTOMER_CHARGE_TYPES, CUSTOMER_FEE_TYPES, FREIGHT_TYPES, sumTypes } from '../../common/charges.js';
import { OrdersService } from '../orders/orders.service.js';
import { applyRateMode } from '../pricing/pricing-engine.js';
import { outboundOwedBySeller, pickReturnRule, readOutboundLegBilling } from '../settlement/return-policy.js';

class ExplainDto {
  @IsInt() sellerId!: number;
  @IsOptional() @IsInt() branchId?: number;
  @IsInt() destCityId!: number;
  @IsInt() @Min(1) @Max(100_000) weightGrams!: number;
  /** The shop's own sale, in cents. Zero for a prepaid parcel. */
  @IsOptional() @IsInt() @Min(0) codAmountMinor?: number;
  @IsOptional() @IsIn(['SENDER', 'RECIPIENT']) deliveryPayer?: 'SENDER' | 'RECIPIENT';
}

const s = (v: bigint) => v.toString();

/**
 * "How is this price built?" — for one parcel, every carrier side by side:
 * what the delivery company charges us, what the merchant or customer pays,
 * and who keeps what, plus what happens if the parcel comes back.
 *
 * It runs the real quote (OrdersService.quote), the very call booking makes,
 * so it cannot drift from what a seller is actually charged — unlike the old
 * simulator, which re-implemented rule matching and stopped at the base rate.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminPricingExplainController {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService) {}

  @Post('pricing/explain')
  @RequirePermission('pricing.simulate')
  async explain(@Body() dto: ExplainDto) {
    const branch = dto.branchId != null
      ? await this.prisma.branch.findFirst({ where: { id: dto.branchId, sellerId: dto.sellerId, deletedAt: null }, include: { address: { select: { cityName: true } } } })
      : await this.prisma.branch.findFirst({ where: { sellerId: dto.sellerId, deletedAt: null, isActive: true }, orderBy: { id: 'asc' }, include: { address: { select: { cityName: true } } } });
    if (!branch) throw new BadRequestException({ code: 'NO_BRANCH', message: 'This shop has no active branch to send from' });
    const [city, plan, returnRules, billing] = await Promise.all([
      this.prisma.city.findUnique({ where: { id: dto.destCityId }, include: { zone: { select: { code: true, name: true } } } }),
      this.prisma.sellerPricing.findFirst({ where: { sellerId: dto.sellerId, effectiveFrom: { lte: new Date() } }, orderBy: { effectiveFrom: 'desc' }, include: { plan: { select: { id: true, name: true } } } }),
      this.prisma.feeRule.findMany({ where: { isActive: true, feeType: 'RETURN' } }),
      readOutboundLegBilling(this.prisma),
    ]);
    if (!city) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'City not found' });

    const goods = BigInt(dto.codAmountMinor ?? 0);
    const payer = dto.deliveryPayer ?? 'SENDER';
    // Booking prices on the rider's collection; the quote itself does not
    // depend on the COD amount except for the COD fee, which is on the goods.
    const quote = await this.orders.quote({
      sellerId: dto.sellerId, branchId: branch.id, destCityId: dto.destCityId,
      weightGrams: dto.weightGrams, codAmountMinor: goods, declaredValueMinor: goods,
    });

    const options = quote.options.map((o) => {
      const lines = o.quote.lines.map((l) => ({ type: l.type, amountMinor: l.amount.minor, payee: l.payee as string, payer: l.payer as string }));
      const cur = o.quote.customerCharge.currency;
      const freight = sumTypes(lines, FREIGHT_TYPES);
      const platformMargin = sumTypes(lines, ['PLATFORM_MARGIN']);
      const sellerMargin = sumTypes(lines, ['SELLER_MARGIN']);
      const customerFees = sumTypes(lines, CUSTOMER_FEE_TYPES);
      const codFee = sumTypes(lines, ['COD_FEE']);
      const charge = sumTypes(lines, CUSTOMER_CHARGE_TYPES);
      const rule = pickReturnRule(returnRules, { sellerId: dto.sellerId, planId: plan?.planId ?? null, courierId: o.courierId });
      const returnFee = rule ? applyRateMode(money(freight, cur), rule, cur).minor : 0n;
      const returnCarrier = rule?.courierCostMinor ?? 0n;
      const owedOnReturn = outboundOwedBySeller(billing, freight, charge, sellerMargin);
      return {
        courier_id: o.courierId, courier: o.courierName, service: o.serviceName,
        transit_hours: o.transitHours,
        // 1 — what the delivery company charges us
        carrier: {
          lines: o.quote.lines.filter((l) => l.payee === 'COURIER').map((l) => ({ type: l.type, description: l.description, amount_minor: s(l.amount.minor), rule_id: l.pricingRuleId?.toString() ?? null })),
          total_minor: s(freight),
        },
        // 2 — what the merchant / customer pays for delivery
        customer: {
          lines: [
            { label: 'Delivery company cost (passed on)', amount_minor: s(freight) },
            { label: 'LEOEX margin', amount_minor: s(platformMargin) },
            { label: 'Merchant margin', amount_minor: s(sellerMargin) },
            ...(customerFees !== 0n ? [{ label: 'Other fees (pickup, insurance, tax…)', amount_minor: s(customerFees) }] : []),
          ],
          delivery_charge_minor: s(charge),
          payer,
          rider_collects_minor: s(payer === 'RECIPIENT' ? goods + charge : goods),
          cod_fee_minor: s(codFee),
        },
        // 3 — who keeps what when it is delivered
        split: {
          carrier_minor: s(freight),
          leoex_minor: s(platformMargin + customerFees + codFee),
          merchant_margin_minor: s(sellerMargin),
          // Goods + their margin − COD fee, less the charge when the sender paid it at the counter.
          merchant_net_minor: s(goods + sellerMargin - codFee - (payer === 'SENDER' ? charge : 0n)),
        },
        // 4 — if it comes back
        if_returned: {
          billing,
          outbound_billed_to_merchant_minor: s(owedOnReturn),
          return_fee_minor: s(returnFee),
          carrier_return_cost_minor: s(returnCarrier),
          carrier_total_minor: s(freight + returnCarrier),
          leoex_result_minor: s(owedOnReturn + returnFee - freight - returnCarrier),
          return_rule_id: rule ? rule.id.toString() : null,
        },
        steps: o.quote.trace,
      };
    });

    return {
      parcel: {
        seller_id: dto.sellerId, from_branch: branch.name, from_city: branch.address?.cityName ?? null,
        to_city: city.name, to_district: city.district, platform_zone: city.zone ? `${city.zone.code} — ${city.zone.name}` : null,
        weight_grams: dto.weightGrams, goods_minor: s(goods), plan: plan?.plan.name ?? null,
      },
      options,
      excluded: quote.excluded.map((e) => ({ courier: e.courierName, reason: e.reason })),
    };
  }
}
