import { CUSTOMER_CHARGE_TYPES, sumTypes, type LineLike } from './charges.js';

/**
 * What a parcel's money is made of — kept apart, on purpose.
 *
 * There are two entirely different amounts on every parcel and the system had
 * been showing them added together under one word, "COD":
 *
 *   **Goods** — the shop's own sale. Their money. Nothing to do with us.
 *   **Delivery charge** — what carrying it costs. Ours, apart from the
 *   seller's margin inside it.
 *
 * Whether they arrive together is a detail of *collection*, not of what they
 * are: when the recipient pays, the rider takes both in one handful and the
 * merged figure is what lands on `shipments.codAmountMinor`. When the sender
 * pays at the counter, the shop already took the charge and the rider takes
 * only the goods.
 *
 * Displaying that merged figure as "COD" and then subtracting the delivery
 * charge from it reads as though delivery is being taken out of the shop's
 * sale — which is not what happens, and is why nobody could follow a
 * statement. The two are separated here, once, so no screen has to work it out
 * and no two screens can work it out differently.
 */

export interface ParcelMoneyInput {
  /** `orders.codAmountMinor` — the shop's sale, on its own. */
  readonly goodsMinor: bigint;
  /** `shipments.codAmountMinor` — everything the rider is told to collect. */
  readonly collectAtDoorMinor: bigint;
  /** Who hands over the delivery charge. */
  readonly deliveryPayer: 'SENDER' | 'RECIPIENT';
  readonly chargeLines: readonly LineLike[];
}

export interface ParcelMoney {
  /** The shop's sale. Theirs in full. */
  readonly goodsMinor: bigint;
  /** What carrying it costs, whoever pays it. */
  readonly deliveryChargeMinor: bigint;
  /** The seller's own cut inside that charge. */
  readonly sellerMarginMinor: bigint;
  /** The charge the sender paid across the counter — cash already in the shop's till. */
  readonly paidAtCounterMinor: bigint;
  /** What the rider actually collects: goods, plus the charge when the recipient pays it. */
  readonly collectAtDoorMinor: bigint;
  /** Of what the rider collects, the part that is the delivery charge rather than the sale. */
  readonly deliveryAtDoorMinor: bigint;
}

export function parcelMoney(input: ParcelMoneyInput): ParcelMoney {
  const deliveryCharge = sumTypes(input.chargeLines, CUSTOMER_CHARGE_TYPES);
  const sellerMargin = sumTypes(input.chargeLines, ['SELLER_MARGIN']);
  const senderPaid = input.deliveryPayer === 'SENDER';

  return {
    goodsMinor: input.goodsMinor,
    deliveryChargeMinor: deliveryCharge,
    sellerMarginMinor: sellerMargin,
    paidAtCounterMinor: senderPaid ? deliveryCharge : 0n,
    collectAtDoorMinor: input.collectAtDoorMinor,
    // Not re-derived from the charge lines: what the rider was actually told
    // to collect is the fact, and a parcel booked before a pricing change can
    // legitimately differ from what the same route would quote today.
    deliveryAtDoorMinor: senderPaid
      ? 0n
      : (input.collectAtDoorMinor - input.goodsMinor > 0n ? input.collectAtDoorMinor - input.goodsMinor : 0n),
  };
}
