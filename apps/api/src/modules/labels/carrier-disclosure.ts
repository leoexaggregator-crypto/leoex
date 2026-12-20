/**
 * What a customer may be told about who is carrying their parcel.
 *
 * A seller sells to their customer; LEOEX is who that customer bought the
 * delivery from. Which carrier LEOEX hands the parcel to is a commercial
 * arrangement between LEOEX and the carrier, and naming it on a counter
 * receipt invites the customer to book with them directly next time. So it is
 * off by default and opt-in per carrier (`couriers.discloseToCustomer`, edited
 * from Admin → Network as "Name this carrier to customers").
 *
 * The flag covered the carrier's *name* but not its *service* name, which on a
 * real rate card is carrier-branded too — "DEX Standard" says Daraz Express as
 * plainly as "Daraz Express" does. Both go through here now, so there is one
 * answer rather than one per call site.
 */

/** The platform's own name for a delivery, used whenever the carrier is not disclosed. */
export const NEUTRAL_SERVICE_NAME = 'Standard Delivery';

export interface CarrierFacts {
  readonly courier: { readonly name: string; readonly discloseToCustomer: boolean } | null;
  readonly serviceName: string | null;
}

export interface CustomerCarrierView {
  /** The carrier's name, or null when the customer is not to be told it. */
  readonly courierName: string | null;
  /** Always safe to print: the carrier's service name only when the carrier itself is disclosed. */
  readonly serviceName: string;
}

export function customerCarrierView(facts: CarrierFacts): CustomerCarrierView {
  const disclose = facts.courier?.discloseToCustomer === true;
  return {
    courierName: disclose ? facts.courier!.name : null,
    serviceName: disclose ? facts.serviceName ?? NEUTRAL_SERVICE_NAME : NEUTRAL_SERVICE_NAME,
  };
}
