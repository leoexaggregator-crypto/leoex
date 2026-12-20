import { describe, expect, it } from 'vitest';
import { dexBookingBlocker, uniqueWarehouseNames, warehouseCodeFor, warehouseNameFor } from './dex-identity.js';

describe('DEX collection point identity', () => {
  it('codes a branch the way DEX lists it', () => {
    expect(warehouseCodeFor(12)).toBe('LEOEX-B12');
  });

  it('names it "Shop - Branch" with a plain hyphen and tidy spaces', () => {
    expect(warehouseNameFor('Magnum Xpress', 'Gampaha Branch')).toBe('Magnum Xpress - Gampaha Branch');
    expect(warehouseNameFor('Lanka  foods ', ' Kadawatha Branch')).toBe('Lanka foods - Kadawatha Branch');
  });

  it('keeps names unique: the oldest branch keeps the plain name, later look-alikes get their code', () => {
    const names = uniqueWarehouseNames([
      { id: 51, businessName: 'K luxe super', branchName: 'Ragama Branch' },
      { id: 46, businessName: 'K luxe super', branchName: 'Ragama Branch' },
      { id: 50, businessName: 'DEEPIKA STORES', branchName: 'Angoda Branch' },
      { id: 60, businessName: 'Deepika Stores', branchName: 'Angoda Branch' },
      { id: 12, businessName: 'Magnum Xpress', branchName: 'Gampaha Branch' },
    ]);
    expect(names.get(46)).toBe('K luxe super - Ragama Branch');
    expect(names.get(51)).toBe('K luxe super - Ragama Branch (B51)');
    expect(names.get(60)).toBe('Deepika Stores - Angoda Branch (B60)');
    expect(names.get(12)).toBe('Magnum Xpress - Gampaha Branch');
    expect(new Set([...names.values()].map((n) => n.toLowerCase())).size).toBe(5);
  });
});

describe('dexBookingBlocker', () => {
  it('holds back a parcel whose branch DEX does not hold as a collection point', () => {
    expect(dexBookingBlocker({ branchName: 'Gampaha Branch', warehouseSynced: false })).toMatch(/"Gampaha Branch" is not registered/);
    expect(dexBookingBlocker({ branchName: null, warehouseSynced: false })).toMatch(/branch is not registered/);
  });

  it('lets a parcel from a registered branch book over the API', () => {
    expect(dexBookingBlocker({ branchName: 'Gampaha', warehouseSynced: true })).toBeNull();
  });
});
