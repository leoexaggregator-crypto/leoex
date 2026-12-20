import type { Statement, StatementLine } from './settlement-builder.js';

/**
 * A statement, arranged the way a person reads one.
 *
 * `buildStatement` produces a flat list of lines because that is what a
 * settlement *is* — one row per amount, so every figure traces to a parcel and
 * a reason. It is not how anybody checks a payout. A shop asked "why is this
 * Rs 8,425?" wants one row per parcel with the money on it broken out, and a
 * straight answer about the parcels that are missing.
 *
 * So this regroups: the same numbers, one line per parcel, plus the held-back
 * ones summarised by *why* rather than listed one by one. Pure, and derived
 * from the statement rather than re-queried, so a detail view can never show a
 * different total from the statement it is detailing.
 */

export interface PayoutParcel {
  tracking_number: string;
  delivered_at: Date | null;
  /**
   * The shop's own sale. Their money in full — the platform takes nothing
   * out of it.
   */
  goods_minor: string;
  /**
   * The delivery charge collected at the door, when the recipient is the one
   * paying it. Zero when the sender already paid at the counter.
   *
   * Kept apart from the sale even though the rider takes both in one handful:
   * they are different money, and showing the total as "COD" and then
   * deducting the charge from it reads as though delivery comes out of the
   * shop's sale.
   */
  delivery_at_door_minor: string;
  /** Goods + delivery at the door — what the rider actually handed in. */
  cod_collected_minor: string;
  seller_margin_minor: string;
  delivery_charge_minor: string;
  cod_fee_minor: string;
  return_fee_minor: string;
  /** What this parcel contributes to the payout, after its own deductions. */
  net_minor: string;
}

export interface PayoutDetail {
  currency: string;
  period_from: Date;
  period_to: Date;
  totals: {
    gross_minor: string;
    deductions_minor: string;
    adjustments_minor: string;
    carry_forward_in_minor: string;
    net_minor: string;
    carry_forward_out_minor: string;
    parcels: number;
  };
  parcels: PayoutParcel[];
  adjustments: { type: string; description: string; amount_minor: string }[];
  /** Parcels left out, and why. The first question a small payout produces. */
  held: { tracking_number: string; reason: string }[];
  /** The same, counted by reason — the shape that is actually readable. */
  held_summary: { reason: string; count: number }[];
}

const CREDIT_TYPES = ['COD_COLLECTED', 'SELLER_MARGIN'];

export function payoutDetail(
  statement: Statement,
  deliveredAt: ReadonlyMap<string, Date | null> = new Map(),
  /** The shop's sale per parcel, so the sale and the delivery charge stay apart. */
  goods: ReadonlyMap<string, bigint> = new Map(),
): PayoutDetail {
  const byParcel = new Map<string, {
    cod: bigint; margin: bigint; delivery: bigint; codFee: bigint; returnFee: bigint;
  }>();
  const adjustments: PayoutDetail['adjustments'] = [];

  const bucket = (tn: string) => {
    let hit = byParcel.get(tn);
    if (!hit) { hit = { cod: 0n, margin: 0n, delivery: 0n, codFee: 0n, returnFee: 0n }; byParcel.set(tn, hit); }
    return hit;
  };

  for (const line of statement.lines as readonly StatementLine[]) {
    if (line.trackingNumber == null) {
      adjustments.push({ type: line.type, description: line.description, amount_minor: line.amount.minor.toString() });
      continue;
    }
    const b = bucket(line.trackingNumber);
    switch (line.type) {
      case 'COD_COLLECTED': b.cod += line.amount.minor; break;
      case 'SELLER_MARGIN': b.margin += line.amount.minor; break;
      case 'DELIVERY_CHARGE': b.delivery += line.amount.minor; break;
      case 'COD_FEE': b.codFee += line.amount.minor; break;
      case 'RETURN_FEE': b.returnFee += line.amount.minor; break;
      // A type this file has not been taught yet is still money, so it counts
      // toward the parcel's net on the right side rather than being dropped.
      default:
        if (CREDIT_TYPES.includes(line.type)) b.cod += line.amount.minor;
        else b.delivery += line.amount.minor;
    }
  }

  const parcels: PayoutParcel[] = [...byParcel.entries()]
    .map(([tracking_number, b]) => {
      // What the rider handed in, split back into the two things it is. The
      // delivery half is whatever the collection exceeded the sale by; on a
      // sender-paid parcel that is nothing, because the rider only took goods.
      const goodsMinor = goods.get(tracking_number) ?? 0n;
      const atDoor = b.cod - goodsMinor > 0n ? b.cod - goodsMinor : 0n;
      return {
      tracking_number,
      delivered_at: deliveredAt.get(tracking_number) ?? null,
      goods_minor: (b.cod < goodsMinor ? b.cod : goodsMinor).toString(),
      delivery_at_door_minor: atDoor.toString(),
      cod_collected_minor: b.cod.toString(),
      seller_margin_minor: b.margin.toString(),
      delivery_charge_minor: b.delivery.toString(),
      cod_fee_minor: b.codFee.toString(),
      return_fee_minor: b.returnFee.toString(),
      net_minor: (b.cod + b.margin - b.delivery - b.codFee - b.returnFee).toString(),
      };
    })
    // Biggest contribution first: the parcels that explain most of the total.
    .sort((a, b) => (BigInt(b.net_minor) > BigInt(a.net_minor) ? 1 : BigInt(b.net_minor) < BigInt(a.net_minor) ? -1 : 0));

  const counts = new Map<string, number>();
  for (const h of statement.excluded) counts.set(h.reason, (counts.get(h.reason) ?? 0) + 1);

  return {
    currency: statement.currency,
    period_from: statement.periodFrom,
    period_to: statement.periodTo,
    totals: {
      gross_minor: statement.gross.minor.toString(),
      deductions_minor: statement.deductions.minor.toString(),
      adjustments_minor: statement.adjustments.minor.toString(),
      carry_forward_in_minor: statement.carryForwardIn.minor.toString(),
      net_minor: statement.net.minor.toString(),
      carry_forward_out_minor: statement.carryForwardOut.minor.toString(),
      parcels: statement.shipmentCount,
    },
    parcels,
    adjustments,
    held: statement.excluded.map((h) => ({ tracking_number: h.trackingNumber, reason: h.reason })),
    held_summary: [...counts.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
  };
}
