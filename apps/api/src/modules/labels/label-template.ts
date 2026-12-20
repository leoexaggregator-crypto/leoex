import { format, money, type Money } from '@avc/money';
import { LEOEX_LABEL_LOGO } from './brand-logo.js';
import { escapeXml, toSvg } from './code128.js';
import { qrToSvg } from './qr.js';

/**
 * The shipping label.
 *
 * Rendered server-side as HTML and converted to PDF by headless Chromium, so a
 * label printed from an Android phone, an iPhone and the admin panel are
 * byte-identical. This module produces the HTML; the renderer is injected.
 *
 * The hierarchy is the design brief. The bars carry the *carrier's* waybill —
 * a Daraz Express parcel moves only if a DEX hub scanner reads a DEX number,
 * and a barcode of our own number is one they cannot act on. Our tracking
 * number stays on the label, printed large in the clear, because that is what
 * the seller quotes to support and what the recipient is told to follow; it
 * simply does not need to be the thing that is scanned. Until a carrier issues
 * an AWB the bars fall back to our number, so a label is never unprintable.
 *
 * The COD amount keeps maximum visual weight throughout.
 */

export interface LabelParty {
  readonly name: string;
  readonly phone: string;
  readonly line1: string;
  readonly line2?: string | null;
  readonly city: string;
  readonly district?: string | null;
  readonly postalCode?: string | null;
  readonly country?: string | null;
}

export interface LabelData {
  readonly trackingNumber: string;
  readonly platformName: string;
  /**
   * Overrides the built-in LEOEX mark — for a white-label tenant printing its
   * own brand. Left unset (or null) the label prints the LEOEX wordmark, which
   * is the right default: an unbranded parcel label helps nobody who finds it.
   */
  readonly platformLogoDataUri?: string | null;
  readonly serviceName: string;
  readonly recipient: LabelParty;
  readonly sender: LabelParty;
  /**
   * Who handed the parcel over, when that is someone other than the seller —
   * a shop or agent collecting for a consolidator. Printed under "Return to"
   * so a parcel coming back reaches the person who gave it to us.
   */
  readonly customer?: { readonly name: string; readonly phone: string } | null;
  readonly branchName?: string | null;
  readonly cod: Money | null;
  readonly weightGrams: number;
  readonly pieces: number;
  readonly dimensionsCm?: { l: number; w: number; h: number } | null;
  readonly declaredValue?: Money | null;
  readonly courierName?: string | null;
  readonly externalAwb?: string | null;
  readonly zoneCode?: string | null;
  readonly handlingNotes?: string | null;
  readonly isFragile?: boolean;
  readonly printedAt: Date;
  readonly currencySymbol?: string;
}

export type LabelFormat = 'PDF_4X6' | 'PDF_A4';

const esc = escapeXml;

function formatWeight(grams: number): string {
  return grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : `${grams} g`;
}

function addressBlock(party: LabelParty): string {
  const lines = [
    party.line1,
    party.line2,
    [party.city, party.district].filter(Boolean).join(', '),
    [party.postalCode, party.country].filter(Boolean).join(' '),
  ].filter((l): l is string => Boolean(l && l.trim()));
  return lines.map((l) => `<div>${esc(l)}</div>`).join('');
}

/**
 * What the bars encode: the carrier's waybill, falling back to ours.
 *
 * The hub that has to read this barcode is the carrier's, not ours, so the
 * carrier's number is the only one their scanner can resolve. Before booking
 * there is no AWB and the label is still printable — the seller is not blocked
 * on the carrier — so our tracking number stands in until one arrives.
 */
export function barcodeValueFor(data: LabelData): string {
  return data.externalAwb?.trim() || data.trackingNumber;
}

/**
 * QR payload is the bare number the bars carry, never a URL.
 *
 * The same number in both codes is the whole point: a rider who photographs
 * the QR and a belt scanner that reads the barcode have to end up holding the
 * same string, or the two halves of the label disagree about which parcel this
 * is. So the QR follows the barcode onto the carrier's waybill.
 *
 * A QR carrying a URL breaks when the domain changes, ties every printed label
 * to one hostname, and carries no more information for the hub scanners that
 * actually read it.
 */
export function qrPayloadFor(data: LabelData): string {
  return barcodeValueFor(data);
}

/**
 * Widest the bars may be, in CSS pixels.
 *
 * A 4x6 label is 4in — 384px at the 96dpi Chromium lays the page out on — less
 * 8px of padding and a 1px border on each side, so 366px of usable width. The
 * ceiling is set just under that, and the encoder narrows its modules to suit
 * rather than running off the edge of the paper.
 */
