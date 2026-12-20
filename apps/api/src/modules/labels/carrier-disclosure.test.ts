import { describe, expect, it } from 'vitest';
import { customerCarrierView, NEUTRAL_SERVICE_NAME } from './carrier-disclosure.js';

const dex = { name: 'Daraz Express (DEX)', discloseToCustomer: false };

describe('what a customer is told about the carrier', () => {
  it('says nothing about a carrier that is not disclosed', () => {
    const v = customerCarrierView({ courier: dex, serviceName: 'DEX Standard' });
    expect(v.courierName).toBeNull();
    expect(v.serviceName).toBe(NEUTRAL_SERVICE_NAME);
  });

  it('hides the carrier-branded service name too, not only the carrier', () => {
    // The whole point: "DEX Standard" identifies Daraz Express as plainly as
    // "Daraz Express" does, so the flag has to govern both or it governs
    // nothing.
    expect(customerCarrierView({ courier: dex, serviceName: 'DEX Standard' }).serviceName)
      .not.toContain('DEX');
  });

  it('names both once the carrier is opted in', () => {
    const v = customerCarrierView({
      courier: { ...dex, discloseToCustomer: true }, serviceName: 'DEX Standard',
    });
    expect(v.courierName).toBe('Daraz Express (DEX)');
    expect(v.serviceName).toBe('DEX Standard');
  });

  it('falls back to the platform name when a disclosed carrier has no service', () => {
    const v = customerCarrierView({ courier: { name: 'LEOEX Express', discloseToCustomer: true }, serviceName: null });
    expect(v.serviceName).toBe(NEUTRAL_SERVICE_NAME);
  });

  it('treats an unassigned carrier as undisclosed rather than throwing', () => {
    const v = customerCarrierView({ courier: null, serviceName: 'DEX Standard' });
    expect(v.courierName).toBeNull();
    expect(v.serviceName).toBe(NEUTRAL_SERVICE_NAME);
  });
});
