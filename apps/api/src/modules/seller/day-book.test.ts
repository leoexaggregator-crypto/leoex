import { describe, expect, it } from 'vitest';
import { buildDayBook, type DayBookShipment } from './day-book.js';

const rs = (n: string) => BigInt(n.replace('.', ''));

/** 2026-09-03, 08:00 Colombo — comfortably inside the day in both clocks. */
const morning = (day: string) => new Date(`${day}T02:30:00Z`);
/** 02:00 Colombo on `day` — 20:30 UTC the day before, which is the trap. */
const beforeDawn = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 5.5 * 3_600_000 + 2 * 3_600_000);

const parcel = (over: Partial<DayBookShipment> = {}): DayBookShipment => ({
  trackingNumber: 'LEO-2026-000001',
  bookedAt: morning('2026-09-03'),
  deliveredAt: null,
  status: 'IN_TRANSIT',
  branchId: 1,
  branchName: 'Main',
  bookedByUserId: '7',
  bookedByName: 'Kamal',
  deliveryPayer: 'RECIPIENT',
  goodsMinor: 0n,
  codAmountMinor: 0n,
  codCollectedMinor: 0n,
  codCollectedAt: null,
  charges: [],
  ...over,
});

const range = { from: '2026-09-01', to: '2026-09-07', currency: 'LKR' };

