import { describe, expect, it } from 'vitest';
import { financeByMonth, type OrderBookRow } from './order-book.js';

const row = (booked: string, stage: OrderBookRow['stage'], money: Partial<Record<'charge' | 'carrier' | 'seller' | 'fee' | 'profit' | 'cod' | 'goods' | 'net', number>> = {}, payer: 'SENDER' | 'RECIPIENT' = 'SENDER'): OrderBookRow => ({
  shipment_id: '1', tracking_number: 'LEO', reference: null, booked_on: booked, finished_on: null, stage, status: 'X',
  seller_id: 1, seller: 'S', courier: null, recipient: null, city: null, payer, cod_status: null, settlement: null,
  goods_minor: String(money.goods ?? 0), cod_collected_minor: String(money.cod ?? 0), charge_minor: String(money.charge ?? 0),
  carrier_cost_minor: String(money.carrier ?? 0), seller_share_minor: String(money.seller ?? 0), cod_fee_minor: String(money.fee ?? 0),
  return_fee_minor: '0', platform_profit_minor: String(money.profit ?? 0), seller_net_minor: String(money.net ?? 0),
});

describe('finance month by month', () => {
  it('earns money on finished parcels only, keeps on-the-road apart, fills empty months', () => {
    const months = financeByMonth([
      row('2026-09-03', 'DELIVERED', { charge: 52000, carrier: 37500, seller: 7250, profit: 7250, cod: 52000, net: 7250 }, 'RECIPIENT'),
      row('2026-09-30', 'CAME_BACK', { charge: 37500, carrier: 37500, profit: 0, net: -37500 }),
      row('2026-09-15', 'ON_THE_WAY', { charge: 48000, profit: 7750, cod: 48000 }),
      row('2026-09-20', 'CANCELLED'),
      row('2026-11-01', 'DELIVERED', { charge: 1000, profit: 100 }),
    ], '2026-09', '2026-12');
    expect(months.map((m) => m.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    const sep = months[0]!;
    expect([sep.parcels, sep.delivered, sep.came_back, sep.on_the_way, sep.cancelled, sep.cod_parcels]).toEqual([4, 1, 1, 1, 1, 1]);
    expect(sep.charge_minor).toBe('89500');
    expect(sep.platform_profit_minor).toBe('7250');
    expect(sep.seller_net_minor).toBe('-30250');
    expect([sep.expected_charge_minor, sep.expected_profit_minor, sep.expected_cod_minor]).toEqual(['48000', '7750', '48000']);
    expect(months[1]!.parcels).toBe(0);
    expect(months[2]!.platform_profit_minor).toBe('100');
  });
});
