import { describe, expect, it } from 'vitest';
import { agreementHtml, type AgreementInput } from './seller-agreement.js';

const rates = {
  plan: { name: 'Standard', description: 'Default plan' },
  currency: 'LKR',
  zones: [{ id: 1, code: 'CMB', name: 'Colombo 1–15', cities: 62 }],
  slabs: [{ id: 1, label: 'Up to 500 g', from_grams: 0, to_grams: 500 }],
  cards: [{ courier_id: 1, courier: 'Daraz Express', service: 'Standard', cells: [{ zone_id: 1, weight_slab_id: 1, customer_charge_minor: '48000', reason: null }] }],
  international: [],
  cod_fee: { mode: 'PERCENT', flat_minor: '0', percent_bp: 150, min_minor: null, max_minor: null, example_on_minor: '500000', example_fee_minor: '7500' },
  return_fee: { mode: 'FLAT', flat_minor: '30000', percent_bp: 0, min_minor: null, max_minor: null, example_on_minor: '500000', example_fee_minor: '30000' },
  note: 'Prices are what your customer pays.',
} as unknown as AgreementInput['rates'];

const base: AgreementInput = {
  ref: 'LEOEX-SA-00006-20260915',
  printedAt: new Date('2026-09-15T06:00:00Z'),
  effectiveFrom: new Date('2026-10-01T00:00:00Z'),
  platform: { name: 'LEOEX', address: 'Colombo, Sri Lanka', email: 'hello@leoex.lk', phone: '', website: 'leoex.lk', regNo: null },
  seller: {
    id: 6, businessName: 'Magnum Xpress', ownerName: 'Lalith W',
    phone: '0757933333', email: 'seller@example.lk',
    registrationNo: null, nic: null, status: 'APPROVED', currency: 'LKR',
    codMode: 'COD_INCLUSIVE', settlementCycle: 'WEEKLY', settlementDay: null, settlementHoldDays: 2,
    riskLimitMinor: 0n, creditLimitMinor: 0n, approvedAt: new Date('2026-08-30T00:00:00Z'),
    branches: [{ name: 'Gampaha Branch', code: 'MAIN', phone: '0757933333', address: '176/B Colombo Road, Gampaha' }],
    bank: { bankName: 'BOC', branchName: null, holderName: 'magnum xpress', last4: '9579', verified: true },
  },
  rates,
  ratesNote: null,
  policy: {
    maxAttempts: 3, returnFeePercentBp: 6000, outboundLegBilling: 'FREIGHT_ONLY',
    returnDecisionWindowHours: 24, codToleranceMinor: 100n,
  },
};

describe('seller agreement', () => {
  it('carries nothing the site CSP would drop', () => {
    const html = agreementHtml(base);
    // The document is written into a blank tab that inherits `script-src 'self'`:
    // an inline script or an on* handler renders as a dead button.
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).toContain('data-act="print"');
    expect(html).toContain('data-act="close"');
  });

  it('fills the schedules from the seller\'s own record', () => {
    const html = agreementHtml(base);
    expect(html).toContain('Magnum Xpress');
    expect(html).toContain('Gampaha Branch');
    expect(html).toContain('176/B Colombo Road, Gampaha');
    expect(html).toContain('account ending 9579');
    expect(html).toContain('<td class="num">480.00</td>');  // the priced cell; the caption names the currency
    expect(html).toContain('Per parcel, LKR');
    expect(html).toContain('1.5% of the amount collected from the recipient');
    expect(html).toContain('LEOEX-SA-00006-20260915');
  });

  it('states a flat fee without a pointless worked example', () => {
    const html = agreementHtml(base);
    expect(html).toContain('LKR 300.00 per parcel.');
    expect(html).not.toMatch(/LKR 300\.00 per parcel\. Worked example/);
    // A percentage fee keeps its example.
    expect(html).toContain('Worked example: on LKR 5,000.00, the fee is LKR 75.00.');
  });

  it('quotes the platform\'s own operating settings in the clauses', () => {
    const html = agreementHtml({ ...base, policy: { ...base.policy, maxAttempts: 2, returnDecisionWindowHours: 48 } });
    expect(html).toContain('attempted up to 2 times');
    expect(html).toContain('48 hours from notification');
    expect(html).toContain('LKR 1.00');  // the COD tolerance
  });

  it('prints a document even when no plan is assigned, and says so', () => {
    const html = agreementHtml({ ...base, rates: null, ratesNote: 'No pricing plan is assigned to this seller yet.' });
    expect(html).toContain('No pricing plan is assigned to this seller yet.');
    expect(html).toContain('Seller service agreement');
    expect(html).not.toContain('<table class="grid">');
  });

  it('sums up the deal at a glance from the same figures as the schedules', () => {
    const html = agreementHtml(base);
    expect(html).toContain('LKR 480.00');            // delivery from = cheapest cell
    expect(html).toContain('1.5%');
    expect(html).toContain('BOC ••••9579');
    // Page footers carry the reference; nothing from the seller reaches the CSS string.
    expect(html).toContain('content:"LEOEX-SA-00006-20260915"');
  });

  it('keeps a hostile business name out of the page-margin CSS', () => {
    const html = agreementHtml({ ...base, ref: 'X"}body{display:none' });
    expect(html).not.toContain('X"}body');
  });

  it('escapes a business name rather than rendering it', () => {
    const html = agreementHtml({
      ...base,
      seller: { ...base.seller, businessName: '<img src=x onerror="alert(1)">Shop & Co' },
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('Shop &amp; Co');
  });
});
