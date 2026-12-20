import { Controller, Get, Header, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { RequirePermission } from '../../common/decorators.js';
import { intId } from '../../common/validators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { SellerRatesService } from '../seller/seller-rates.service.js';
import { agreementHtml, type AgreementInput } from './seller-agreement.js';

/** Settings the agreement quotes, with the defaults the platform itself falls back to. */
const SETTING_KEYS = [
  'site.company_name', 'company.name', 'site.address', 'site.email', 'site.phone', 'site.registration_no',
  'delivery.maxAttempts', 'return.feePercentBp', 'returns.outboundLegBilling',
  'seller.returnDecisionWindowHours', 'cod.toleranceMinor',
] as const;

/**
 * The seller agreement: our terms, their details, their actual rate card, on
 * one document that can be printed or saved as a PDF and signed.
 *
 * Read-only and its own controller because it spans three areas — the partner
 * record, the pricing engine and the platform's operating settings — and
 * belongs to none of them.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminAgreementController {
  constructor(private readonly prisma: PrismaService, private readonly rates: SellerRatesService) {}

  @Get('sellers/:id/agreement')
  @RequirePermission('seller.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  async agreement(@Param('id') id: string, @Query('effective_from') effectiveFrom?: string): Promise<string> {
    const sellerId = intId(id);
    const seller = await this.prisma.seller.findFirst({
      where: { id: sellerId, deletedAt: null },
      include: {
        branches: {
          where: { deletedAt: null }, orderBy: { id: 'asc' },
          include: { address: true },
        },
        bankAccounts: { orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }], take: 1 },
      },
    });
    if (!seller) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Seller not found' });

    const settingRows = await this.prisma.systemSetting.findMany({
      where: { companyId: 1, key: { in: [...SETTING_KEYS] } },
    });
    const settings = new Map(settingRows.map((r) => [r.key, r.value]));
    const text = (key: string, fallback: string): string => {
      const v = settings.get(key);
      return typeof v === 'string' && v.trim() ? v.trim() : fallback;
    };
    const num = (key: string, fallback: number): number => {
      const v = settings.get(key);
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
      return Number.isFinite(n) ? n : fallback;
    };

    // A seller with no plan yet still gets a document — with the schedule of
    // charges marked as outstanding rather than a page that refuses to print.
    let rates: AgreementInput['rates'] = null;
    let ratesNote: string | null = null;
    try {
      rates = await this.rates.build(sellerId);
    } catch (e) {
      ratesNote = e instanceof Error && 'response' in e
        ? 'No pricing plan is assigned to this seller yet, so the schedule of charges is outstanding. Assign a plan and reprint before signing.'
        : 'The schedule of charges could not be computed. Check the seller’s pricing plan and reprint before signing.';
    }

    const printedAt = new Date();
    const effective = effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)
      ? new Date(`${effectiveFrom}T00:00:00.000Z`)
      : printedAt;
    const bank = seller.bankAccounts[0];

    return agreementHtml({
      ref: `LEOEX-SA-${String(seller.id).padStart(5, '0')}-${printedAt.toISOString().slice(0, 10).replace(/-/g, '')}`,
      printedAt,
      effectiveFrom: Number.isNaN(effective.getTime()) ? printedAt : effective,
      platform: {
        name: text('site.company_name', text('company.name', 'LEOEX')),
        address: text('site.address', 'Colombo, Sri Lanka'),
        email: text('site.email', 'hello@leoex.lk'),
        phone: text('site.phone', ''),
        website: 'leoex.lk',
        regNo: settings.has('site.registration_no') ? text('site.registration_no', '') || null : null,
      },
      seller: {
        id: seller.id,
        businessName: seller.businessName, ownerName: seller.ownerName,
        phone: seller.phone, email: seller.email,
        registrationNo: seller.registrationNo, nic: seller.nic,
        status: seller.status, currency: seller.currency,
        codMode: seller.codMode, settlementCycle: seller.settlementCycle,
        settlementDay: seller.settlementDay, settlementHoldDays: seller.settlementHoldDays,
        riskLimitMinor: seller.riskLimitMinor, creditLimitMinor: seller.creditLimitMinor,
        approvedAt: seller.approvedAt,
        branches: seller.branches.map((b) => ({
          name: b.name, code: b.code, phone: b.phone,
          address: b.address
            ? [b.address.line1, b.address.line2, b.address.cityName, b.address.postalCode].filter(Boolean).join(', ')
            : null,
        })),
        bank: bank
          ? {
            bankName: bank.bankName, branchName: bank.branchName, holderName: bank.holderName,
            last4: bank.accountNoLast4, verified: bank.verifiedAt != null,
          }
          : null,
      },
      rates,
      ratesNote,
      policy: {
        maxAttempts: num('delivery.maxAttempts', 3),
        returnFeePercentBp: num('return.feePercentBp', 0),
        outboundLegBilling: text('returns.outboundLegBilling', 'FREIGHT_ONLY'),
        returnDecisionWindowHours: num('seller.returnDecisionWindowHours', 24),
        codToleranceMinor: BigInt(Math.round(num('cod.toleranceMinor', 0))),
      },
    });
  }
}