const BARCODE_MAX_WIDTH_PX = 358;

/**
 * Side of the QR, quiet zone included, in CSS pixels.
 *
 * 116px is 1.2in, which a 203 dpi head prints as 245 dots. A waybill like
 * `LK-DM-DEX-031831167` is 19 alphanumeric characters and so a version 1 code:
 * 29 modules across with its quiet zone, landing on exactly 4px — a whole
 * number of CSS pixels per module, which is what keeps every module the same
 * width once Chromium rasterises it. That is over 8 dots each, far above the
 * 3-dot floor where phone cameras start to struggle, and leaves headroom for a
 * carrier whose numbers run longer and push the code to version 2.
 *
 * It is sized against the address beside it, not in isolation: the row is
 * 366px wide, so the "Deliver to" block still keeps 242px — enough for a name
 * at 17px and four address lines without wrapping mid-word.
 */
const QR_SIDE_PX = 116;

export function renderLabelHtml(data: LabelData, labelFormat: LabelFormat = 'PDF_4X6'): string {
  const symbol = data.currencySymbol ?? 'Rs.';
  const barcodeValue = barcodeValueFor(data);
  const barcodeIsCarrier = barcodeValue !== data.trackingNumber;
  const barcode = toSvg(barcodeValue, {
    moduleWidth: 2, height: 58, showText: false, maxWidth: BARCODE_MAX_WIDTH_PX,
  });
  const barcodeCaption = barcodeIsCarrier
    ? `${data.courierName ? `${esc(data.courierName)} ` : ''}waybill`
    : 'Tracking number';
  // Same payload as the bars, by way of qrPayloadFor — the belt scanner and
  // the rider's phone must not be able to disagree about the parcel.
  const qr = qrToSvg(qrPayloadFor(data), {
    errorCorrection: 'M', maxSide: QR_SIDE_PX, ariaLabel: `QR code ${qrPayloadFor(data)}`,
  });

  const codBlock = data.cod && data.cod.minor > 0n
    ? `<div class="cod cod-due">
         <div class="cod-label">Collect on delivery</div>
         <div class="cod-amount">${esc(format(data.cod, symbol))}</div>
       </div>`
    : `<div class="cod cod-prepaid">
         <div class="cod-label">Prepaid</div>
         <div class="cod-amount">DO NOT COLLECT</div>
       </div>`;

  // The AWB is repeated down here only when it is not already the headline
  // number above — printing it twice on a 4in label is noise, not redundancy.
  const carrierStrip = data.courierName
    ? `<div class="carrier">
         <span class="carrier-name">${esc(data.courierName)}</span>
         ${data.externalAwb && !barcodeIsCarrier ? `<span class="carrier-awb">${esc(data.externalAwb)}</span>` : ''}
       </div>`
    : '';

  const flags = [
    data.isFragile ? 'FRAGILE' : null,
    data.handlingNotes ? esc(data.handlingNotes) : null,
  ].filter(Boolean);

  const dims = data.dimensionsCm
    ? `${data.dimensionsCm.l}×${data.dimensionsCm.w}×${data.dimensionsCm.h} cm`
    : '—';

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(data.trackingNumber)}</title>
<style>
  @page { size: ${labelFormat === 'PDF_4X6' ? '4in 6in' : 'A4'}; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Helvetica Neue", Arial, sans-serif; color: #000; background: #fff; }
  .label { width: ${labelFormat === 'PDF_4X6' ? '4in' : '100%'}; height: ${labelFormat === 'PDF_4X6' ? '6in' : 'auto'};
           padding: 8px; display: flex; flex-direction: column; gap: 6px; border: 1px solid #000; }
  .head { display: flex; justify-content: space-between; align-items: center;
          border-bottom: 2px solid #000; padding-bottom: 5px; }
  .brand { font-size: 15px; font-weight: 800; letter-spacing: -0.3px; }
  /* Grayscale is belt and braces: the asset is already one-bit black, and a
     future logo swapped in through platformLogoDataUri still prints as ink. */
  .brand img { height: 26px; vertical-align: middle; filter: grayscale(100%) contrast(140%); }
  .service { font-size: 9px; text-transform: uppercase; letter-spacing: 1.2px; }
  .primary { text-align: center; padding: 6px 0 5px; border-bottom: 2px solid #000; }
  /* The encoder already narrows its modules to fit; max-width is the backstop
     that keeps a barcode inside the paper even if that ceiling is ever wrong. */
  .primary svg { display: block; margin: 0 auto; max-width: 100%; height: auto; }
  /* Whatever the bars encode is printed underneath them, so a hub reading the
     number by eye and a hub reading it by scanner never disagree. It takes the
     large size only when it *is* our number — with a carrier waybill up here,
     the tracking row below stays the biggest number on the label. */
  .barcode-value { font-family: "Courier New", monospace; font-size: 20px; font-weight: 700;
                   letter-spacing: 1.5px; margin-top: 2px; }
  .with-carrier .barcode-value { font-size: 15px; letter-spacing: 1px; }
  .barcode-caption { font-size: 7px; text-transform: uppercase; letter-spacing: 1.2px; color: #333; }
  .tracking-row { display: flex; align-items: baseline; justify-content: center; gap: 6px;
                  border-top: 1px solid #000; margin-top: 4px; padding-top: 3px; }
  /* No text-transform here: this is the brand as it is written, and forcing it
     to upper case would undo any capitalisation the caller chose. */
  .tracking-label { font-size: 10px; font-weight: 700; letter-spacing: 0.2px; }
  .tracking { font-family: "Courier New", monospace; font-size: 20px; font-weight: 700;
              letter-spacing: 1.5px; }
  .row { display: flex; gap: 8px; }
  .party { flex: 1; border: 1px solid #000; padding: 6px; }
  .party.to { flex: 1.6; }
  .party-label { font-size: 8px; text-transform: uppercase; letter-spacing: 1.2px; margin-bottom: 3px; }
  .party-name { font-size: 14px; font-weight: 700; line-height: 1.2; }
  .party.to .party-name { font-size: 17px; }
  .party-phone { font-family: "Courier New", monospace; font-size: 13px; font-weight: 700; margin: 2px 0; }
  .party-addr { font-size: 11px; line-height: 1.35; }
  .party.from { font-size: 9px; }
  .party.from .party-name { font-size: 11px; }
  .party.from .party-addr { font-size: 9px; }
  .cod { border: 3px solid #000; padding: 7px; text-align: center; }
  .cod-label { font-size: 8px; text-transform: uppercase; letter-spacing: 1.4px; }
  .cod-amount { font-size: 24px; font-weight: 800; letter-spacing: -0.5px; }
  .cod-prepaid .cod-amount { font-size: 14px; }
  .parcel { display: flex; gap: 6px; font-size: 9px; }
  .parcel div { flex: 1; border: 1px solid #000; padding: 4px 5px; }
  .parcel b { display: block; font-size: 12px; font-family: "Courier New", monospace; }
  .flags { font-size: 11px; font-weight: 700; letter-spacing: 1px; text-align: center;
           border: 1px dashed #000; padding: 4px; }
  .carrier { margin-top: auto; display: flex; justify-content: space-between; align-items: baseline;
             border-top: 1px solid #000; padding-top: 4px; font-size: 9px; }
  .carrier-name { text-transform: uppercase; letter-spacing: 0.8px; }
  .carrier-awb { font-family: "Courier New", monospace; font-size: 10px; }
  .qr { display: flex; align-items: center; }
  /* No border: the code carries its own four-module quiet zone, and a rule
     drawn hard against that zone is the classic reason a QR will not read. */
  .qr-box { width: ${QR_SIDE_PX}px; height: ${QR_SIDE_PX}px; }
  .qr-box svg { display: block; width: 100%; height: 100%; }
  .foot { font-size: 7px; display: flex; justify-content: space-between; color: #333; }
</style></head>
<body><div class="label">

  <div class="head">
    <div class="brand"><img src="${esc(data.platformLogoDataUri ?? LEOEX_LABEL_LOGO)}"
      alt="${esc(data.platformName)}"></div>
    <div class="service">${esc(data.serviceName)}</div>
  </div>

  <div class="primary${barcodeIsCarrier ? ' with-carrier' : ''}">
    ${barcode}
    <div class="barcode-value">${esc(barcodeValue)}</div>
    <div class="barcode-caption">${barcodeCaption}</div>
    ${barcodeIsCarrier ? `<div class="tracking-row">
      <span class="tracking-label">${esc(data.platformName)}</span>
      <span class="tracking">${esc(data.trackingNumber)}</span>
    </div>` : ''}
  </div>

  <div class="row">
    <div class="party to">
      <div class="party-label">Deliver to</div>
      <div class="party-name">${esc(data.recipient.name)}</div>
      <div class="party-phone">${esc(data.recipient.phone)}</div>
      <div class="party-addr">${addressBlock(data.recipient)}</div>
    </div>
    <div class="qr">
      <div class="qr-box">${qr}</div>
    </div>
  </div>

  ${codBlock}

  <div class="parcel">
    <div>Weight<b>${formatWeight(data.weightGrams)}</b></div>
    <div>Pieces<b>${data.pieces}</b></div>
    <div>Size<b>${esc(dims)}</b></div>
    ${data.zoneCode ? `<div>Zone<b>${esc(data.zoneCode)}</b></div>` : ''}
  </div>

  ${flags.length ? `<div class="flags">${flags.join(' &nbsp;·&nbsp; ')}</div>` : ''}

  <div class="party from">
    <div class="party-label">Return to</div>
    <div class="party-name">${esc(data.sender.name)}${data.branchName ? ` — ${esc(data.branchName)}` : ''}</div>
    <div class="party-addr">${addressBlock(data.sender)}</div>
    ${data.customer ? `<div class="party-addr">Customer: ${esc(data.customer.name)} · ${esc(data.customer.phone)}</div>` : ''}
  </div>

  ${carrierStrip}

  <div class="foot">
    <span>${esc(data.platformName)}</span>
    <span>${data.printedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC</span>
  </div>

</div></body></html>`;
}

/** The pickup manifest handed to a rider for signature. */
export interface ManifestRow {
  readonly trackingNumber: string;
  readonly recipientName: string;
  readonly city: string;
  readonly cod: Money | null;
  readonly weightGrams: number;
}

export function renderManifestHtml(input: {
  readonly platformName: string;
  readonly branchName: string;
  readonly courierName: string;
  readonly windowFrom: Date;
  readonly windowTo: Date;
  readonly rows: readonly ManifestRow[];
  readonly currencySymbol?: string;
}): string {
  const symbol = input.currencySymbol ?? 'Rs.';
  const currency = input.rows.find((r) => r.cod)?.cod?.currency ?? 'LKR';
  const totalCod = input.rows.reduce((acc, r) => acc + (r.cod?.minor ?? 0n), 0n);
  const totalWeight = input.rows.reduce((acc, r) => acc + r.weightGrams, 0);

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Pickup manifest</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: "Helvetica Neue", Arial, sans-serif; font-size: 11px; color: #000; }
  h1 { font-size: 17px; margin: 0 0 3px; }
  .meta { display: flex; gap: 22px; font-size: 10px; margin-bottom: 12px; color: #333; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 5px 7px; text-align: left; }
  th { background: #eee; font-size: 9px; text-transform: uppercase; letter-spacing: 0.8px; }
  td.n { font-family: "Courier New", monospace; text-align: right; }
  td.tn { font-family: "Courier New", monospace; font-weight: 700; }
  tfoot td { font-weight: 700; background: #f4f4f4; }
  .sign { margin-top: 26px; display: flex; gap: 40px; }
  .sign div { flex: 1; border-top: 1px solid #000; padding-top: 5px; font-size: 9px; }
</style></head>
<body>
  <h1>Pickup manifest — ${esc(input.platformName)}</h1>
  <div class="meta">
    <span>Branch: <b>${esc(input.branchName)}</b></span>
    <span>Carrier: <b>${esc(input.courierName)}</b></span>
    <span>Window: <b>${input.windowFrom.toISOString().slice(0, 16).replace('T', ' ')} – ${input.windowTo.toISOString().slice(11, 16)}</b></span>
    <span>Parcels: <b>${input.rows.length}</b></span>
  </div>
  <table>
    <thead><tr><th>#</th><th>Tracking number</th><th>Recipient</th><th>City</th><th>Weight</th><th>COD</th></tr></thead>
    <tbody>
      ${input.rows.map((r, i) => `<tr>
        <td class="n">${i + 1}</td>
        <td class="tn">${esc(r.trackingNumber)}</td>
        <td>${esc(r.recipientName)}</td>
        <td>${esc(r.city)}</td>
        <td class="n">${formatWeight(r.weightGrams)}</td>
        <td class="n">${r.cod && r.cod.minor > 0n ? esc(format(r.cod, symbol)) : '—'}</td>
      </tr>`).join('')}
    </tbody>
    <tfoot><tr>
      <td colspan="4">Total</td>
      <td class="n">${formatWeight(totalWeight)}</td>
      <td class="n">${esc(format(money(totalCod, currency), symbol))}</td>
    </tr></tfoot>
  </table>
  <div class="sign">
    <div>Handed over by (branch)</div>
    <div>Collected by (rider name &amp; signature)</div>
    <div>Date &amp; time</div>
  </div>
</body></html>`;
}
