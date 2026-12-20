import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeXlsx } from '../../components/xlsx';
import { financeWorkbook } from './FinanceReport';

const month = (m: string, profit: number) => ({
  month: m, parcels: 40, delivered: 30, came_back: 4, on_the_way: 3, cancelled: 3,
  charge_minor: '1500000', carrier_cost_minor: '1100000', seller_share_minor: '150000', cod_fee_minor: '5000', return_fee_minor: '2000',
  platform_profit_minor: String(profit), cod_collected_minor: '2400000', goods_minor: '2000000', seller_net_minor: '-120000', cod_parcels: 20,
  expected_charge_minor: '100000', expected_profit_minor: '10000', expected_cod_minor: '300000',
});

describe('financeWorkbook', () => {
  it('turns the Finance page into Summary, Monthly and Shops sheets with the same figures', () => {
    const sheets = financeWorkbook({
      months: [month('2026-11', 257000), month('2026-12', 300000)], from: '2026-11-01', to: '2026-12-15',
      cash: {
        cod_in_minor: '1397500', merchant_in_minor: '6300055', other_in_minor: '0', merchant_out_minor: '2610050', courier_out_minor: '0', other_out_minor: '0',
        courier_owed_minor: '1434300', courier_owes_us_minor: '0', cash_in_hand_minor: '0',
        courier_lines: [{ id: 2, name: 'Daraz Express (DEX)', net_of_freight: true, charges_minor: '2072300', cod_kept_minor: '705000', owed_minor: '1367300' }, { id: 1, name: 'LEOEX Express', net_of_freight: false, charges_minor: '67000', cod_kept_minor: '0', owed_minor: '67000' }],
        shops_owe_minor: '446250', shops_owe_count: 9, shops_owed_minor: '70067', shops_owed_count: 9,
      },
      period: { from: '2026-11-01', to: '2026-12-15', label: 'all months' },
      shops: [
        { seller_id: 7, seller: 'Shop A', parcels: 50, delivered: 40, came_back: 5, on_the_way: 3, cancelled: 2, charge_minor: '2000000', carrier_cost_minor: '1500000', seller_share_minor: '200000', platform_profit_minor: '300000', cod_collected_minor: '4000000', seller_net_minor: '3500000' },
        { seller_id: 9, seller: 'Shop & Co', parcels: 5, delivered: 5, came_back: 0, on_the_way: 0, cancelled: 0, charge_minor: '200000', carrier_cost_minor: '150000', seller_share_minor: '20000', platform_profit_minor: '30000', cod_collected_minor: '0', seller_net_minor: '-200000' },
      ],
      balances: [
        { seller_id: 7, payable_now_minor: '70067', on_the_way_minor: '0', on_the_way_parcels: 0, pending_slips: 0, pending_slips_minor: '0', paid_in_count: 2, paid_in_minor: '1200000', ties: true },
        { seller_id: 9, payable_now_minor: '-446250', on_the_way_minor: '0', on_the_way_parcels: 0, pending_slips: 1, pending_slips_minor: '49500', paid_in_count: 0, paid_in_minor: '0', ties: true },
      ],
      generatedAt: '15 Dec 2026, 18:30',
    });
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'Monthly', 'Shops']);
    const flat = (i: number) => sheets[i]!.rows.flat().map((c) => (c && typeof c === 'object' ? c.v : c));
    // Cash in hand and the final figure, as on the screen.
    expect(flat(0)).toContain(22557.05);
    expect(flat(0)).toContain(18094.55);
    expect(flat(0)).toContain('Cash in hand (final)');
    // Monthly: profit row totals both months.
    expect(flat(1)).toContain(5570);
    // Shops: signed balance, owes LEOEX in minus.
    expect(flat(2)).toContain(-4462.5);
    expect(flat(2)).toContain('Shop owes LEOEX');
    const out = process.env.XLSX_OUT;
    if (out) writeFileSync(out, makeXlsx(sheets));
  });
});
