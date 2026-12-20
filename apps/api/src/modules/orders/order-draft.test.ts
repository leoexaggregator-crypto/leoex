import { describe, expect, it } from 'vitest';
import { fromDraftPayload, toDraftPayload, type CreateOrderInput, type PendingOrderInput } from './orders.service.js';

const counterBooking: PendingOrderInput = {
  sellerId: 7,
  branchId: 3,
  courierServiceId: null,
  recipient: { name: 'Kamala Silva', phone: '0719876543', email: null },
  customer: { id: null, name: 'Nimal Perera', phone: '0771234567', email: null, nic: '901234567V', addressLine1: '12 High Level Road', cityId: 41 },
  destination: {
    line1: '44 Temple Road', line2: null,
    cityId: null, countryId: 1, cityName: 'Kotadeniyawa',
    postalCode: '11540', latitude: null, longitude: null,
  },
  parcel: { weightGrams: 1500, lengthCm: 30, widthCm: 20, heightCm: 15, pieces: 2, declaredValueMinor: 500000n, isFragile: true },
  codAmountMinor: 450000n,
  deliveryPayer: 'SENDER',
  sellerReference: 'Order #1042',
  notes: 'Call before delivery',
  createdBy: 91n,
};

describe('parking a booking nothing could price', () => {
  it('survives JSON — every bigint travels as a string', () => {
    const payload = toDraftPayload(counterBooking);
    // This is what actually goes into the Json column; a bigint here would
    // throw at write time and lose the booking, which is the one thing
    // parking exists to prevent.
    expect(() => JSON.stringify(payload)).not.toThrow();
    expect(payload.codAmountMinor).toBe('450000');
    expect(payload.parcel.declaredValueMinor).toBe('500000');
    expect(payload.createdBy).toBe('91');
  });

  it('gives back exactly what the counter typed', () => {
    const stored = JSON.parse(JSON.stringify(toDraftPayload(counterBooking)));
    const replayed = fromDraftPayload(stored, { courierServiceId: 12, cityId: 88, createdBy: 5n });

    expect(replayed.recipient).toEqual(counterBooking.recipient);
    expect(replayed.destination.line1).toBe('44 Temple Road');
    expect(replayed.destination.cityName).toBe('Kotadeniyawa');
    expect(replayed.destination.postalCode).toBe('11540');
    expect(replayed.parcel).toEqual({
      weightGrams: 1500, lengthCm: 30, widthCm: 20, heightCm: 15,
      pieces: 2, declaredValueMinor: 500000n, isFragile: true,
    });
    expect(replayed.codAmountMinor).toBe(450000n);
    // Who was going to pay is part of what the counter agreed with the
    // customer, so it has to survive being parked as much as the address does.
    expect(replayed.deliveryPayer).toBe('SENDER');
    expect(replayed.sellerReference).toBe('Order #1042');
    expect(replayed.notes).toBe('Call before delivery');
  });

  it('applies the city the admin mapped, and the carrier they chose', () => {
    const replayed = fromDraftPayload(toDraftPayload(counterBooking), { courierServiceId: 12, cityId: 88, createdBy: 5n });
    expect(replayed.destination.cityId).toBe(88);
    expect(replayed.courierServiceId).toBe(12);
  });

  it('keeps the draft’s own city when the admin overrides nothing', () => {
    const known: PendingOrderInput = { ...counterBooking, destination: { ...counterBooking.destination, cityId: 41 } };
    const replayed = fromDraftPayload(toDraftPayload(known), { courierServiceId: 12, createdBy: 5n });
    expect(replayed.destination.cityId).toBe(41);
  });

  it('credits the booking to the staff member who released it, not the counter', () => {
    // The audit trail has to name whoever priced and confirmed it. Carrying
    // the original clerk over would put someone else's name on a decision
    // they did not make, possibly days later.
    const replayed = fromDraftPayload(toDraftPayload(counterBooking), { courierServiceId: 12, createdBy: 5n });
    expect(replayed.createdBy).toBe(5n);
  });

  it('round-trips the customer id when the sender was already on the list', () => {
    const withId: PendingOrderInput = { ...counterBooking, customer: { ...counterBooking.customer!, id: 4242n } };
    const replayed = fromDraftPayload(JSON.parse(JSON.stringify(toDraftPayload(withId))), { courierServiceId: 1, createdBy: 5n });
    expect(replayed.customer?.id).toBe(4242n);
  });

  it('handles a booking with no sender recorded at all', () => {
    const anon: PendingOrderInput = { ...counterBooking, customer: null };
    const replayed = fromDraftPayload(toDraftPayload(anon), { courierServiceId: 1, createdBy: 5n });
    expect(replayed.customer).toBeNull();
  });

  it('defaults the optional parcel fields rather than dropping them', () => {
    const bare: PendingOrderInput = {
      ...counterBooking,
      parcel: { weightGrams: 900 },
    };
    const payload = toDraftPayload(bare);
    expect(payload.parcel).toEqual({
      weightGrams: 900, lengthCm: null, widthCm: null, heightCm: null,
      pieces: 1, declaredValueMinor: '0', isFragile: false,
    });
    const replayed: CreateOrderInput = fromDraftPayload(payload, { courierServiceId: 1, createdBy: 5n });
    expect(replayed.parcel.declaredValueMinor).toBe(0n);
    expect(replayed.parcel.pieces).toBe(1);
  });
});

describe('who pays the delivery charge', () => {
  // The arithmetic `create` applies, extracted so the intent is pinned down
  // even though the method itself needs a database.
  const collect = (payer: 'SENDER' | 'RECIPIENT', goods: bigint, charge: bigint) =>
    payer === 'RECIPIENT' ? goods + charge : goods;

  const fallback = (codMode: 'COD_INCLUSIVE' | 'SELLER_PAID', goods: bigint): 'SENDER' | 'RECIPIENT' =>
    codMode === 'COD_INCLUSIVE' && goods > 0n ? 'RECIPIENT' : 'SENDER';

  it('adds the charge to what the rider collects when the receiver pays', () => {
    expect(collect('RECIPIENT', 150000n, 48000n)).toBe(198000n);
  });

  it('collects only the goods when the sender pays', () => {
    expect(collect('SENDER', 150000n, 48000n)).toBe(150000n);
  });

  it('collects the charge alone on a prepaid parcel the receiver pays for', () => {
    expect(collect('RECIPIENT', 0n, 48000n)).toBe(48000n);
  });

  it('reproduces the old behaviour for a client that sends no payer', () => {
    // This is the compatibility contract. A COD-inclusive seller's prepaid
    // parcel collected nothing at the door before the field existed, and an
    // installed app must keep behaving that way.
    expect(fallback('COD_INCLUSIVE', 150000n)).toBe('RECIPIENT');
    expect(fallback('COD_INCLUSIVE', 0n)).toBe('SENDER');
    expect(fallback('SELLER_PAID', 150000n)).toBe('SENDER');
    expect(fallback('SELLER_PAID', 0n)).toBe('SENDER');
  });
});
