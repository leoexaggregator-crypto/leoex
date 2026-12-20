import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { partiesOf, type CreateOrderDto } from './orders.controller.js';
import { withCanonicalPhones, type CreateOrderInput } from './orders.service.js';

/**
 * The sender/receiver split has to hold across two generations of client at
 * once: seller-app builds from before 2026-09 put the receiver in `customer`,
 * everything since puts it in `recipient` and uses `customer` for the sender.
 * Getting this backwards would file a receiver as a sender — and then bill,
 * SMS and return the parcel to the wrong person.
 */

const base = {
  branchId: 1, courierServiceId: 2,
  destination: { line1: '12 Galle Rd', cityId: 5 },
  parcel: { weightGrams: 1000 },
} as unknown as CreateOrderDto;

describe('partiesOf', () => {
  it('reads a legacy body — customer means the receiver, no sender recorded', () => {
    const out = partiesOf({ ...base, customer: { name: 'Nimal', phone: '0771234567' } });
    expect(out.recipient).toEqual({ name: 'Nimal', phone: '0771234567', email: null });
    expect(out.customer).toBeNull();
  });

  it('refuses a legacy body with no name or phone rather than booking a nameless parcel', () => {
    expect(() => partiesOf({ ...base })).toThrow(BadRequestException);
    expect(() => partiesOf({ ...base, customer: { name: 'Nimal' } })).toThrow(BadRequestException);
  });

  it('keeps the two parties apart once recipient is present', () => {
    const out = partiesOf({
      ...base,
      recipient: { name: 'Nimal', phone: '0771234567' },
      customer: { name: 'Sunil Stores', phone: '0712223333', nic: '901234567V' },
    });
    expect(out.recipient.name).toBe('Nimal');
    expect(out.customer).toMatchObject({ name: 'Sunil Stores', phone: '0712223333', nic: '901234567V' });
  });

  it('passes an existing customer through as a bigint id', () => {
    const out = partiesOf({
      ...base,
      recipient: { name: 'Nimal', phone: '0771234567' },
      customer: { id: '42' },
    });
    expect(out.customer?.id).toBe(42n);
  });

  it('records no sender when the customer object carries nothing to identify one', () => {
    const out = partiesOf({
      ...base,
      recipient: { name: 'Nimal', phone: '0771234567' },
      customer: { nic: '901234567V' },
    });
    expect(out.customer).toBeNull();
  });
});

describe('phones are canonicalised before they are stored', () => {
  const input = (phone: string, customerPhone: string | null = null): CreateOrderInput => ({
    sellerId: 1, branchId: 1, courierServiceId: 1,
    recipient: { name: 'Nimal', phone, email: null },
    customer: customerPhone === null ? null : { id: null, name: 'Silva Stores', phone: customerPhone, email: null, nic: null, addressLine1: null, cityId: null },
    destination: { line1: 'No 12', line2: null, cityId: 1, countryId: 1, cityName: 'Moratuwa', postalCode: null, latitude: null, longitude: null },
    parcel: { weightGrams: 1000, lengthCm: null, widthCm: null, heightCm: null, pieces: 1, declaredValueMinor: 0n, isFragile: false },
    codAmountMinor: 0n, deliveryPayer: null, sellerReference: null, notes: null, createdBy: 1n,
  } as unknown as CreateOrderInput);

  it('folds every shape a counter clerk types into the stored form', () => {
    // Each of these was a separate `recipients` row before, and a lookup by any
    // other shape missed it.
    for (const typed of ['0771234567', '+94 77 123 4567', '94771234567', '771234567', '940771234567', '0094771234567']) {
      expect(withCanonicalPhones(input(typed)).recipient.phone, typed).toBe('0771234567');
    }
  });

  it('canonicalises the sender as well, who is keyed on phone per seller', () => {
    expect(withCanonicalPhones(input('0771234567', '94712223334')).customer?.phone).toBe('0712223334');
    expect(withCanonicalPhones(input('0771234567', null)).customer).toBeNull();
  });

  it('leaves something it cannot read exactly as typed', () => {
    // Refusing it would stop a booking the person at the counter can see is
    // fine — a foreign number, or a landline typed with an extension.
    expect(withCanonicalPhones(input('+1 415 555 2671')).recipient.phone).toBe('+1 415 555 2671');
    expect(withCanonicalPhones(input('  0771234567  ')).recipient.phone).toBe('0771234567');
  });
});
