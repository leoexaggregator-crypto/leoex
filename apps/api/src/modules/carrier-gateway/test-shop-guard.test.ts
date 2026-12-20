import { describe, expect, it } from 'vitest';
import { liveTestShopBlocker } from './carrier-gateway.service.js';

describe('liveTestShopBlocker', () => {
  it('stops a test shop parcel from reaching a live carrier', () => {
    expect(liveTestShopBlocker({ isTest: true, environment: 'PRODUCTION', courierName: 'DEX' })).toMatch(/^Test shop — not sent to DEX's live API/);
  });
  it('lets real sellers and the sandbox through', () => {
    expect(liveTestShopBlocker({ isTest: false, environment: 'PRODUCTION', courierName: 'DEX' })).toBeNull();
    expect(liveTestShopBlocker({ isTest: true, environment: 'SANDBOX', courierName: 'DEX' })).toBeNull();
  });
});
