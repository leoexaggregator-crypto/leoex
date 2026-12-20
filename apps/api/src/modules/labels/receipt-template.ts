import { format, type Money } from '@avc/money';
import { escapeXml, toSvg } from './code128.js';

/**
 * The counter receipt.
 *
 * A shipping label goes on the parcel; this goes in the customer's hand. It is
 * the only piece of paper that proves what they handed over, what they were
 * charged and what the person at the other end will be asked to pay — which is
 * the document a walk-in customer actually argues from later.
 *
 * Sized for an 80 mm thermal roll, because that is what sits on a shop
 * counter, and it prints acceptably on A4 as well: the width is capped rather
 * than fixed, so a browser print from the admin panel is not a wall of
 * stretched text. There is no page-break logic — a receipt is one continuous
 * strip.
 */

export interface ReceiptCharge {
  readonly label: string;
  readonly amount: Money;
  /** Rendered muted and smaller — a component of a total, not a total. */
  readonly isDetail?: boolean;
}

export interface ReceiptData {
  readonly trackingNumber: string;
  readonly companyName: string;
  readonly companyPhone?: string | null;
  /** The shop that took the parcel in. */
  readonly branchName?: string | null;
  readonly branchAddress?: string | null;
  readonly sellerName: string;
  /** Who handed the parcel over and is holding this receipt. */
  readonly sender: { readonly name: string; readonly phone: string } | null;
  readonly recipient: {
    readonly name: string;
    readonly phone: string;
    readonly address: string;
  };
  readonly serviceName: string;
  readonly courierName?: string | null;
  readonly weightGrams: number;
  readonly pieces: number;
  readonly dimensionsCm?: { readonly l: number; readonly w: number; readonly h: number } | null;
  readonly isFragile?: boolean;
  readonly declaredValue?: Money | null;
  readonly charges: readonly ReceiptCharge[];
  /** What the person at the counter pays now. Zero is printed, not hidden. */
  readonly dueNow: Money;
  /** What the rider collects at the door, goods and delivery together. */
  readonly collectOnDelivery: Money | null;
  /**
   * Set when the delivery charge is inside `collectOnDelivery` rather than
   * paid at the counter. The receipt has to say which, or the customer reads
   * the delivery charge as a second bill.
   */
  readonly deliveryPaidByRecipient: boolean;
  readonly notes?: string | null;
  readonly issuedAt: Date;
  readonly issuedBy?: string | null;
  readonly trackUrl: string;
  readonly currencySymbol?: string;
  /** Printed under the totals. Falls back to a plain sentence when unset. */
  readonly footerNote?: string | null;
  /** A reprint is marked as one, so two pieces of paper cannot be presented as two parcels. */
  readonly reprint?: boolean;
  /**
   * The e-bill: the same receipt as a page of its own, opened from a text
   * message. It has no opener to wire its buttons and runs no script, so it
   * carries no buttons — the phone's own menu prints or saves it.
   */
  readonly ebill?: boolean;
  /**
   * The parcel as it was handed over, photographed open at the counter.
   * What settles "that is not what I sent" — for the customer and the shop.
   */
  readonly photos?: readonly { readonly src: string; readonly takenAt?: Date | null }[];
}

const esc = escapeXml;

function formatWeight(grams: number): string {
  return grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : `${grams} g`;
}

/** `2026-09-05 14:32` in Sri Lanka time, which is the only time the counter cares about. */
function stamp(at: Date): string {
  const local = new Date(at.getTime() + 5.5 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${local.getUTCFullYear()}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())} ${p(local.getUTCHours())}:${p(local.getUTCMinutes())}`;
}

const EBILL_FOOTER = 'Keep this bill. Claims for a lost or damaged parcel need the tracking number on it, and are limited to the declared value.';

const DEFAULT_FOOTER = 'Keep this receipt. Claims for a lost or damaged parcel need the tracking number on it, and are limited to the declared value.';

function row(label: string, value: string, opts: { strong?: boolean; detail?: boolean } = {}): string {
  return `<div class="row${opts.strong ? ' strong' : ''}${opts.detail ? ' detail' : ''}"><span>${esc(label)}</span><span class="amt">${esc(value)}</span></div>`;
}

export function renderReceiptHtml(data: ReceiptData): string {
  const symbol = data.currencySymbol ?? 'Rs.';
  const barcode = toSvg(data.trackingNumber, { moduleWidth: 2, height: 44, showText: false });

  const parcelBits = [
    formatWeight(data.weightGrams),
    data.pieces > 1 ? `${data.pieces} pieces` : null,
    data.dimensionsCm ? `${data.dimensionsCm.l}×${data.dimensionsCm.w}×${data.dimensionsCm.h} cm` : null,
    data.isFragile ? 'FRAGILE' : null,
  ].filter(Boolean).join(' · ');

  const chargeRows = data.charges
    .map((c) => row(c.label, format(c.amount, symbol), { detail: c.isDetail }))
    .join('');

  const collectBlock = data.collectOnDelivery && data.collectOnDelivery.minor > 0n
    ? `<div class="collect">
         <div class="collect-label">Rider collects at the door</div>
         <div class="collect-amount">${esc(format(data.collectOnDelivery, symbol))}</div>
         ${data.deliveryPaidByRecipient ? '<div class="collect-note">Goods and delivery charge together</div>' : '<div class="collect-note">Goods only — delivery is already paid</div>'}
       </div>`
    : '';

  const photos = data.photos ?? [];
  const photoBlock = photos.length
    ? `<hr />
    <h2>Parcel ${photos.length > 1 ? 'photos' : 'photo'}</h2>
    <div class="photos">
      ${photos.map((p, i) => `<figure><img src="${esc(p.src)}" alt="Parcel photo ${i + 1}" />${p.takenAt ? `<figcaption>${esc(stamp(p.takenAt))}</figcaption>` : ''}</figure>`).join('')}
    </div>
    <div class="photo-note">Taken when the parcel was handed over.</div>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${data.ebill ? '<meta name="robots" content="noindex, nofollow" />\n<meta name="referrer" content="no-referrer" />' : ''}