describe('day book', () => {
  it('zero-fills every day in the range', () => {
    const book = buildDayBook([], range);
    expect(book.days).toHaveLength(7);
    expect(book.days[0].date).toBe('2026-09-07');
    expect(book.days.at(-1)!.date).toBe('2026-09-01');
    expect(book.totals.booked.parcels).toBe(0);
  });

  it('books a parcel on the Colombo day, not the UTC one', () => {
    // 02:00 on the 3rd in Colombo is 20:30 on the 2nd in UTC. A shop that
    // opens early must not find its morning in yesterday's takings.
    const book = buildDayBook([parcel({ bookedAt: beforeDawn('2026-09-03') })], range);
    const third = book.days.find((d) => d.date === '2026-09-03')!;
    expect(third.booked.parcels).toBe(1);
    expect(book.days.find((d) => d.date === '2026-09-02')!.booked.parcels).toBe(0);
  });

  it('keeps the shop’s sale apart from the delivery charge', () => {
    // The rider takes Rs 1,980 in one handful — Rs 1,500 sale, Rs 480
    // delivery. A day book that reports Rs 1,980 as "COD" cannot be checked
    // against a shop's own sales figure, which is the whole point of it.
    const book = buildDayBook([parcel({
      goodsMinor: rs('1500.00'), codAmountMinor: rs('1980.00'), deliveryPayer: 'RECIPIENT',
      charges: [{ type: 'COURIER_COST', amountMinor: rs('390.00') }, { type: 'SELLER_MARGIN', amountMinor: rs('90.00') }],
    })], range);

    expect(book.totals.booked.goods_minor).toBe(rs('1500.00').toString());
    expect(book.totals.booked.delivery_at_door_minor).toBe(rs('480.00').toString());
    // …and together they are still what the riders are due to collect.
    expect(book.totals.booked.cod_expected_minor).toBe(rs('1980.00').toString());
  });

  it('collects nothing at the door for delivery the sender already paid', () => {
    const book = buildDayBook([parcel({
      goodsMinor: rs('1500.00'), codAmountMinor: rs('1500.00'), deliveryPayer: 'SENDER',
      charges: [{ type: 'COURIER_COST', amountMinor: rs('390.00') }, { type: 'SELLER_MARGIN', amountMinor: rs('90.00') }],
    })], range);

    expect(book.totals.booked.goods_minor).toBe(rs('1500.00').toString());
    expect(book.totals.booked.delivery_at_door_minor).toBe('0');
    expect(book.totals.booked.counter_cash_minor).toBe(rs('480.00').toString());
  });

  it('splits the charge into what the shop earns and what it holds', () => {
    // Sender paid Rs 480 at the counter; Rs 90 of it is the seller's margin.
    const book = buildDayBook([parcel({
      deliveryPayer: 'SENDER',
      charges: [
        { type: 'COURIER_COST', amountMinor: rs('265.00') },
        { type: 'PLATFORM_MARGIN', amountMinor: rs('125.00') },
        { type: 'SELLER_MARGIN', amountMinor: rs('90.00') },
      ],
    })], range);

    expect(book.totals.booked.delivery_charges_minor).toBe(rs('480.00').toString());
    expect(book.totals.booked.margin_minor).toBe(rs('90.00').toString());
    expect(book.totals.booked.counter_cash_minor).toBe(rs('480.00').toString());
    expect(book.totals.booked.counter_cash_owed_minor).toBe(rs('390.00').toString());
  });

  it('leaves counter cash at zero when the recipient pays at the door', () => {
    const book = buildDayBook([parcel({
      deliveryPayer: 'RECIPIENT',
      charges: [{ type: 'COURIER_COST', amountMinor: rs('265.00') }, { type: 'SELLER_MARGIN', amountMinor: rs('90.00') }],
    })], range);
    expect(book.totals.booked.counter_cash_minor).toBe('0');
    expect(book.totals.booked.margin_minor).toBe(rs('90.00').toString());
  });

  it('nets a reversed charge to nothing rather than special-casing cancellation', () => {
    const book = buildDayBook([parcel({
      status: 'CANCELLED',
      deliveryPayer: 'SENDER',
      charges: [
        { type: 'COURIER_COST', amountMinor: rs('265.00') },
        { type: 'COURIER_COST', amountMinor: -rs('265.00') },
      ],
    })], range);
    // The counter still did the work, so the line is there…
    expect(book.totals.booked.parcels).toBe(1);
    expect(book.totals.booked.cancelled).toBe(1);
    // …but no money moved.
    expect(book.totals.booked.delivery_charges_minor).toBe('0');
    expect(book.totals.booked.counter_cash_owed_minor).toBe('0');
  });

  it('counts the delivery on the day it was delivered, not the day it was booked', () => {
    const book = buildDayBook([parcel({
      bookedAt: morning('2026-09-02'),
      deliveredAt: morning('2026-09-05'),
      status: 'DELIVERED',
      codAmountMinor: rs('1980.00'),
      codCollectedMinor: rs('1980.00'),
      codCollectedAt: morning('2026-09-05'),
    })], range);

    const booked = book.days.find((d) => d.date === '2026-09-02')!;
    const delivered = book.days.find((d) => d.date === '2026-09-05')!;
    expect(booked.booked.parcels).toBe(1);
    expect(booked.delivered.parcels).toBe(0);
    expect(delivered.booked.parcels).toBe(0);
    expect(delivered.delivered.cod_collected_minor).toBe(rs('1980.00').toString());
    // The parcel is delivered *now*, which is a fact about the booking day.
    expect(booked.booked.delivered).toBe(1);
  });

  it('counts cash delivered inside the range on a parcel booked before it', () => {
    const book = buildDayBook([parcel({
      bookedAt: morning('2026-08-28'),
      deliveredAt: morning('2026-09-04'),
      status: 'DELIVERED',
      codCollectedMinor: rs('500.00'),
      charges: [{ type: 'SELLER_MARGIN', amountMinor: rs('90.00') }],
    })], range);

    expect(book.totals.booked.parcels).toBe(0);
    // Nothing it was booked with leaks in — only the cash that landed.
    expect(book.totals.booked.margin_minor).toBe('0');
    expect(book.totals.delivered.parcels).toBe(1);
    expect(book.totals.delivered.cod_collected_minor).toBe(rs('500.00').toString());
  });

  it('breaks the day down by branch and by who booked it', () => {
    const book = buildDayBook([
      parcel({ branchId: 1, branchName: 'Main', bookedByUserId: '7', bookedByName: 'Kamal' }),
      parcel({ branchId: 1, branchName: 'Main', bookedByUserId: '8', bookedByName: 'Nimali' }),
      parcel({ branchId: 2, branchName: 'Kandy', bookedByUserId: '8', bookedByName: 'Nimali' }),
    ], range);

    expect(book.by_branch.map((b) => [b.name, b.booked.parcels])).toEqual([['Main', 2], ['Kandy', 1]]);
    expect(book.by_staff.map((s) => [s.name, s.booked.parcels])).toEqual([['Nimali', 2], ['Kamal', 1]]);
  });

  it('keeps parcels with no branch or no recorded user in their own bucket', () => {
    const book = buildDayBook([parcel({ branchId: null, branchName: null, bookedByUserId: null, bookedByName: null })], range);
    expect(book.by_branch).toEqual([expect.objectContaining({ id: null, name: 'No branch' })]);
    expect(book.by_staff).toEqual([expect.objectContaining({ id: null, name: 'Not recorded' })]);
  });

  it('attributes a delivery to the branch that booked it', () => {
    const book = buildDayBook([parcel({
      branchId: 2, branchName: 'Kandy',
      bookedAt: morning('2026-09-02'), deliveredAt: morning('2026-09-05'),
      status: 'DELIVERED', codCollectedMinor: rs('500.00'),
    })], range);
    expect(book.by_branch[0].name).toBe('Kandy');
    expect(book.by_branch[0].delivered.cod_collected_minor).toBe(rs('500.00').toString());
  });

  it('ignores a parcel that falls outside the range on both clocks', () => {
    const book = buildDayBook([parcel({ bookedAt: morning('2026-08-01'), deliveredAt: morning('2026-08-04'), status: 'DELIVERED' })], range);
    expect(book.totals.booked.parcels).toBe(0);
    expect(book.totals.delivered.parcels).toBe(0);
  });
});
