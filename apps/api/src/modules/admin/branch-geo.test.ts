import { describe, expect, it } from 'vitest';
import { missingGeoReason, resolveBranchPoint } from './branch-geo.js';

const city = { latitude: 6.9271, longitude: 79.8612 };

describe('resolveBranchPoint', () => {
  it('prefers the branch\'s own coordinates', () => {
    expect(resolveBranchPoint({
      latitude: 7.1, longitude: 80.1,
      address: { latitude: 7.2, longitude: 80.2, city },
    })).toEqual({ lat: 7.1, lng: 80.1, precision: 'branch' });
  });

  it('falls back to the address, then to the city centre', () => {
    expect(resolveBranchPoint({ latitude: null, longitude: null, address: { latitude: 7.2, longitude: 80.2, city } }))
      .toEqual({ lat: 7.2, lng: 80.2, precision: 'address' });
    expect(resolveBranchPoint({ latitude: null, longitude: null, address: { latitude: null, longitude: null, city } }))
      .toEqual({ lat: 6.9271, lng: 79.8612, precision: 'city' });
  });

  it('never places a branch on half a coordinate', () => {
    expect(resolveBranchPoint({ latitude: 7.1, longitude: null, address: null })).toBeNull();
    expect(resolveBranchPoint({ latitude: null, longitude: null, address: { latitude: null, longitude: null, city: null } })).toBeNull();
    expect(resolveBranchPoint({ latitude: null, longitude: null })).toBeNull();
  });

  it('keeps a real zero coordinate', () => {
    expect(resolveBranchPoint({ latitude: 0, longitude: 0 })).toEqual({ lat: 0, lng: 0, precision: 'branch' });
  });

  it('says why a branch could not be placed', () => {
    expect(missingGeoReason({ latitude: null, longitude: null })).toMatch(/no pickup address/i);
    expect(missingGeoReason({ latitude: null, longitude: null, address: { latitude: null, longitude: null } }))
      .toMatch(/coordinates/i);
  });
});