<title>${data.ebill ? 'E-bill' : 'Receipt'} ${esc(data.trackingNumber)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #f4f4f5; }
  body {
    font: 12px/1.45 ui-monospace, "SF Mono", "Roboto Mono", Menlo, Consolas, monospace;
    color: #000;
    -webkit-font-smoothing: antialiased;
  }
  .receipt {
    width: 80mm; max-width: 100%; margin: 12px auto; padding: 6mm 5mm 7mm;
    background: #fff;
  }
  .head { text-align: center; }
  .company { font-size: 17px; font-weight: 700; letter-spacing: .06em; }
  .branch { font-size: 11px; margin-top: 2px; }
  .muted { color: #444; }
  .reprint {
    margin: 6px 0 0; padding: 2px 0; border: 1px dashed #000;
    font-size: 10px; font-weight: 700; letter-spacing: .12em; text-align: center;
  }
  hr { border: 0; border-top: 1px dashed #000; margin: 8px 0; }
  .barcode { text-align: center; margin: 6px 0 2px; }
  .barcode svg { width: 100%; height: auto; }
  .tn { text-align: center; font-size: 15px; font-weight: 700; letter-spacing: .1em; }
  .meta { display: flex; justify-content: space-between; font-size: 10.5px; margin-top: 4px; }
  h2 {
    font-size: 10px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase;
    margin: 9px 0 3px; color: #000;
  }
  .party { font-size: 11.5px; }
  .party .name { font-weight: 700; }
  .row { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; padding: 1px 0; }
  .row .amt { white-space: nowrap; }
  .row.detail { font-size: 10.5px; color: #444; padding-left: 8px; }
  .row.strong { font-size: 14px; font-weight: 700; padding-top: 4px; }
  .collect { border: 2px solid #000; padding: 5px 6px; margin-top: 8px; text-align: center; }
  .collect-label { font-size: 9.5px; letter-spacing: .12em; text-transform: uppercase; }
  .collect-amount { font-size: 21px; font-weight: 700; line-height: 1.15; }
  .collect-note { font-size: 9.5px; }
  .notes { font-size: 10.5px; margin-top: 6px; word-break: break-word; }
  .foot { font-size: 9.5px; margin-top: 9px; text-align: center; }
  .track { font-size: 10.5px; text-align: center; margin-top: 5px; word-break: break-all; }
  .track a { color: inherit; }
  .doc {
    margin: 6px 0 0; padding: 2px 0; border-top: 1px solid #000; border-bottom: 1px solid #000;
    font-size: 10px; font-weight: 700; letter-spacing: .2em; text-align: center;
  }
  .photos figure { margin: 6px 0 0; }
  .photos img { display: block; width: 100%; height: auto; border: 1px solid #000; }
  .photos figcaption { font-size: 9.5px; color: #444; text-align: right; margin-top: 1px; }
  .photo-note { font-size: 9.5px; color: #444; margin-top: 4px; text-align: center; }
  .ebill .receipt { width: 96mm; }
  .actions { width: 80mm; max-width: 100%; margin: 0 auto 20px; display: flex; gap: 8px; }
  .actions button {
    flex: 1; padding: 11px 8px; font: inherit; font-weight: 700; cursor: pointer;
    border: 1px solid #111; border-radius: 8px; background: #111; color: #fff;
  }
  .actions button.ghost { background: #fff; color: #111; }
  @media print {
    html, body { background: #fff; }
    .receipt { width: auto; margin: 0; padding: 0 2mm; }
    .actions { display: none; }
    @page { margin: 4mm; }
  }
</style></head>
<body${data.ebill ? ' class="ebill"' : ''}>
  <div class="receipt">
    <div class="head">
      <div class="company">${esc(data.companyName)}</div>
      ${data.branchName ? `<div class="branch">${esc(data.branchName)}</div>` : ''}
      ${data.branchAddress ? `<div class="branch muted">${esc(data.branchAddress)}</div>` : ''}
      ${data.companyPhone ? `<div class="branch muted">${esc(data.companyPhone)}</div>` : ''}
      ${data.reprint ? '<div class="reprint">REPRINT — NOT A SECOND PARCEL</div>' : ''}
      ${data.ebill ? '<div class="doc">E-BILL</div>' : ''}
    </div>

    <div class="barcode">${barcode}</div>
    <div class="tn">${esc(data.trackingNumber)}</div>
    <div class="meta"><span>${esc(stamp(data.issuedAt))}</span><span>${esc(data.issuedBy ? `By ${data.issuedBy}` : data.sellerName)}</span></div>

    <hr />
    <h2>Sender</h2>
    <div class="party">
      <div class="name">${esc(data.sender?.name ?? data.sellerName)}</div>
      ${data.sender?.phone ? `<div>${esc(data.sender.phone)}</div>` : ''}
    </div>

    <h2>Deliver to</h2>
    <div class="party">
      <div class="name">${esc(data.recipient.name)}</div>
      <div>${esc(data.recipient.phone)}</div>
      <div>${esc(data.recipient.address)}</div>
    </div>

    <h2>Parcel</h2>
    <div class="party">
      <div>${esc(parcelBits)}</div>
      <div class="muted">${esc([data.serviceName, data.courierName].filter(Boolean).join(' · '))}</div>
      ${data.declaredValue && data.declaredValue.minor > 0n ? `<div class="muted">Declared value ${esc(format(data.declaredValue, symbol))}</div>` : ''}
    </div>

    <hr />
    <h2>Charges</h2>
    ${chargeRows}
    ${row(data.deliveryPaidByRecipient ? 'Paid at counter' : 'Total payable now', format(data.dueNow, symbol), { strong: true })}
    ${data.deliveryPaidByRecipient ? '<div class="row detail"><span>Delivery is collected from the recipient</span><span class="amt"></span></div>' : ''}
    ${collectBlock}

    ${data.notes ? `<div class="notes"><strong>Note:</strong> ${esc(data.notes)}</div>` : ''}
    ${photoBlock}

    <hr />
    <div class="track">Track: ${data.ebill ? `<a href="${esc(data.trackUrl)}">${esc(data.trackUrl)}</a>` : esc(data.trackUrl)}</div>
    <div class="foot">${esc(data.footerNote ?? (data.ebill ? EBILL_FOOTER : DEFAULT_FOOTER))}</div>
  </div>
${data.ebill ? '' : ACTIONS}</body></html>`;
}

const ACTIONS = `

  <!-- Buttons are wired by the opener, never from in here: this document is
       written into a blank tab, which inherits the opener's CSP, and the site
       runs script-src 'self' with no unsafe-inline. An inline handler is
       dropped silently, so the buttons would render and do nothing. See
       openPrintable (web) and printWindow (seller app). -->
  <div class="actions">
    <button type="button" data-act="print">Print receipt</button>
    <button type="button" class="ghost" data-act="close">Close</button>
  </div>
`;

/**
 * A recipient name as it may appear in a text sent under the LEOEX sender ID.
 * The shop typed it, so it is cut short and anything that reads as a link or
 * a web address is dropped — otherwise a booking is a way to send
 * "your account is suspended, pay at …" to any number as LEOEX.
 */
export function smsSafeName(name: string): string {
  const cleaned = (name ?? '')
    .split(/\s+/)
    // Any word with "://", a leading "www." or a dotted domain ending (x.com, evil.lk/pay) goes.
    .filter((w) => !/:\/\/|^www\.|[\p{L}\d-]+\.[a-z]{2,}(?:[/?#]|$)/iu.test(w.replace(/[^\p{L}\d/]+$/u, '').replace(/^[^\p{L}\d]+/u, '')))
    .join(' ')
    .slice(0, 40)
    .trim();
  return cleaned || 'your customer';
}

/**
 * The one-SMS version of the same receipt.
 *
 * Kept under two segments for a Latin-alphabet message: a receipt that costs
 * three SMS per booking is a receipt the shop switches off.
 */
export function receiptSmsText(data: {
  companyName: string;
  trackingNumber: string;
  recipientName: string;
  dueNow: Money;
  collectOnDelivery: Money | null;
  trackUrl: string;
  /** When set, the message links to the e-bill, which links on to tracking. */
  billUrl?: string | null;
  currencySymbol?: string;
}): string {
  const symbol = data.currencySymbol ?? 'Rs.';
  const parts = [
    `${data.companyName}: Parcel to ${smsSafeName(data.recipientName)} accepted.`,
    `Tracking ${data.trackingNumber}.`,
    data.dueNow.minor > 0n ? `Paid ${format(data.dueNow, symbol)}.` : null,
    data.collectOnDelivery && data.collectOnDelivery.minor > 0n ? `To collect ${format(data.collectOnDelivery, symbol)}.` : null,
    data.billUrl ? `Bill: ${data.billUrl}` : data.trackUrl,
  ].filter(Boolean);
  return parts.join(' ');
}
