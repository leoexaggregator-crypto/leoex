import { describe, expect, it } from 'vitest';
import { sellerAccess } from './seller-access.js';

describe('sellerAccess', () => {
  it('lets an approved seller do anything', () => {
    expect(sellerAccess('APPROVED', 'POST', '/v1/seller/orders').allowed).toBe(true);
    expect(sellerAccess('APPROVED', 'DELETE', '/v1/seller/branches/3').allowed).toBe(true);
  });

  it('keeps reads open for every status except nothing — history never disappears', () => {
    for (const status of ['PENDING', 'REJECTED', 'SUSPENDED', 'DISABLED']) {
      expect(sellerAccess(status, 'GET', '/v1/seller/shipments').allowed, status).toBe(true);
      expect(sellerAccess(status, 'GET', '/v1/seller/settlements/9').allowed, status).toBe(true);
    }
  });

  it('refuses bookings and pickups for a pending seller with a message that says what to do', () => {
    const d = sellerAccess('PENDING', 'POST', '/v1/seller/orders');
    expect(d.allowed).toBe(false);
    expect(d.message).toMatch(/waiting for approval/i);
    expect(sellerAccess('PENDING', 'POST', '/v1/seller/quotes').allowed).toBe(false);
    expect(sellerAccess('PENDING', 'POST', '/v1/seller/pickups').allowed).toBe(false);
  });

  it('lets a pending or rejected seller fix what blocks them', () => {
    for (const status of ['PENDING', 'REJECTED', 'SUSPENDED']) {
      expect(sellerAccess(status, 'POST', '/v1/seller/documents').allowed, status).toBe(true);
      expect(sellerAccess(status, 'POST', '/v1/seller/bank-accounts').allowed, status).toBe(true);
      expect(sellerAccess(status, 'PATCH', '/v1/seller/profile').allowed, status).toBe(true);
      expect(sellerAccess(status, 'POST', '/v1/seller/tickets').allowed, status).toBe(true);
      expect(sellerAccess(status, 'POST', '/v1/seller/tickets/12/reply').allowed, status).toBe(true);
      expect(sellerAccess(status, 'POST', '/v1/seller/notifications/read').allowed, status).toBe(true);
    }
  });

  it('a suspended seller cannot move parcels or money', () => {
    expect(sellerAccess('SUSPENDED', 'POST', '/v1/seller/orders').allowed).toBe(false);
    expect(sellerAccess('SUSPENDED', 'POST', '/v1/seller/returns/LEO-1/decision').allowed).toBe(false);
    expect(sellerAccess('SUSPENDED', 'POST', '/v1/seller/shipments/LEO-1/cancel').allowed).toBe(false);
    expect(sellerAccess('SUSPENDED', 'POST', '/v1/seller/orders').message).toMatch(/suspended/i);
  });

  it('a disabled account can write nothing at all', () => {
    expect(sellerAccess('DISABLED', 'POST', '/v1/seller/documents').allowed).toBe(false);
    expect(sellerAccess('DISABLED', 'PATCH', '/v1/seller/profile').allowed).toBe(false);
  });

  it('is not fooled by a path prefix that merely starts with an allowed word', () => {
    expect(sellerAccess('PENDING', 'POST', '/v1/seller/documentsX').allowed).toBe(false);
    expect(sellerAccess('PENDING', 'POST', '/v1/seller/profile/anything').allowed).toBe(false);
  });

  it('treats an unknown status as closed', () => {
    expect(sellerAccess('WHATEVER', 'POST', '/v1/seller/orders').allowed).toBe(false);
  });
});
