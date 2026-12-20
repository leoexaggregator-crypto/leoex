import { describe, expect, it } from 'vitest';
import { bankDetailsCsv, type BankExportRow } from './bank-export.js';

const row = (o: Partial<BankExportRow> = {}): BankExportRow => ({
  sellerId: 128, shop: 'R M S Business Solutions Pvt Ltd', owner: 'Owner', status: 'APPROVED', bank: 'Sampath Bank',
  branch: 'Gampaha', holder: 'R M S', accountNo: '0012100073820', primary: true, verified: false, payableNowMinor: 1667500n, ...o,
});

describe('bankDetailsCsv', () => {
  it('keeps the account number exact for Excel and says who pays whom', () => {
    const lines = bankDetailsCsv([row(), row({ sellerId: 6, shop: 'Magnum, Xpress', payableNowMinor: -198750n, accountNo: '12-34' })]).split('\r\n');
    expect(lines[0]!.startsWith('﻿Shop ID,Shop,')).toBe(true);
    expect(lines[1]).toContain('"=""0012100073820"""');
    expect(lines[1]).toContain('LEOEX pays shop,16675.00');
    expect(lines[2]).toContain('"Magnum, Xpress"');
    expect(lines[2]).toContain(',12-34,');
    expect(lines[2]).toContain('Shop owes LEOEX,1987.50');
  });

  it('neutralises a shop name that would run as a formula', () => {
    expect(bankDetailsCsv([row({ shop: '=HYPERLINK("x")' })])).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('writes settled and unknown balances plainly', () => {
    const csv = bankDetailsCsv([row({ payableNowMinor: 0n }), row({ payableNowMinor: null })]);
    expect(csv).toContain('Settled,0.00');
    expect(csv).toContain('not available,\r\n');
  });
});
