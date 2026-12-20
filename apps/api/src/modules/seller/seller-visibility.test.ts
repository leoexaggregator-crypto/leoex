import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@avc/shared-types';
import { money } from '@avc/money';
import { sellerQuoteView } from '../orders/orders.controller.js';
import { labelReady } from './seller.service.js';
import { CANCELLABLE_STATUSES, isCancellable } from '../../common/cancel-shipment.js';
import type { Quote } from '../pricing/pricing-engine.js';

const rs = (v: string) => money(BigInt(v.replace('.', '')), 'LKR');

const quote: Quote = {
  courierCost: rs('350.00'),
  platformMargin: rs('75.00'),
  sellerMargin: rs('50.00'),
  fees: rs('25.00'),
  customerCharge: rs('500.00'),
  lines: [],
  trace: ['whatever the engine decided'],
};

const result = {
  options: [{ courierId: 1, serviceId: 2, courierName: 'Daraz Express', serviceName: 'Standard', quote, transitHours: [24, 72] as [number, number] }],
  excluded: [{ courierName: 'Other', reason: 'no rate card' }],
};

/**
 * What we pay Daraz, and what we keep on top, is the platform's commercial
 * position with that carrier. A seller who can read it can price around us.
 */
describe('sellerQuoteView', () => {
  const view = sellerQuoteView(result);
  const option = view.options[0]!;

  it('tells the seller what the delivery costs and what they earn', () => {
    expect(option.customer_charge_minor).toBe('50000');
    expect(option.breakdown.delivery_charge_minor).toBe('50000');
    expect(option.breakdown.seller_margin_minor).toBe('5000');
    expect(option.breakdown.fees_minor).toBe('2500');
  });

  it('never carries the carrier cost or the platform margin', () => {
    expect(Object.keys(option.breakdown).sort()).toEqual(['delivery_charge_minor', 'fees_minor', 'seller_margin_minor']);
    // Belt and braces: no nesting anywhere in the payload carries either number.
    const serialised = JSON.stringify(view);
    expect(serialised).not.toContain('35000');
    expect(serialised).not.toContain('7500');
    expect(serialised).not.toMatch(/courier_cost|platform_margin/);
  });

  it('still explains why a carrier was excluded', () => {
    expect(view.excluded).toEqual([{ courierName: 'Other', reason: 'no rate card' }]);
  });
});

/**
 * A third-party carrier's waybill reaches us by hand, after the fact. Until it
 * is recorded, a label printed here carries no number their hub can scan.
 */
describe('labelReady', () => {
  it('holds the label back until the carrier waybill is recorded', () => {
    expect(labelReady({ requireAwbForLabel: true }, [])).toBe(false);
    expect(labelReady({ requireAwbForLabel: true }, [{ awb: 'DEX00099' }])).toBe(true);
  });

  it('lets a carrier that issues no waybill print immediately', () => {
    expect(labelReady({ requireAwbForLabel: false }, [])).toBe(true);
  });

  it('does not block a parcel with no carrier assigned yet', () => {
    expect(labelReady(null, [])).toBe(true);
  });
});

describe('cancellation window', () => {
  it('is open only while the parcel is still with the seller', () => {
    expect(CANCELLABLE_STATUSES.every(isCancellable)).toBe(true);
    for (const after of ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNED', 'CANCELLED']) {
      expect(isCancellable(after), after).toBe(false);
    }
  });
});

describe('who may ask for a cancellation', () => {
  it('is every seller role, including branch staff who may not cancel outright', () => {
    for (const role of ['seller_owner', 'branch_manager', 'seller_staff'] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role], role).toContain('order.cancel_request');
    }
    expect(DEFAULT_ROLE_PERMISSIONS.seller_staff).not.toContain('order.cancel');
  });
});

/**
 * The operations desk: everything needed to move a parcel, nothing that moves
 * money or changes what a delivery costs.
 */
describe('the leoex_staff role', () => {
  const staff = DEFAULT_ROLE_PERMISSIONS.leoex_staff;

  it('can run a parcel end to end', () => {
    for (const p of ['shipment.read', 'shipment.status.update', 'shipment.assign_awb', 'order.cancel', 'label.print', 'return.manage', 'ticket.manage'] as const) {
      expect(staff, p).toContain(p);
    }
  });

  it('holds no money, pricing or platform-administration power', () => {
    for (const p of ['settlement.run', 'settlement.approve', 'adjustment.create', 'wallet.manage', 'cod.reconcile',
      'pricing_rule.write', 'pricing_plan.manage', 'courier_credential.read', 'admin.manage', 'permission.grant',
      'seller.impersonate', 'system_setting.manage'] as const) {
      expect(staff, p).not.toContain(p);
    }
  });
});
