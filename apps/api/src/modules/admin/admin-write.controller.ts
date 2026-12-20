import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpException,
  NotFoundException, Param, Patch, Post, UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsNumberString,
  IsOptional, IsString, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { IsMinorAmount, bigIntId, intId, minor, minorOr } from '../../common/validators.js';
import { computeSpecificity } from '../pricing/specificity.js';
import { applyRateMode } from '../pricing/pricing-engine.js';
import { StatementService } from '../settlement/statement.service.js';
import { COLLECTION_METHODS, SELLER_REMITTANCE, collectionNote, type CollectionMethod } from '../settlement/collections.js';
import { OrdersService } from '../orders/orders.service.js';
import { money } from '@avc/money';
import { postReturnFee, postReturnFeeWaiver, postSettlementPayout, postUndeliveredLeg, type OutboundLegBilling } from '../ledger/ledger.js';
import { adjustmentPosting } from '../settlement/collections.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { CUSTOMER_FEE_TYPES, FREIGHT_TYPES, sumTypes } from '../../common/charges.js';
import { pickReturnRule, readOutboundLegBilling } from '../settlement/return-policy.js';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { WeeklyDueService } from '../settlement/weekly-due.service.js';
import { CurrentUser, Idempotent, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { checkPolicy, hashPassword } from '../identity/password.js';
import { holdsPermission, isSuperAdmin, type Principal } from '../identity/authorization.js';

// ─── DTOs ───────────────────────────────────────────────────────────────────

class RateRuleDto {
  @IsNumberString({ no_symbols: true }) @MaxLength(18) rateCardId!: string;
  @IsOptional() @IsInt() sellerId?: number;
  @IsOptional() @IsInt() planId?: number;
  @IsOptional() @IsInt() courierServiceId?: number;
  @IsOptional() @IsInt() zoneId?: number;
  @IsOptional() @IsInt() countryId?: number;
  @IsOptional() @IsInt() weightSlabId?: number;
  @IsMinorAmount() baseMinor!: string;
  @IsOptional() @IsMinorAmount() perUnitMinor?: string;
  @IsOptional() @IsInt() @Min(1) unitGrams?: number;
  @IsOptional() @IsInt() @Min(0) fuelSurchargeBp?: number;
  @IsOptional() @IsMinorAmount() remoteAreaMinor?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class MarginRuleDto {
  @IsIn(['PLATFORM', 'SELLER']) party!: 'PLATFORM' | 'SELLER';
  @IsIn(['FLAT', 'PERCENT', 'HYBRID', 'SLAB']) mode!: 'FLAT' | 'PERCENT' | 'HYBRID' | 'SLAB';
  @IsOptional() @IsInt() planId?: number;
  @IsOptional() @IsInt() sellerId?: number;
  @IsOptional() @IsInt() courierId?: number;
  @IsOptional() @IsInt() countryId?: number;
  @IsOptional() @IsMinorAmount() flatMinor?: string;
  @IsOptional() @IsInt() @Min(0) percentBp?: number;
  @IsOptional() @IsMinorAmount() minMinor?: string;
  @IsOptional() @IsMinorAmount() maxMinor?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class FeeRuleDto {
  /** What the carrier charges us for this event (e.g. DEX's return charge). */
  @IsOptional() @IsMinorAmount() courierCostMinor?: string;
  @IsIn(['COD', 'RETURN', 'PICKUP', 'INSURANCE', 'PACKAGING', 'FUEL', 'REATTEMPT']) feeType!: string;
  @IsIn(['FLAT', 'PERCENT', 'HYBRID', 'SLAB']) mode!: 'FLAT' | 'PERCENT' | 'HYBRID' | 'SLAB';
  @IsOptional() @IsInt() planId?: number;
  @IsOptional() @IsInt() sellerId?: number;
  @IsOptional() @IsInt() courierId?: number;
  @IsOptional() @IsMinorAmount() flatMinor?: string;
  @IsOptional() @IsInt() @Min(0) percentBp?: number;
  @IsOptional() @IsMinorAmount() minMinor?: string;
  @IsOptional() @IsMinorAmount() maxMinor?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class PlanDto {
  @IsString() @MinLength(2) @MaxLength(60) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsMinorAmount() maxSellerMarginMinor?: string;
  /** Seller's share of (sell price − courier cost) on price-list cells, basis points: 5000 = 50%. */
  @IsOptional() @IsInt() @Min(0) @Max(10000) spreadSellerShareBp?: number;
  @IsOptional() @IsIn(['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'THRESHOLD']) settlementCycle?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class RateCardDto {
  @IsInt() courierId!: number;
  @IsOptional() @IsInt() planId?: number;
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
  @IsOptional() @IsString() currency?: string;
}

class SellerUpdateDto {
  @IsOptional() @IsString() @MaxLength(160) businessName?: string;
  @IsOptional() @IsString() @MaxLength(120) ownerName?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsInt() planId?: number;
  @IsOptional() @IsIn(['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'THRESHOLD']) settlementCycle?: string;
  @IsOptional() @IsInt() @Min(0) settlementHoldDays?: number;
  @IsOptional() @IsIn(['COD_INCLUSIVE', 'SELLER_PAID']) codMode?: string;
  @IsOptional() @IsMinorAmount() riskLimitMinor?: string;
  /** Zero means no limit — the same thing it meant before the column existed. */
  @IsOptional() @IsMinorAmount() creditLimitMinor?: string;
  @IsOptional() @IsIn(['MANUAL', 'CHEAPEST', 'FASTEST', 'RECOMMENDED', 'PRIORITY']) selectionStrategy?: string;
  /** A shop for trying the system out: left out of every company-wide total. */
  @IsOptional() @IsBoolean() isTest?: boolean;
}

class BranchDto {
  @IsInt() sellerId!: number;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(20) code?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsString() @MinLength(3) @MaxLength(200) line1!: string;
  @IsInt() cityId!: number;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CityDto {
  @IsInt() countryId!: number;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(120) district?: string;
  @IsOptional() @IsString() @MaxLength(20) postalPrefix?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** Where the city sits. Every branch in it is pinned here until the branch itself has coordinates. */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
}

class AdjustmentDto {
  @IsInt() sellerId!: number;
  @IsMinorAmount() amountMinor!: string;
  @IsIn(['CREDIT', 'DEBIT']) direction!: 'CREDIT' | 'DEBIT';
  @IsString() @MinLength(2) @MaxLength(60) reasonCode!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class SettlementRunDto {
  @IsInt() sellerId!: number;
  @IsDateString() periodFrom!: string;
  @IsDateString() periodTo!: string;
}

/** Draft this cycle's statements for several sellers at once. */
class RunCycleDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsInt({ each: true }) sellerIds!: number[];
}

/** Cash the seller handed back. */
class CollectionDto {
  @IsString() amountMinor!: string;
  @IsIn(COLLECTION_METHODS) method!: CollectionMethod;
  @IsOptional() @IsString() @MaxLength(80) reference?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class ReturnDecisionDto {
  @IsIn(['ACCEPT', 'REJECT', 'RECEIVE', 'WAIVE_FEE']) action!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsMinorAmount() feeMinor?: string;
  @IsOptional() @IsBoolean() carrierAtFault?: boolean;
}

class PasswordResetDto {
  @IsString() @MinLength(10) @MaxLength(200) password!: string;
}

class PlanDuplicateDto {
  @IsString() @MinLength(2) @MaxLength(60) code!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
}

class SlabUpdateDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) label?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) sort?: number;
}

class ZoneUpdateDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
}

class ReasonDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

class MarkPaidDto {
  @IsString() @MinLength(1) @MaxLength(120) reference!: string;
}

class RecipientBlockDto {
  @IsBoolean() blocked!: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

// PATCH bodies. `Partial<Dto>` erased the class at runtime, so the global
// ValidationPipe had nothing to validate against and every field went
// through unchecked. PartialType keeps the constraints and makes each optional.
class RateRuleUpdateDto extends PartialType(RateRuleDto) {}
class MarginRuleUpdateDto extends PartialType(MarginRuleDto) {}
class FeeRuleUpdateDto extends PartialType(FeeRuleDto) {}
class PlanUpdateDto extends PartialType(PlanDto) {}
class BranchUpdateDto extends PartialType(BranchDto) {}
class CityUpdateDto extends PartialType(CityDto) {}

/** Advisory-lock namespace for drafting one seller's settlement at a time. */
const SETTLEMENT_RUN_LOCK = 5401;

@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminWriteController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly statements: StatementService,
    private readonly orders: OrdersService,
    private readonly weekly: WeeklyDueService,
  ) {}

  // ═══ Pricing rules ══════════════════════════════════════════════════════

  /**
   * Creates a rate rule.
   *
   * Specificity is computed here rather than accepted from the client — it is
   * the entire basis of which rule wins, and a caller-supplied score would let
   * a mistake silently outrank a negotiated seller rate.
   */
  @Post('pricing/rates')
  @RequirePermission('pricing_rule.write')
  async createRate(@Body() dto: RateRuleDto, @CurrentUser() p: Principal) {
    const card = await this.prisma.rateCard.findUnique({ where: { id: bigIntId(dto.rateCardId, 'rateCardId') } });
    if (!card) throw new BadRequestException({ code: 'RATE_CARD_NOT_FOUND', message: 'Rate card not found' });

    const dims = {
      sellerId: dto.sellerId ?? null, branchId: null, courierServiceId: dto.courierServiceId ?? null,
      zoneId: dto.zoneId ?? null, countryId: dto.countryId ?? null,
      weightSlabId: dto.weightSlabId ?? null, planId: dto.planId ?? card.planId ?? null,
    };

    // Two rules with identical dimensions have identical specificity, and which
    // one wins then depends on effective date alone — a coin flip an operator
    // cannot see. Refuse rather than create the ambiguity.
    const clash = await this.prisma.pricingRule.findFirst({
      where: {
        rateCardId: card.id, isActive: true,
        sellerId: dims.sellerId, courierServiceId: dims.courierServiceId,
        zoneId: dims.zoneId, weightSlabId: dims.weightSlabId, planId: dims.planId,
        countryId: dims.countryId, branchId: dims.branchId ?? null,
      },
    });
    if (clash) {
      throw new BadRequestException({
        code: 'DUPLICATE_RULE',
        message: `Rule #${clash.id} already covers exactly this combination. Edit it instead of adding a second one that would compete with it.`,
      });
    }

    const rule = await this.prisma.pricingRule.create({
      data: {
        companyId: 1, rateCardId: card.id, ...dims,
        baseMinor: minor(dto.baseMinor, 'baseMinor'),
        perUnitMinor: minorOr(dto.perUnitMinor, 0n, 'perUnitMinor'),
        unitGrams: dto.unitGrams ?? 1000,
        fuelSurchargeBp: dto.fuelSurchargeBp ?? 0,
        remoteAreaMinor: minorOr(dto.remoteAreaMinor, 0n, 'remoteAreaMinor'),
        currency: card.currency,
        specificity: computeSpecificity(dims),
        isActive: dto.isActive ?? true,
        createdBy: BigInt(p.userId),
      },
    });
    await this.audit(p, 'PricingRule', rule.id, 'pricing_rule.created', null,
      { base: dto.baseMinor, specificity: rule.specificity }, true);
    return { id: rule.id.toString(), specificity: rule.specificity };
  }

  @Patch('pricing/rates/:id')
  @RequirePermission('pricing_rule.write')
  async updateRate(@Param('id') id: string, @Body() dto: RateRuleUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.pricingRule.findUnique({ where: { id: bigIntId(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rule not found' });

    const rule = await this.prisma.pricingRule.update({
      where: { id: bigIntId(id) },
      data: {
        baseMinor: dto.baseMinor != null ? minor(dto.baseMinor, 'baseMinor') : undefined,
        perUnitMinor: dto.perUnitMinor != null ? minor(dto.perUnitMinor, 'perUnitMinor') : undefined,
        unitGrams: dto.unitGrams, fuelSurchargeBp: dto.fuelSurchargeBp,
        remoteAreaMinor: dto.remoteAreaMinor != null ? minor(dto.remoteAreaMinor, 'remoteAreaMinor') : undefined,
        isActive: dto.isActive,
      },
    });
    await this.audit(p, 'PricingRule', rule.id, 'pricing_rule.updated',
      { base: before.baseMinor.toString(), active: before.isActive },
      { base: rule.baseMinor.toString(), active: rule.isActive }, true);
    // Shipments already quoted keep their frozen price — this only affects new quotes.
    return { id: rule.id.toString(), affects: 'future quotes only' };
  }

  @Delete('pricing/rates/:id')
  @RequirePermission('pricing_rule.write')
  async deactivateRate(@Param('id') id: string, @CurrentUser() p: Principal) {
    // Deactivated, never deleted: a rule referenced by a historic charge line
    // must remain resolvable so "why was this Rs. 475?" stays answerable.
    const rule = await this.prisma.pricingRule.update({
      where: { id: bigIntId(id) }, data: { isActive: false, effectiveTo: new Date() },
    });
    await this.audit(p, 'PricingRule', rule.id, 'pricing_rule.deactivated', null, null, true);
    return { id: rule.id.toString(), is_active: false };
  }

  // ═══ Margins and fees ═══════════════════════════════════════════════════

  @Post('pricing/margins')
  @RequirePermission('pricing_rule.write')
  async createMargin(@Body() dto: MarginRuleDto, @CurrentUser() p: Principal) {
    this.assertModeValues(dto.mode, dto.flatMinor, dto.percentBp);
    // Same weights as rate rules: seller 64, carrier 16, country 4, plan 1.
    const specificity = (dto.sellerId ? 64 : 0) + (dto.courierId ? 16 : 0) + (dto.countryId ? 4 : 0) + (dto.planId ? 1 : 0);
    const rule = await this.prisma.marginRule.create({
      data: {
        companyId: 1, party: dto.party, mode: dto.mode,
        planId: dto.planId ?? null, sellerId: dto.sellerId ?? null,
        courierId: dto.courierId ?? null, countryId: dto.countryId ?? null,
        flatMinor: minorOr(dto.flatMinor, 0n, 'flatMinor'), percentBp: dto.percentBp ?? 0,
        minMinor: dto.minMinor != null ? minor(dto.minMinor, 'minMinor') : null,
        maxMinor: dto.maxMinor != null ? minor(dto.maxMinor, 'maxMinor') : null,
        specificity, isActive: dto.isActive ?? true, createdBy: BigInt(p.userId),
      },
    });
    await this.audit(p, 'MarginRule', rule.id, 'margin_rule.created', null,
      { party: dto.party, mode: dto.mode }, true);
    return { id: rule.id.toString(), specificity };
  }

  @Patch('pricing/margins/:id')
  @RequirePermission('pricing_rule.write')
  async updateMargin(@Param('id') id: string, @Body() dto: MarginRuleUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.marginRule.findUnique({ where: { id: bigIntId(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rule not found' });
    if (dto.mode) this.assertModeValues(dto.mode, dto.flatMinor ?? before.flatMinor.toString(), dto.percentBp ?? before.percentBp);

    const rule = await this.prisma.marginRule.update({
      where: { id: bigIntId(id) },
      data: {
        mode: dto.mode, flatMinor: dto.flatMinor != null ? minor(dto.flatMinor, 'flatMinor') : undefined,
        percentBp: dto.percentBp,
        minMinor: dto.minMinor != null ? minor(dto.minMinor, 'minMinor') : undefined,
        maxMinor: dto.maxMinor != null ? minor(dto.maxMinor, 'maxMinor') : undefined,
        isActive: dto.isActive,
      },
    });
    await this.audit(p, 'MarginRule', rule.id, 'margin_rule.updated',
      { mode: before.mode, flat: before.flatMinor.toString(), bp: before.percentBp },
      { mode: rule.mode, flat: rule.flatMinor.toString(), bp: rule.percentBp }, true);
    return { id: rule.id.toString() };
  }

  @Delete('pricing/margins/:id')
  @RequirePermission('pricing_rule.write')
  async deactivateMargin(@Param('id') id: string, @CurrentUser() p: Principal) {
    await this.prisma.marginRule.update({ where: { id: bigIntId(id) }, data: { isActive: false } });
    await this.audit(p, 'MarginRule', bigIntId(id), 'margin_rule.deactivated', null, null, true);
    return { id, is_active: false };
  }

  @Post('pricing/fees')
  @RequirePermission('pricing_rule.write')
  async createFee(@Body() dto: FeeRuleDto, @CurrentUser() p: Principal) {
    this.assertModeValues(dto.mode, dto.flatMinor, dto.percentBp);
    const specificity = (dto.sellerId ? 64 : 0) + (dto.courierId ? 8 : 0) + (dto.planId ? 1 : 0);
    const rule = await this.prisma.feeRule.create({
      data: {
        companyId: 1, feeType: dto.feeType as never, mode: dto.mode,
        planId: dto.planId ?? null, sellerId: dto.sellerId ?? null, courierId: dto.courierId ?? null,
        flatMinor: minorOr(dto.flatMinor, 0n, 'flatMinor'), percentBp: dto.percentBp ?? 0,
        minMinor: dto.minMinor != null ? minor(dto.minMinor, 'minMinor') : null,
        maxMinor: dto.maxMinor != null ? minor(dto.maxMinor, 'maxMinor') : null,
        courierCostMinor: minorOr(dto.courierCostMinor, 0n, 'courierCostMinor'),
        specificity, isActive: dto.isActive ?? true, createdBy: BigInt(p.userId),
      },
    });
    await this.audit(p, 'FeeRule', rule.id, 'fee_rule.created', null, { feeType: dto.feeType }, true);
    return { id: rule.id.toString() };
  }

  @Patch('pricing/fees/:id')
  @RequirePermission('pricing_rule.write')
  async updateFee(@Param('id') id: string, @Body() dto: FeeRuleUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.feeRule.findUnique({ where: { id: bigIntId(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rule not found' });
    const rule = await this.prisma.feeRule.update({
      where: { id: bigIntId(id) },
      data: {
        mode: dto.mode, flatMinor: dto.flatMinor != null ? minor(dto.flatMinor, 'flatMinor') : undefined,
        percentBp: dto.percentBp,
        minMinor: dto.minMinor != null ? minor(dto.minMinor, 'minMinor') : undefined,
        maxMinor: dto.maxMinor != null ? minor(dto.maxMinor, 'maxMinor') : undefined,
        courierCostMinor: dto.courierCostMinor != null ? minor(dto.courierCostMinor, 'courierCostMinor') : undefined,
        isActive: dto.isActive,
      },
    });
    await this.audit(p, 'FeeRule', rule.id, 'fee_rule.updated',
      { flat: before.flatMinor.toString(), bp: before.percentBp },
      { flat: rule.flatMinor.toString(), bp: rule.percentBp }, true);
    return { id: rule.id.toString() };
  }

  @Delete('pricing/fees/:id')
  @RequirePermission('pricing_rule.write')
  async deactivateFee(@Param('id') id: string, @CurrentUser() p: Principal) {
    await this.prisma.feeRule.update({ where: { id: bigIntId(id) }, data: { isActive: false } });
    await this.audit(p, 'FeeRule', bigIntId(id), 'fee_rule.deactivated', null, null, true);
    return { id, is_active: false };
  }

  // ═══ Plans and rate cards ═══════════════════════════════════════════════

  @Post('pricing/plans')
  @RequirePermission('pricing_plan.manage')
  async createPlan(@Body() dto: PlanDto, @CurrentUser() p: Principal) {
    if (dto.isDefault) {
      await this.prisma.pricingPlan.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    }
    const plan = await this.prisma.pricingPlan.create({
      data: {
        companyId: 1, code: dto.code.trim().toUpperCase(), name: dto.name.trim(),
        description: dto.description ?? null,
        maxSellerMarginMinor: dto.maxSellerMarginMinor != null ? minor(dto.maxSellerMarginMinor, 'maxSellerMarginMinor') : null,
        spreadSellerShareBp: dto.spreadSellerShareBp ?? 0,
        settlementCycle: (dto.settlementCycle ?? 'WEEKLY') as never,
        isActive: dto.isActive ?? true, isDefault: dto.isDefault ?? false,
      },
    });
    await this.audit(p, 'PricingPlan', plan.id, 'pricing_plan.created', null, { code: plan.code }, true);
    return { id: plan.id, code: plan.code };
  }

  @Patch('pricing/plans/:id')
  @RequirePermission('pricing_plan.manage')
  async updatePlan(@Param('id') id: string, @Body() dto: PlanUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.pricingPlan.findUnique({ where: { id: intId(id) } });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Plan not found' });
    if (dto.isDefault) {
      await this.prisma.pricingPlan.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    }
    if (dto.isActive === false && before.isDefault) {
      throw new BadRequestException({
        code: 'CANNOT_DISABLE_DEFAULT',
        message: 'This is the default plan — new sellers would be approved with no pricing at all. Make another plan the default first.',
      });
    }
    const plan = await this.prisma.pricingPlan.update({
      where: { id: intId(id) },
      data: {
        name: dto.name?.trim(), description: dto.description,
        maxSellerMarginMinor: dto.maxSellerMarginMinor != null ? minor(dto.maxSellerMarginMinor, 'maxSellerMarginMinor') : undefined,
        spreadSellerShareBp: dto.spreadSellerShareBp,
        settlementCycle: dto.settlementCycle as never,
        isActive: dto.isActive, isDefault: dto.isDefault,
      },
    });
    await this.audit(p, 'PricingPlan', plan.id, 'pricing_plan.updated',
      { name: before.name, isActive: before.isActive }, { name: plan.name, isActive: plan.isActive }, true);
    return { id: plan.id, name: plan.name };
  }

  /**
   * Duplicates a plan with all its margin and fee rules.
   *
   * Copying the rules is the point — an empty duplicate is worse than useless,
   * because a seller assigned to it would quote at zero margin.
   */
  @Post('pricing/plans/:id/duplicate')
  @RequirePermission('pricing_plan.manage')
  async duplicatePlan(@Param('id') id: string, @Body() body: PlanDuplicateDto, @CurrentUser() p: Principal) {
    const source = await this.prisma.pricingPlan.findUnique({
      where: { id: intId(id) },
      include: { marginRules: { where: { isActive: true } }, feeRules: { where: { isActive: true } } },
    });
    if (!source) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Plan not found' });

    const copy = await this.prisma.$transaction(async (tx) => {
      const plan = await tx.pricingPlan.create({
        data: {
          companyId: 1, code: body.code.trim().toUpperCase(), name: body.name.trim(),
          description: `Copied from ${source.name}`,
          maxSellerMarginMinor: source.maxSellerMarginMinor,
          spreadSellerShareBp: source.spreadSellerShareBp,
          settlementCycle: source.settlementCycle, isActive: false, isDefault: false,
        },
      });
      for (const m of source.marginRules) {
        await tx.marginRule.create({
          data: {
            companyId: 1, planId: plan.id, party: m.party, mode: m.mode,
            flatMinor: m.flatMinor, percentBp: m.percentBp,
            minMinor: m.minMinor, maxMinor: m.maxMinor,
            // The whole rule travels: carrier/country scope, slab table and
            // specificity — without them the copy quotes differently.
            courierId: m.courierId, countryId: m.countryId, sellerId: null,
            slabs: m.slabs as never, currency: m.currency,
            specificity: m.specificity, createdBy: BigInt(p.userId),
          },
        });
      }
      for (const f of source.feeRules) {
        await tx.feeRule.create({
          data: {
            companyId: 1, planId: plan.id, feeType: f.feeType, mode: f.mode,
            flatMinor: f.flatMinor, percentBp: f.percentBp,
            minMinor: f.minMinor, maxMinor: f.maxMinor,
            courierId: f.courierId, courierCostMinor: f.courierCostMinor, currency: f.currency,
            specificity: f.specificity, createdBy: BigInt(p.userId),
          },
        });
      }
      return plan;
    });

    await this.audit(p, 'PricingPlan', copy.id, 'pricing_plan.duplicated',
      { from: source.code }, { code: copy.code }, true);
    // Created inactive on purpose: review the copied rates before anyone is on it.
    return { id: copy.id, code: copy.code, is_active: false,
      rules_copied: source.marginRules.length + source.feeRules.length };
  }

  @Post('pricing/rate-cards')
  @RequirePermission('pricing_rule.write')
  async createRateCard(@Body() dto: RateCardDto, @CurrentUser() p: Principal) {
    const latest = await this.prisma.rateCard.findFirst({
      where: { courierId: dto.courierId, planId: dto.planId ?? null },
      orderBy: { version: 'desc' },
    });
    const card = await this.prisma.rateCard.create({
      data: {
        companyId: 1, courierId: dto.courierId, planId: dto.planId ?? null,
        version: (latest?.version ?? 0) + 1, name: dto.name.trim(),
        currency: dto.currency ?? 'LKR', status: 'DRAFT', effectiveFrom: new Date(),
      },
    });
    await this.audit(p, 'RateCard', card.id, 'rate_card.created', null, { name: card.name }, true);
    return { id: card.id.toString(), version: card.version, status: 'DRAFT' };
  }

  @Post('pricing/rate-cards/:id/publish')
  @RequirePermission('pricing_rule.write')
  async publishRateCard(@Param('id') id: string, @CurrentUser() p: Principal) {
    const card = await this.prisma.rateCard.findUnique({
      where: { id: bigIntId(id) }, include: { _count: { select: { rules: true } } },
    });
    if (!card) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Rate card not found' });
    if (card.status === 'ARCHIVED') {
      throw new BadRequestException({ code: 'CARD_ARCHIVED', message: 'This version is history. Create a new version instead of re-publishing it.' });
    }
    if (card._count.rules === 0) {
      throw new BadRequestException({
        code: 'EMPTY_RATE_CARD',
        message: 'This card has no rules. Publishing it would make the carrier unquotable rather than cheap.',
      });
    }

    await this.prisma.$transaction([
      // Only one published card per carrier and plan, or resolution becomes
      // a race between two live versions.
      this.prisma.rateCard.updateMany({
        where: { courierId: card.courierId, planId: card.planId, status: 'PUBLISHED' },
        data: { status: 'ARCHIVED', effectiveTo: new Date() },
      }),
      this.prisma.rateCard.update({
        where: { id: card.id },
        data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: BigInt(p.userId) },
      }),
    ]);
    await this.audit(p, 'RateCard', card.id, 'rate_card.published', null,
      { version: card.version, rules: card._count.rules }, true);
    return { id: card.id.toString(), status: 'PUBLISHED', rules: card._count.rules };
  }

  @Get('pricing/rate-cards')
  @RequirePermission('pricing.view')
  async rateCards() {
    const rows = await this.prisma.rateCard.findMany({
      orderBy: [{ courierId: 'asc' }, { version: 'desc' }],
      include: { courier: { select: { name: true } }, plan: { select: { name: true } }, _count: { select: { rules: true } } },
    });
    return rows.map((c) => ({
      id: c.id.toString(), name: c.name, courier: c.courier.name,
      plan: c.plan?.name ?? 'Any', version: c.version, status: c.status,
      currency: c.currency, rules: c._count.rules,
      effective_from: c.effectiveFrom, published_at: c.publishedAt,
    }));
  }

  // ═══ Sellers ════════════════════════════════════════════════════════════

  @Get('sellers/:id')
  @RequirePermission('seller.read')
  async seller(@Param('id') id: string, @CurrentUser() p: Principal) {
    const seesMoney = holdsPermission(p, 'finance.view').allowed;
    const s = await this.prisma.seller.findUnique({
      where: { id: intId(id) },
      include: {
        branches: { include: { address: true, _count: { select: { orders: true, staff: true } } } },
        bankAccounts: true, documents: true,
        pricing: { include: { plan: true }, orderBy: { effectiveFrom: 'desc' } },
        _count: { select: { orders: true, settlements: true } },
      },
    });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });

    const [shipments, delivered, failed, cod, revenue] = await Promise.all([
      this.prisma.shipment.count({ where: { order: { sellerId: s.id } } }),
      this.prisma.shipment.count({ where: { order: { sellerId: s.id }, status: 'DELIVERED' } }),
      this.prisma.shipment.count({ where: { order: { sellerId: s.id }, status: { in: ['FAILED', 'RETURNED'] } } }),
      this.prisma.codTransaction.aggregate({ where: { sellerId: s.id }, _sum: { expectedMinor: true } }),
      this.prisma.chargeLine.aggregate({
        where: { type: { in: ['PLATFORM_MARGIN', 'COD_FEE'] }, shipment: { order: { sellerId: s.id } } },
        _sum: { amountMinor: true },
      }),
    ]);

    return {
      id: s.id, business_name: s.businessName, owner_name: s.ownerName,
      phone: s.phone, email: s.email, status: s.status, status_reason: s.statusReason,
      registration_no: s.registrationNo, nic: s.nic,
      cod_mode: s.codMode, settlement_cycle: s.settlementCycle,
      settlement_hold_days: s.settlementHoldDays,
      risk_limit_minor: s.riskLimitMinor.toString(),
      credit_limit_minor: s.creditLimitMinor.toString(),
      selection_strategy: s.selectionStrategy,
      is_test: s.isTest,
      current_plan: s.pricing[0]?.plan ? { id: s.pricing[0].plan.id, name: s.pricing[0].plan.name } : null,
      plan_history: s.pricing.map((pr) => ({ plan: pr.plan.name, from: pr.effectiveFrom })),
      created_at: s.createdAt, approved_at: s.approvedAt,
      stats: {
        orders: s._count.orders, shipments, delivered, failed,
        success_rate: delivered + failed > 0 ? Math.round((delivered / (delivered + failed)) * 100) : null,
        settlements: s._count.settlements,
        // What this shop earns us is books, not operations: null for desks
        // without `finance.view`, and the screen leaves the card out.
        cod_volume_minor: seesMoney ? (cod._sum.expectedMinor ?? 0n).toString() : null,
        platform_revenue_minor: seesMoney ? (revenue._sum.amountMinor ?? 0n).toString() : null,
      },
      branches: s.branches.map((b) => ({
        id: b.id, name: b.name, code: b.code, phone: b.phone, is_active: b.isActive,
        address: b.address ? `${b.address.line1}, ${b.address.cityName}` : null,
        line1: b.address?.line1 ?? null, city_id: b.address?.cityId ?? null, postal_code: b.address?.postalCode ?? null,
        orders: b._count.orders, staff: b._count.staff,
      })),
      bank_accounts: s.bankAccounts.map((b) => ({
        id: b.id.toString(), bank: b.bankName, last4: b.accountNoLast4, holder: b.holderName,
        is_primary: b.isPrimary, verified: b.verifiedAt != null,
      })),
      documents: s.documents.map((d) => ({ id: d.id.toString(), type: d.type, status: d.status, reject_reason: d.rejectReason, uploaded_at: d.createdAt })),
    };
  }

  @Patch('sellers/:id')
  @RequirePermission('seller.update')
  async updateSeller(@Param('id') id: string, @Body() dto: SellerUpdateDto, @CurrentUser() p: Principal) {
    const before = await this.prisma.seller.findUnique({
      where: { id: intId(id) }, include: { pricing: { orderBy: { effectiveFrom: 'desc' }, take: 1 } },
    });
    if (!before) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });
    // Moves the company's totals, so it is a books decision, not a profile edit.
    if (dto.isTest !== undefined && dto.isTest !== before.isTest && !holdsPermission(p, 'finance.view').allowed) {
      throw new ForbiddenException({ code: 'NO_PERMISSION', message: 'Marking a shop as a test account needs the finance.view permission' });
    }

    const seller = await this.prisma.seller.update({
      where: { id: intId(id) },
      data: {
        businessName: dto.businessName?.trim(), ownerName: dto.ownerName?.trim(),
        phone: dto.phone?.trim(), email: dto.email?.trim().toLowerCase(),
        settlementCycle: dto.settlementCycle as never,
        settlementHoldDays: dto.settlementHoldDays,
        codMode: dto.codMode as never,
        riskLimitMinor: dto.riskLimitMinor != null ? minor(dto.riskLimitMinor, 'riskLimitMinor') : undefined,
        creditLimitMinor: dto.creditLimitMinor != null ? minor(dto.creditLimitMinor, 'creditLimitMinor') : undefined,
        selectionStrategy: dto.selectionStrategy as never,
        isTest: dto.isTest,
      },
    });

    // A plan change is recorded as a new assignment with an effective date, not
    // by rewriting the old row — so which plan applied to a historic shipment
    // stays answerable.
    if (dto.planId && dto.planId !== before.pricing[0]?.planId) {
      const plan = await this.prisma.pricingPlan.findFirst({ where: { id: dto.planId, companyId: 1, isActive: true } });
      if (!plan) throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'That pricing plan does not exist or is inactive' });
      await this.prisma.sellerPricing.create({
        data: { sellerId: seller.id, planId: dto.planId, effectiveFrom: new Date(), assignedBy: BigInt(p.userId) },
      });
    }

    await this.audit(p, 'Seller', seller.id, 'seller.updated',
      { cycle: before.settlementCycle, codMode: before.codMode, plan: before.pricing[0]?.planId, isTest: before.isTest },
      { cycle: seller.settlementCycle, codMode: seller.codMode, plan: dto.planId, isTest: seller.isTest }, true);
    return { id: seller.id, business_name: seller.businessName };
  }

  // ═══ Branches ═══════════════════════════════════════════════════════════

  @Post('branches')
  @RequirePermission('branch.manage')
  async createBranch(@Body() dto: BranchDto, @CurrentUser() p: Principal) {
    const city = await this.prisma.city.findUnique({ where: { id: dto.cityId } });
    if (!city) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'City not found' });

    const branch = await this.prisma.$transaction(async (tx) => {
      const address = await tx.address.create({
        data: {
          companyId: 1, line1: dto.line1.trim(), cityId: city.id, cityName: city.name,
          district: city.district, postalCode: dto.postalCode ?? null, countryId: city.countryId,
          contactPhone: dto.phone ?? null,
        },
      });
      const b = await tx.branch.create({
        data: {
          companyId: 1, sellerId: dto.sellerId, name: dto.name.trim(),
          code: dto.code?.trim().toUpperCase() ?? null, phone: dto.phone ?? null,
          addressId: address.id, isActive: dto.isActive ?? true,
        },
      });
      // A branch with no pickup location cannot be dispatched from — creating
      // one alongside removes a step people forget until an order fails.
      await tx.pickupLocation.create({
        data: { branchId: b.id, label: 'Main pickup', addressId: address.id, contactPhone: dto.phone ?? null, isActive: true },
      });
      return b;
    });
    await this.audit(p, 'Branch', branch.id, 'branch.created', null, { name: branch.name });
    return { id: branch.id, name: branch.name };
  }

  @Patch('branches/:id')
  @RequirePermission('branch.manage')
  async updateBranch(@Param('id') id: string, @Body() dto: BranchUpdateDto, @CurrentUser() p: Principal) {
    const existing = await this.prisma.branch.findUnique({ where: { id: intId(id) }, include: { address: true } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Branch not found' });
    const touchesAddress = dto.line1 !== undefined || dto.cityId !== undefined || dto.postalCode !== undefined;
    // Checked before anything is written: an unknown city used to be dropped
    // silently, saving the street under the old town.
    const city = dto.cityId !== undefined ? await this.prisma.city.findUnique({ where: { id: dto.cityId } }) : null;
    if (dto.cityId !== undefined && !city) throw new BadRequestException({ code: 'CITY_NOT_FOUND', message: 'City not found' });
    if (touchesAddress && !existing.addressId && !(dto.line1?.trim() && city)) {
      throw new BadRequestException({ code: 'ADDRESS_INCOMPLETE', message: 'This branch has no address yet — give both the street address and the city' });
    }

    const branch = await this.prisma.$transaction(async (tx) => {
      let addressId = existing.addressId;
      if (touchesAddress && addressId) {
        // The branch's pickup location points at this same row, so the
        // pickup address moves with it.
        await tx.address.update({
          where: { id: addressId },
          data: {
            line1: dto.line1?.trim(),
            ...(city ? { cityId: city.id, cityName: city.name, district: city.district, countryId: city.countryId } : {}),
            postalCode: dto.postalCode === undefined ? undefined : dto.postalCode.trim() || null,
          },
        });
      } else if (touchesAddress) {
        const a = await tx.address.create({
          data: {
            companyId: 1, line1: dto.line1!.trim(), cityId: city!.id, cityName: city!.name,
            district: city!.district, postalCode: dto.postalCode?.trim() || null, countryId: city!.countryId,
            contactPhone: dto.phone ?? existing.phone,
          },
        });
        addressId = a.id;
      }
      return tx.branch.update({
        where: { id: existing.id },
        data: {
          name: dto.name?.trim(), code: dto.code?.trim().toUpperCase(),
          phone: dto.phone, isActive: dto.isActive, addressId,
        },
        include: { address: true },
      });
    });

    const view = (b: typeof branch | typeof existing) => ({
      name: b.name, code: b.code, phone: b.phone, isActive: b.isActive,
      address: b.address ? { line1: b.address.line1, city: b.address.cityName, postalCode: b.address.postalCode } : null,
    });
    await this.audit(p, 'Branch', branch.id, 'branch.updated', view(existing), view(branch));
    return { id: branch.id, name: branch.name, is_active: branch.isActive };
  }

  // ═══ Geography ══════════════════════════════════════════════════════════

  @Post('geo/cities')
  @RequirePermission('geo.manage')
  async createCity(@Body() dto: CityDto, @CurrentUser() p: Principal) {
    const city = await this.prisma.city.create({
      data: {
        countryId: dto.countryId, name: dto.name.trim(),
        district: dto.district?.trim() ?? null, postalPrefix: dto.postalPrefix ?? null,
        isActive: dto.isActive ?? true,
        latitude: dto.latitude ?? null, longitude: dto.longitude ?? null,
      },
    });
    await this.audit(p, 'City', city.id, 'city.created', null, { name: city.name });
    // Flagged because a city with no carrier zone cannot be quoted at all.
    return { id: city.id, name: city.name, warning: 'Add this city to a carrier zone before it can be quoted.' };
  }

  @Patch('geo/cities/:id')
  @RequirePermission('geo.manage')
  async updateCity(@Param('id') id: string, @Body() dto: CityUpdateDto, @CurrentUser() p: Principal) {
    const city = await this.prisma.city.update({
      where: { id: intId(id) },
      data: {
        name: dto.name?.trim(), district: dto.district?.trim(),
        postalPrefix: dto.postalPrefix, isActive: dto.isActive,
        // A coordinate is only ever set in pairs — half of one would place the
        // city's branches on the equator.
        ...(dto.latitude != null && dto.longitude != null
          ? { latitude: dto.latitude, longitude: dto.longitude } : {}),
      },
    });
    await this.audit(p, 'City', city.id, 'city.updated', null, { name: city.name, isActive: city.isActive });
    return { id: city.id, name: city.name, is_active: city.isActive };
  }

  @Patch('geo/weight-slabs/:id')
  @RequirePermission('geo.manage')
  async updateSlab(@Param('id') id: string, @Body() dto: SlabUpdateDto, @CurrentUser() p: Principal) {
    const slab = await this.prisma.weightSlab.update({
      where: { id: intId(id) }, data: { label: dto.label?.trim(), sort: dto.sort },
    });
    await this.audit(p, 'WeightSlab', slab.id, 'weight_slab.updated', null, { label: slab.label });
    return { id: slab.id, label: slab.label };
  }

  @Delete('geo/weight-slabs/:id')
  @RequirePermission('geo.manage')
  async deleteSlab(@Param('id') id: string, @CurrentUser() p: Principal) {
    const inUse = await this.prisma.pricingRule.count({ where: { weightSlabId: intId(id) } });
    if (inUse > 0) {
      throw new BadRequestException({
        code: 'SLAB_IN_USE',
        message: `${inUse} rate rule(s) (including retired history) reference this slab.`,
      });
    }
    await this.prisma.weightSlab.delete({ where: { id: intId(id) } });
    await this.audit(p, 'WeightSlab', intId(id), 'weight_slab.deleted', null, null);
    return { deleted: true };
  }

  @Patch('geo/zones/:id')
  @RequirePermission('geo.manage')
  async updateZone(@Param('id') id: string, @Body() dto: ZoneUpdateDto, @CurrentUser() p: Principal) {
    const zone = await this.prisma.zone.update({ where: { id: intId(id) }, data: { name: dto.name?.trim() } });
    await this.audit(p, 'Zone', zone.id, 'zone.updated', null, { name: zone.name });
    return { id: zone.id, name: zone.name };
  }

  // ═══ Money operations ═══════════════════════════════════════════════════

  @Post('adjustments')
  @RequirePermission('adjustment.create')
  async createAdjustment(@Body() dto: AdjustmentDto, @CurrentUser() p: Principal) {
    const adj = await this.prisma.adjustment.create({
      data: {
        companyId: 1, sellerId: dto.sellerId, amountMinor: minor(dto.amountMinor, 'amountMinor'),
        direction: dto.direction, reasonCode: dto.reasonCode.trim().toUpperCase(),
        note: dto.note ?? null, requestedBy: BigInt(p.userId),
      },
    });
    await this.audit(p, 'Adjustment', adj.id, 'adjustment.created', null,
      { amount: dto.amountMinor, direction: dto.direction }, true);
    // Created unapproved. Two-person control is the whole point: the person who
    // raises an adjustment must not be the one who releases the money.
    return { id: adj.id.toString(), approved: false,
      note: 'This moves no money until a second person approves it.' };
  }

  @Post('adjustments/:id/approve')
  @RequirePermission('adjustment.approve')
  async approveAdjustment(@Param('id') id: string, @CurrentUser() p: Principal) {
    const adj = await this.prisma.adjustment.findUnique({ where: { id: bigIntId(id) } });
    if (!adj) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Adjustment not found' });
    if (adj.approvedBy) {
      throw new BadRequestException({ code: 'ALREADY_APPROVED', message: 'This adjustment is already approved' });
    }
    if (adj.requestedBy && String(adj.requestedBy) === String(p.userId) && !isSuperAdmin(p)) {
      throw new BadRequestException({
        code: 'SELF_APPROVAL',
        message: 'You raised this adjustment. Someone else must approve it.',
      });
    }
    // Approval and the ledger posting land together: an approved adjustment
    // that is not in the ledger is exactly the gap the balance check flags.
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.adjustment.update({
        where: { id: adj.id }, data: { approvedBy: BigInt(p.userId), approvedAt: new Date() },
      });
      await this.ledger.persist(tx, adjustmentPosting(row), BigInt(p.userId));
      return row;
    });
    await this.audit(p, 'Adjustment', adj.id, 'adjustment.approved', null,
      { amount: adj.amountMinor.toString() }, true);
    return { id: updated.id.toString(), approved: true };
  }

  /**
   * Builds a draft settlement.
   *
   * Runs the same pure builder the preview uses, so what an approver sees is
   * exactly what will be paid. Eligibility is `remitted and reconciled`, never
   * `delivered` — that gap is what stops a late-paying carrier becoming the
   * seller's problem.
   */
  @Post('settlements/run')
  @RequirePermission('settlement.run')
  async runSettlement(@Body() dto: SettlementRunDto, @CurrentUser() p: Principal) {
    const seller = await this.prisma.seller.findUnique({ where: { id: dto.sellerId } });
    if (!seller) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });

    const from = new Date(dto.periodFrom);
    const to = new Date(dto.periodTo);
    if (to <= from) {
      throw new BadRequestException({ code: 'INVALID_PERIOD', message: 'Period end must be after the start' });
    }

    // The preview an approver sees and the statement that gets written are
    // the same call — there is no second copy of this arithmetic, and no way
    // for the two to drift.
    const { statement, blockedBy, adjustmentIds } = await this.statements.preview(seller.id, from, to);

    // Any live statement whose period *touches* this one blocks the run, not
    // only an identical period. Two overlapping statements would each carry
    // the parcels delivered in the overlap, and paying a parcel twice is not
    // recoverable. A FAILED payout releases its period for a re-run.
    if (blockedBy) {
      const exact = blockedBy.from.getTime() === from.getTime() && blockedBy.to.getTime() === to.getTime();
      throw new ConflictException({
        code: exact ? 'ALREADY_SETTLED' : 'PERIOD_OVERLAP',
        message: exact
          ? `A settlement for this exact period already exists (${blockedBy.status}). Paying the same period twice is not recoverable.`
          : `Settlement #${blockedBy.id} (${blockedBy.status}) already covers ${blockedBy.from.toISOString().slice(0, 10)} to ${blockedBy.to.toISOString().slice(0, 10)}, which overlaps this period.`,
      });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      // One run per seller at a time. Two clicks, or two people running the
      // same shop, would otherwise both pass the overlap check above and both
      // draft the same parcels — paying a parcel twice is not recoverable. The
      // second run waits here, then finds the first one's statement.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETTLEMENT_RUN_LOCK}::int, ${seller.id}::int)`;
      const raced = await tx.settlement.findFirst({
        where: { sellerId: seller.id, status: { not: 'FAILED' }, periodFrom: { lt: to }, periodTo: { gt: from } },
        select: { id: true },
      });
      if (raced) {
        throw new ConflictException({ code: 'PERIOD_OVERLAP', message: `Settlement #${raced.id} was just drafted for this period by another run.` });
      }
      const s = await tx.settlement.create({
        data: {
          companyId: 1, sellerId: seller.id, cycle: seller.settlementCycle,
          periodFrom: from, periodTo: to, currency: seller.currency,
          grossMinor: statement.gross.minor, deductionsMinor: statement.deductions.minor,
          adjustmentsMinor: statement.adjustments.minor, netMinor: statement.net.minor,
          // What this statement could not pay, for the next run to pick up.
          carryForwardMinor: statement.carryForwardOut.minor,
          status: 'PENDING_APPROVAL',
        },
      });
      for (const line of statement.lines) {
        await tx.settlementItem.create({
          data: {
            settlementId: s.id,
            shipmentId: line.shipmentId != null ? BigInt(line.shipmentId) : null,
            type: line.type, amountMinor: line.amount.minor,
            currency: line.amount.currency, description: line.description,
          },
        });
      }
      // Exactly the adjustments the preview counted into `net`. Re-reading
      // them here stamped a collection recorded in between as consumed
      // without paying it, and the seller lost it from every later statement.
      const stamped = await tx.adjustment.updateMany({
        where: { id: { in: [...adjustmentIds] }, settlementId: null }, data: { settlementId: s.id },
      });
      if (stamped.count !== adjustmentIds.length) {
        throw new ConflictException({ code: 'ADJUSTMENTS_CHANGED', message: 'An adjustment on this account changed while the statement was being drafted — run it again.' });
      }
      // Ties each COD row to its statement so paying the statement can move
      // them to SETTLED (markPaid filters on this).
      const settledShipmentIds = [...new Set(statement.lines.filter((l) => l.shipmentId != null).map((l) => BigInt(l.shipmentId!)))];
      if (settledShipmentIds.length) {
        // Only rows no live statement holds — never take one from another statement.
        await tx.codTransaction.updateMany({ where: { shipmentId: { in: settledShipmentIds }, settlementId: null }, data: { settlementId: s.id } });
      }
      return s;
    });

    await this.audit(p, 'Settlement', created.id, 'settlement.run', null,
      { seller: seller.businessName, net: statement.net.minor.toString() }, true);

    return {
      id: created.id.toString(), status: 'PENDING_APPROVAL',
      gross_minor: statement.gross.minor.toString(),
      deductions_minor: statement.deductions.minor.toString(),
      net_minor: statement.net.minor.toString(),
      carry_forward_in_minor: statement.carryForwardIn.minor.toString(),
      carry_forward_out_minor: statement.carryForwardOut.minor.toString(),
      included: statement.shipmentCount,
      // Returned so an operator can see what was left out and why, rather than
      // wondering where a parcel went.
      excluded: statement.excluded,
    };
  }

  /**
   * The weekly payout run.
   *
   * Drafts each named seller's statement for **their own** due period, taken
   * from their cycle rather than from dates typed into a form. One operator
   * action for the whole run, and every statement still needs a second person
   * to approve it before any money moves.
   *
   * A seller who is already drafted, or has nothing to pay, is reported as
   * skipped rather than failing the run — a payout run that stops on the first
   * awkward shop is a payout run nobody finishes.
   */
  @Post('settlements/run-cycle')
  @RequirePermission('settlement.run')
  async runCycle(@Body() dto: RunCycleDto, @CurrentUser() p: Principal) {
    const { rows } = await this.statements.due();
    const wanted = new Set(dto.sellerIds);
    const drafted: { seller_id: number; seller: string; settlement_id: string; net_minor: string }[] = [];
    const skipped: { seller_id: number; seller: string; reason: string }[] = [];

    for (const row of rows) {
      if (!wanted.has(row.seller.id)) continue;
      if (row.alreadyRun) {
        skipped.push({ seller_id: row.seller.id, seller: row.seller.businessName, reason: `Already drafted (#${row.alreadyRun.id}, ${row.alreadyRun.status.toLowerCase()})` });
        continue;
      }
      try {
        const created = await this.runSettlement({
          sellerId: row.seller.id,
          periodFrom: row.schedule.window.gte.toISOString(),
          periodTo: row.schedule.window.lt.toISOString(),
        }, p);
        drafted.push({ seller_id: row.seller.id, seller: row.seller.businessName, settlement_id: created.id, net_minor: created.net_minor });
      } catch (e) {
        const message = e instanceof HttpException
          ? (e.getResponse() as { message?: string }).message ?? e.message
          : 'Could not draft this statement';
        skipped.push({ seller_id: row.seller.id, seller: row.seller.businessName, reason: message });
      }
    }

    await this.audit(p, 'Settlement', BigInt(0), 'settlement.run_cycle', null,
      { drafted: drafted.length, skipped: skipped.length }, true);
    return { drafted, skipped };
  }

  /**
   * Records cash a seller handed back to the platform.
   *
   * The other half of the account. A shop whose parcels are all sender-paid
   * holds the platform's share of every delivery charge in its till, and a
   * settlement can only ever *deduct* — so without this there is no way to say
   * "they paid us", and the debt sits on their statement for ever while the
   * cash sits in the drawer.
   *
   * Written as an approved CREDIT adjustment (see `collections.ts`): it lands
   * in the derived balance and on the next statement through machinery that
   * already exists and is already audited, rather than through a second set of
   * books that could disagree with the first.
   */
  @Post('sellers/:id/collections')
  @RequirePermission('adjustment.approve')
  @Idempotent()
  async recordCollection(@Param('id') id: string, @Body() dto: CollectionDto, @CurrentUser() p: Principal) {
    const seller = await this.prisma.seller.findUnique({ where: { id: intId(id) } });
    if (!seller) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });

    const amount = minor(dto.amountMinor, 'amountMinor');
    if (amount <= 0n) {
      throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'Record the amount actually received' });
    }

    // Money in hand is not a request — approving it separately would leave the
    // seller's balance wrong until someone remembered. It is booked approved,
    // by the person who took it (hence `adjustment.approve` on the route
    // itself, so the button and the endpoint agree), and audited as such.
    const note = [collectionNote(dto.method, dto.reference), dto.note?.trim()].filter(Boolean).join(' — ');

    // A slip or transfer reference is booked once. Without this a retried
    // form credits the seller twice and their next payout is inflated.
    const reference = dto.reference?.trim();
    if (reference) {
      const dup = await this.prisma.adjustment.findFirst({
        where: { sellerId: seller.id, reasonCode: SELLER_REMITTANCE, note: { contains: reference } },
        select: { id: true, amountMinor: true, createdAt: true },
      });
      if (dup) {
        throw new ConflictException({
          code: 'DUPLICATE_COLLECTION',
          message: `Reference ${reference} was already recorded for ${seller.businessName} on ${dup.createdAt.toISOString().slice(0, 10)} (${money(dup.amountMinor, seller.currency).minor}). Recording it again would credit the cash twice.`,
        });
      }
    }
    // The cash is in our hands, so it is in the ledger in the same breath.
    const adjustment = await this.prisma.$transaction(async (tx) => {
      const row = await tx.adjustment.create({
        data: {
          companyId: 1, sellerId: seller.id, amountMinor: amount, currency: seller.currency,
          direction: 'CREDIT', reasonCode: SELLER_REMITTANCE, note,
          requestedBy: BigInt(p.userId), approvedBy: BigInt(p.userId), approvedAt: new Date(),
        },
      });
      await this.ledger.persist(tx, adjustmentPosting(row), BigInt(p.userId));
      return row;
    });

    // A shop the Monday rule suspended is reopened the moment its bill is clear.
    await this.weekly.liftIfCleared(seller.id).catch(() => false);

    await this.audit(p, 'Adjustment', adjustment.id, 'seller.collection.recorded', null,
      { seller: seller.businessName, amount: amount.toString(), method: dto.method, reference: dto.reference ?? null }, true);

    return {
      id: adjustment.id.toString(),
      amount_minor: amount.toString(),
      note,
      // What the account says now that it is booked.
      balance_minor: (await this.orders.sellerAccount(seller.id)).balance.minor.toString(),
    };
  }

  @Post('settlements/:id/approve')
  @RequirePermission('settlement.approve')
  async approveSettlement(@Param('id') id: string, @CurrentUser() p: Principal) {
    const s = await this.prisma.settlement.findUnique({ where: { id: bigIntId(id) } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Settlement not found' });
    if (s.status !== 'PENDING_APPROVAL' && s.status !== 'DRAFT') {
      throw new BadRequestException({
        code: 'NOT_APPROVABLE', message: `This settlement is ${s.status.toLowerCase()} and cannot be approved again.`,
      });
    }
    // Preparer ≠ releaser, as for adjustments: whoever ran the statement does
    // not also approve paying it. The run is recorded in the audit log.
    if (!isSuperAdmin(p)) {
      const run = await this.prisma.auditLog.findFirst({
        where: { entityType: 'Settlement', entityId: s.id.toString(), action: 'settlement.run' },
        select: { actorUserId: true },
      });
      if (run?.actorUserId != null && String(run.actorUserId) === String(p.userId)) {
        throw new BadRequestException({ code: 'SELF_APPROVAL', message: 'You ran this statement. Someone else must approve it.' });
      }
    }
    const updated = await this.prisma.settlement.update({
      where: { id: s.id, status: s.status },
      data: { status: 'APPROVED', approvedBy: BigInt(p.userId), approvedAt: new Date() },
    });
    await this.audit(p, 'Settlement', s.id, 'settlement.approved',
      { status: s.status }, { status: 'APPROVED', net: s.netMinor.toString() }, true);
    return { id: updated.id.toString(), status: updated.status };
  }

  /**
   * Voids a statement that has not been paid.
   *
   * A statement drafted over the wrong period, or approved by mistake, used to
   * be immovable: nothing set FAILED, so the parcels and adjustments it had
   * claimed stayed claimed forever and the period could never be re-run. FAILED
   * releases all of it — the builder ignores FAILED settlements and the
   * adjustments go back to unconsumed — and is audited. A PAID statement is
   * money already sent and is corrected by a compensating adjustment instead.
   */
  @Post('settlements/:id/void')
  @RequirePermission('settlement.approve')
  async voidSettlement(@Param('id') id: string, @Body() body: ReasonDto, @CurrentUser() p: Principal) {
    const s = await this.prisma.settlement.findUnique({ where: { id: bigIntId(id) } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Settlement not found' });
    if (s.status === 'PAID' || s.status === 'FAILED') {
      throw new BadRequestException({
        code: 'NOT_VOIDABLE',
        message: s.status === 'PAID'
          ? 'This statement has been paid. Correct it with an adjustment on the next one — money already sent cannot be un-sent by a status.'
          : 'This statement is already void.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.settlement.updateMany({ where: { id: s.id, status: s.status }, data: { status: 'FAILED' } });
      if (moved.count !== 1) throw new ConflictException({ code: 'STATUS_CHANGED', message: 'This statement changed while you were voiding it — reload and check it.' });
      await tx.adjustment.updateMany({ where: { settlementId: s.id }, data: { settlementId: null } });
      await tx.codTransaction.updateMany({ where: { settlementId: s.id }, data: { settlementId: null } });
    });
    await this.audit(p, 'Settlement', s.id, 'settlement.voided',
      { status: s.status, net: s.netMinor.toString() }, { status: 'FAILED', reason: body.reason }, true);
    return { id: s.id.toString(), status: 'FAILED' };
  }

  @Post('settlements/:id/mark-paid')
  @RequirePermission('settlement.approve')
  async markPaid(@Param('id') id: string, @Body() body: MarkPaidDto, @CurrentUser() p: Principal) {
    const s = await this.prisma.settlement.findUnique({ where: { id: bigIntId(id) } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Settlement not found' });
    if (s.status !== 'APPROVED') {
      throw new BadRequestException({
        code: 'NOT_APPROVED', message: 'Only an approved settlement can be marked paid.',
      });
    }
    if (!body.reference?.trim()) {
      throw new BadRequestException({
        code: 'REFERENCE_REQUIRED',
        message: 'Record the bank transfer reference — without it a disputed payout cannot be traced.',
      });
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional on the status we checked: a void landing in between must
      // not be overwritten into PAID, nor a PAID one voided after it.
      const moved = await tx.settlement.updateMany({
        where: { id: s.id, status: 'APPROVED' },
        data: { status: 'PAID', paidAt: new Date(), paymentReference: body.reference.trim() },
      });
      if (moved.count !== 1) throw new ConflictException({ code: 'STATUS_CHANGED', message: 'This statement changed while you were marking it paid — reload and check it.' });
      const row = await tx.settlement.findUniqueOrThrow({ where: { id: s.id } });
      await tx.codTransaction.updateMany({
        where: { settlementId: s.id }, data: { status: 'SETTLED' },
      });
      // The payout leaves the ledger too: seller payable down, cash down.
      if (s.netMinor > 0n) {
        await this.ledger.persist(tx, postSettlementPayout({ settlementId: s.id, sellerId: s.sellerId, net: money(s.netMinor, s.currency), postedAt: new Date() }), BigInt(p.userId));
      }
      return row;
    });
    await this.audit(p, 'Settlement', s.id, 'settlement.paid', null,
      { reference: body.reference, net: s.netMinor.toString() }, true);
    return { id: updated.id.toString(), status: 'PAID', reference: updated.paymentReference };
  }

  // ═══ Returns ════════════════════════════════════════════════════════════

  @Post('returns/:id/decision')
  @RequirePermission('return.manage')
  async returnDecision(@Param('id') id: string, @Body() dto: ReturnDecisionDto, @CurrentUser() p: Principal) {
    const r = await this.prisma.returnRequest.findUnique({
      where: { id: bigIntId(id) },
      include: { shipment: { include: { order: { select: { sellerId: true } }, chargeLines: true } } },
    });
    if (!r) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Return not found' });

    // Waiving is a separate, narrower permission than managing the return:
    // it forgives money the platform is owed.
    if (dto.action === 'WAIVE_FEE') {
      const decision = holdsPermission(p, 'return.waive_fee');
      if (!decision.allowed) throw new ForbiddenException({ code: decision.code, message: decision.reason });
    }

    const data: Record<string, unknown> = {};
    if (dto.action === 'ACCEPT') { data.status = 'ACCEPTED'; data.acceptedAt = new Date(); }
    if (dto.action === 'REJECT') { data.status = 'REJECTED'; }
    if (dto.action === 'RECEIVE') { data.status = 'RECEIVED'; data.receivedAt = new Date(); }
    if (dto.action === 'WAIVE_FEE') { data.feeWaived = true; data.feeWaivedBy = BigInt(p.userId); data.feeChargedMinor = 0n; }
    if (dto.feeMinor != null && dto.action !== 'WAIVE_FEE') data.feeChargedMinor = minor(dto.feeMinor, 'feeMinor');
    if (dto.carrierAtFault != null) data.carrierAtFault = dto.carrierAtFault;
    if (dto.note) data.reasonText = dto.note;

    // Return fee from the rate card. When the reviewer accepts a return
    // without typing a fee, the seller's RETURN fee rule (seller > plan >
    // global) is applied to the courier cost of the shipment — the same
    // resolution order every other fee uses. Carrier-at-fault returns are
    // never charged to the seller.
    let courierReturnCost = 0n;
    if (dto.action === 'ACCEPT') {
      const resolved = await this.resolveReturnFee(r.shipment.order.sellerId, r.shipment.courierId, r.shipment.chargeLines, r.shipment.currency);
      courierReturnCost = resolved.courierCost;
      if (dto.feeMinor == null && !r.feeWaived && r.feeChargedMinor === 0n && !(dto.carrierAtFault ?? r.carrierAtFault) && resolved.fee > 0n) data.feeChargedMinor = resolved.fee;
    }
    // One transaction: fee lines, the request, and every posting commit
    // together or not at all.
    const updated = await this.prisma.$transaction(async (tx) => {
      // What the carrier bills us for bringing the parcel back is a cost of the
      // return whether or not the seller is charged for it — without the line a
      // waived return looks free in the profit report.
      if (dto.action === 'ACCEPT' && courierReturnCost > 0n && !r.shipment.chargeLines.some((c) => c.type === 'COURIER_RETURN_COST')) {
        await tx.chargeLine.create({
          data: { shipmentId: r.shipmentId, type: 'COURIER_RETURN_COST', amountMinor: courierReturnCost, currency: r.shipment.currency, payer: 'PLATFORM', payee: 'COURIER', description: 'Courier return charge' },
        });
      }

      // Conditional on the state we read: two decisions racing must not both
      // write fee lines and postings.
      const updated = await tx.returnRequest.update({ where: { id: r.id, status: r.status }, data }).catch((e: unknown) => {
        if ((e as { code?: string }).code === 'P2025') throw new ConflictException({ code: 'RETURN_CHANGED', message: 'This return was changed by someone else — refresh and try again' });
        throw e;
      });

      // The charge line is what settlement deducts. Written once, reversed on
      // waive — never edited, because charge lines are frozen.
      const existingFee = r.shipment.chargeLines.filter((c) => c.type === 'RETURN_FEE').reduce((acc, c) => acc + c.amountMinor, 0n);
      if (dto.action === 'WAIVE_FEE' && existingFee > 0n) {
        const original = r.shipment.chargeLines.find((c) => c.type === 'RETURN_FEE' && !c.isReversal);
        await tx.chargeLine.create({
          data: { shipmentId: r.shipmentId, type: 'RETURN_FEE', amountMinor: -existingFee, currency: r.shipment.currency, payer: 'SELLER', payee: 'PLATFORM', isReversal: true, reversesId: original?.id ?? null, description: `Return fee waived${dto.note ? ` — ${dto.note}` : ''}` },
        });
      } else if (dto.action !== 'WAIVE_FEE' && updated.feeChargedMinor > 0n && !updated.feeWaived && existingFee !== updated.feeChargedMinor) {
        if (existingFee > 0n) {
          const original = r.shipment.chargeLines.find((c) => c.type === 'RETURN_FEE' && !c.isReversal);
          await tx.chargeLine.create({
            data: { shipmentId: r.shipmentId, type: 'RETURN_FEE', amountMinor: -existingFee, currency: r.shipment.currency, payer: 'SELLER', payee: 'PLATFORM', isReversal: true, reversesId: original?.id ?? null, description: 'Return fee superseded' },
          });
        }
        await tx.chargeLine.create({
          data: { shipmentId: r.shipmentId, type: 'RETURN_FEE', amountMinor: updated.feeChargedMinor, currency: r.shipment.currency, payer: 'SELLER', payee: 'PLATFORM', description: 'Return fee' },
        });
      }
      // Ledger: the fee is platform income owed by the seller; the carrier's
      // return charge is an expense owed to the carrier. Idempotent per shipment.
      if (dto.action === 'ACCEPT') {
        const fee = updated.feeWaived ? 0n : updated.feeChargedMinor;
        // The line written above, or the one an earlier ACCEPT wrote — never
        // both: adding the re-resolved cost to an existing line doubled the
        // carrier's charge on every re-accept.
        const existingCarrier = sumTypes(r.shipment.chargeLines, ['COURIER_RETURN_COST']);
        const carrierCharge = existingCarrier > 0n ? existingCarrier : courierReturnCost;
        if (fee > 0n || carrierCharge > 0n) {
          // A corrected fee re-posts: the original transaction is reversed and
          // the new figures go in under a fresh natural id, so the ledger and
          // the charge lines always net to the same number.
          // Generations (`return-fee-X`, `#2`, `#3`…): each correction reverses
          // whichever posting currently stands. Always reversing the first one
          // was a no-op from the second correction on, so both corrected fees
          // stayed posted and the seller was over-debited.
          const txn = postReturnFee({ shipmentId: r.shipmentId, sellerId: r.shipment.order.sellerId, courierId: r.shipment.courierId, fee: money(fee, r.shipment.currency), courierCost: money(carrierCharge, r.shipment.currency), postedAt: new Date() });
          const latest = await this.ledger.latestGeneration(tx, `return-fee-${r.shipmentId}`);
          if (latest && !latest.reversed && r.feeChargedMinor !== updated.feeChargedMinor) {
            await this.ledger.reverseLatest(tx, `return-fee-${r.shipmentId}`, 'fee corrected', BigInt(p.userId));
            await this.ledger.persistFresh(tx, txn, BigInt(p.userId));
          } else {
            await this.ledger.persist(tx, postReturnFee({
              shipmentId: r.shipmentId, sellerId: r.shipment.order.sellerId, courierId: r.shipment.courierId,
              fee: money(fee, r.shipment.currency), courierCost: money(carrierCharge, r.shipment.currency), postedAt: new Date(),
            }), BigInt(p.userId));
          }
        }
      } else if (dto.action === 'WAIVE_FEE' && existingFee > 0n) {
        await this.ledger.persist(tx, postReturnFeeWaiver({ shipmentId: r.shipmentId, sellerId: r.shipment.order.sellerId, fee: money(existingFee, r.shipment.currency), postedAt: new Date() }), BigInt(p.userId));
      }

      // The outbound leg the parcel already flew.
      //
      // A returned parcel was never delivered, so neither delivery recipe ever
      // ran for it and the freight the carrier charged us to carry it out went
      // nowhere in the books — while the "Carrier settlements" screen counted it
      // regardless, which is why the two never agreed. The carrier is owed it
      // either way; `returns.outboundLegBilling` only decides who absorbs it,
      // and a carrier-at-fault return is never billed to the seller.
      if (dto.action === 'ACCEPT' && r.shipment.courierId != null) {
        const outboundFreight = sumTypes(r.shipment.chargeLines, FREIGHT_TYPES);
        if (outboundFreight > 0n) {
          const atFault = dto.carrierAtFault ?? r.carrierAtFault;
          const billing: OutboundLegBilling = atFault ? 'NONE' : await readOutboundLegBilling(tx);
          // The leg may already stand — posted when the parcel was marked
          // failed or returned. If this decision makes it the carrier's fault,
          // that posting billed the seller and is replaced by an unbilled one.
          if (atFault) await this.ledger.reverseLatest(tx, `outbound-${r.shipmentId}`, 'carrier at fault', BigInt(p.userId));
          await this.ledger.persistFresh(tx, postUndeliveredLeg({
            shipmentId: r.shipmentId, sellerId: r.shipment.order.sellerId, courierId: r.shipment.courierId,
            courierCost: money(outboundFreight, r.shipment.currency),
            platformMargin: money(sumTypes(r.shipment.chargeLines, ['PLATFORM_MARGIN']), r.shipment.currency),
            platformFees: money(sumTypes(r.shipment.chargeLines, CUSTOMER_FEE_TYPES), r.shipment.currency),
            billing, postedAt: new Date(),
          }), BigInt(p.userId));
        }
      }
      return updated;
    });
    await this.audit(p, 'ReturnRequest', r.id, `return.${dto.action.toLowerCase()}`,
      { status: r.status, fee: r.feeChargedMinor.toString() },
      { status: updated.status, fee: updated.feeChargedMinor.toString(), waived: updated.feeWaived });
    return { id: updated.id.toString(), status: updated.status, fee_waived: updated.feeWaived };
  }

  private async resolveReturnFee(sellerId: number, courierId: number | null, chargeLines: { type: string; amountMinor: bigint; isReversal: boolean }[], currency: string): Promise<{ fee: bigint; courierCost: bigint }> {
    const plan = await this.prisma.sellerPricing.findFirst({ where: { sellerId }, orderBy: { effectiveFrom: 'desc' }, select: { planId: true } });
    const rules = await this.prisma.feeRule.findMany({ where: { isActive: true, feeType: 'RETURN' } });
    const rule = pickReturnRule(rules, { sellerId, planId: plan?.planId ?? null, courierId });
    if (!rule) return { fee: 0n, courierCost: 0n };
    const courierCost = chargeLines.filter((c) => ['COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE'].includes(c.type)).reduce((acc, c) => acc + c.amountMinor, 0n);
    return { fee: applyRateMode(money(courierCost < 0n ? 0n : courierCost, currency), rule, currency).minor, courierCost: rule.courierCostMinor };
  }

  // ═══ Recipients and admins ══════════════════════════════════════════════

  @Patch('recipients/:id')
  @RequirePermission('recipient.block')
  async updateRecipient(@Param('id') id: string, @Body() body: RecipientBlockDto, @CurrentUser() p: Principal) {
    const c = await this.prisma.recipient.update({
      where: { id: bigIntId(id) }, data: { blockedAt: body.blocked ? new Date() : null },
    });
    await this.audit(p, 'Recipient', c.id, body.blocked ? 'recipient.blocked' : 'recipient.unblocked',
      null, { reason: body.reason ?? null }, true);
    return { id: c.id.toString(), blocked: c.blockedAt != null };
  }

  @Post('users/:id/reset-password')
  @RequirePermission('admin.manage')
  async resetPassword(@Param('id') id: string, @Body() dto: PasswordResetDto, @CurrentUser() p: Principal) {
    const policy = checkPolicy(dto.password);
    if (!policy.ok) {
      throw new BadRequestException({ code: 'WEAK_PASSWORD', message: policy.problems[0]!, details: policy.problems });
    }
    const user = await this.prisma.user.update({
      where: { id: bigIntId(id) }, data: { passwordHash: await hashPassword(dto.password) },
    });
    // Every live session ends. A password reset that leaves the old sessions
    // working protects nobody.
    const revoked = await this.prisma.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' },
    });
    await this.audit(p, 'User', Number(user.id), 'admin.password_reset', null,
      { email: user.email, sessionsRevoked: revoked.count }, true);
    return { id: user.id.toString(), sessions_revoked: revoked.count };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  /**
   * A HYBRID rule with no percentage is a FLAT rule wearing the wrong label,
   * and a PERCENT rule with no basis points silently prices at zero. Both are
   * easy to save by accident and hard to notice afterwards.
   */
  private assertModeValues(mode: string, flat?: string | null, bp?: number | null): void {
    const flatSet = flat != null && BigInt(flat) > 0n;
    const bpSet = (bp ?? 0) > 0;
    if (mode === 'PERCENT' && !bpSet) {
      throw new BadRequestException({ code: 'MISSING_PERCENT', message: 'A percent rule needs a percentage above zero' });
    }
    if (mode === 'FLAT' && !flatSet) {
      throw new BadRequestException({ code: 'MISSING_FLAT', message: 'A flat rule needs an amount above zero' });
    }
    if (mode === 'HYBRID' && (!flatSet || !bpSet)) {
      throw new BadRequestException({
        code: 'INCOMPLETE_HYBRID',
        message: 'A hybrid rule is "percentage, but never less than a fixed amount" — it needs both.',
      });
    }
  }

  private async audit(
    p: Principal, entityType: string, entityId: number | bigint,
    action: string, oldValue: unknown, newValue: unknown, sensitive = false,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','),
        entityType, entityId: String(entityId), action,
        oldValue: (oldValue ?? undefined) as never, newValue: (newValue ?? undefined) as never,
        isSensitive: sensitive,
      },
    });
  }
}
