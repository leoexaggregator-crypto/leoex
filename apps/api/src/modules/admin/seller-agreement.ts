import { LEOEX_LABEL_LOGO } from '../labels/brand-logo.js';
import type { SellerRates } from '../seller/seller-rates.service.js';

/**
 * The seller service agreement, rendered as a printable document.
 *
 * Everything commercial in it is read from the seller's own record and priced
 * by the pricing engine, not typed in: the schedule of charges a shop signs is
 * the schedule their bookings are actually quoted at. A contract typed into a
 * word processor drifts from the system the week after it is signed.
 *
 * HTML, not PDF, for the same reason labels, receipts and statements are HTML:
 * the browser's own print dialog produces the PDF, and the document is opened
 * by `openPrintable`, which writes it into a blank tab that inherits this
 * site's CSP. So: no inline script, no `on*` attributes — the Print and Close
 * buttons are marked `data-act` and wired from the opener.
 */

export interface AgreementPlatform {
  name: string; address: string; email: string; phone: string; website: string; regNo: string | null;
}

export interface AgreementSeller {
  id: number;
  businessName: string; ownerName: string;
  phone: string; email: string | null;
  registrationNo: string | null; nic: string | null;
  status: string; currency: string;
  codMode: string; settlementCycle: string; settlementDay: number | null; settlementHoldDays: number;
  riskLimitMinor: bigint; creditLimitMinor: bigint;
  approvedAt: Date | null;
  branches: { name: string; code: string | null; phone: string | null; address: string | null }[];
  bank: { bankName: string; branchName: string | null; holderName: string; last4: string; verified: boolean } | null;
}

/** Operating rules that live in system settings, quoted so the contract cannot drift from the platform. */
export interface AgreementPolicy {
  maxAttempts: number;
  returnFeePercentBp: number;
  outboundLegBilling: string;
  returnDecisionWindowHours: number;
  codToleranceMinor: bigint;
}

export interface AgreementInput {
  ref: string;
  printedAt: Date;
  effectiveFrom: Date;
  platform: AgreementPlatform;
  seller: AgreementSeller;
  rates: SellerRates | null;
  /** Why the schedule of charges is blank, when it is. */
  ratesNote: string | null;
  policy: AgreementPolicy;
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const fmt = (minor: bigint | string | null | undefined, ccy: string): string => {
  if (minor == null) return '—';
  const v = typeof minor === 'string' ? BigInt(minor) : minor;
  const neg = v < 0n; const abs = neg ? -v : v;
  const s = (Number(abs) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${neg ? '−' : ''}${ccy} ${s}`;
};

const day = (d: Date | null) => d
  ? d.toLocaleDateString('en-LK', { year: 'numeric', month: 'long', day: 'numeric' })
  : '—';

const grams = (g: number) => g >= 1000 ? `${(g / 1000).toLocaleString('en-LK', { maximumFractionDigits: 2 })} kg` : `${g} g`;

const CYCLE: Record<string, string> = {
  DAILY: 'daily', WEEKLY: 'weekly', BIWEEKLY: 'every two weeks', MONTHLY: 'monthly',
  ON_DEMAND: 'on request', THRESHOLD: 'once the balance passes the agreed threshold',
};

/** Capitalises a clause fragment so it can stand as its own sentence. */
const sentence = (t: string) => t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}.` : '';

const COD_MODE: Record<string, string> = {
  COD_INCLUSIVE: 'the recipient pays the delivery charge together with the value of the goods',
  SELLER_PAID: 'the Seller pays the delivery charge; the recipient pays only for the goods',
};

/**
 * A fee rule in a sentence, with the worked example the rule itself produced.
 *
 * A flat fee gets no example: "LKR 300.00 per parcel. On LKR 5,000.00, the fee
 * is LKR 300.00" tells the reader nothing the first half did not.
 */
function feeSentence(fee: SellerRates['cod_fee'], ccy: string, basis: string): string {
  if (!fee) return 'Not applicable.';
  const pct = (fee.percent_bp / 100).toLocaleString('en-LK', { maximumFractionDigits: 2 });
  const bounds = [
    fee.min_minor && BigInt(fee.min_minor) > 0n ? `minimum ${fmt(fee.min_minor, ccy)}` : null,
    fee.max_minor && BigInt(fee.max_minor) > 0n ? `maximum ${fmt(fee.max_minor, ccy)}` : null,
  ].filter(Boolean).join(', ');
  let base: string;
  switch (fee.mode) {
    case 'FLAT': base = `${fmt(fee.flat_minor, ccy)} per parcel`; break;
    case 'PERCENT': base = `${pct}% of ${basis}`; break;
    case 'HYBRID': base = `the higher of ${fmt(fee.flat_minor, ccy)} and ${pct}% of ${basis}`; break;
    case 'SLAB': base = `charged on a published slab scale by ${basis}`; break;
    default: base = `${pct}% of ${basis}`;
  }
  const example = fee.mode === 'FLAT'
    ? ''
    : ` Worked example: on ${fmt(fee.example_on_minor, ccy)}, the fee is ${fmt(fee.example_fee_minor, ccy)}.`;
  return `${base}${bounds ? ` (${bounds})` : ''}.${example}`;
}

/** A fee rule in a few words, for the summary strip; the schedule carries the full sentence. */
function feeShort(fee: SellerRates['cod_fee'], ccy: string): string {
  if (!fee) return 'None';
  const pct = `${(fee.percent_bp / 100).toLocaleString('en-LK', { maximumFractionDigits: 2 })}%`;
  const min = fee.min_minor && BigInt(fee.min_minor) > 0n ? ` (min ${fmt(fee.min_minor, ccy)})` : '';
  switch (fee.mode) {
    case 'FLAT': return `${fmt(fee.flat_minor, ccy)} per parcel`;
    case 'HYBRID': return `${fmt(fee.flat_minor, ccy)} or ${pct}, whichever is higher`;
    case 'SLAB': return 'Slab scale';
    default: return `${pct}${min}`;
  }
}

/** Money without the currency code, for grids whose caption already names it. */
const amount = (minor: string) => fmt(minor, '').trim();

/** The zone × weight grid, one table per carrier service the Seller can book. */
function rateTables(rates: SellerRates): string {
  const ccy = rates.currency;
  const tables = rates.cards.map((card) => {
    const head = rates.zones.map((z) => `<th class="num">${esc(z.name)}<div class="sub">${esc(z.code)}</div></th>`).join('');
    const body = rates.slabs.map((slab) => {
      const cells = rates.zones.map((z) => {
        const cell = card.cells.find((c) => c.zone_id === z.id && c.weight_slab_id === slab.id);
        return `<td class="num">${cell?.customer_charge_minor ? amount(cell.customer_charge_minor) : '<span class="muted">—</span>'}</td>`;
      }).join('');
      return `<tr><th class="rowhead">${esc(slab.label)}</th>${cells}</tr>`;
    }).join('');
    return `<div class="card-head"><b>${esc(card.courier)}</b> · ${esc(card.service)}<span class="ccy">Per parcel, ${esc(ccy)}</span></div>
<table class="grid"><thead><tr><th>Weight</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }).join('');

  const intl = rates.international.map((card) => {
    const head = rates.slabs.map((s) => `<th class="num">${esc(s.label)}</th>`).join('');
    const body = card.countries.map((c) => {
      const cells = rates.slabs.map((s) => {
        const cell = card.cells.find((x) => x.country_id === c.id && x.weight_slab_id === s.id);
        return `<td class="num">${cell?.customer_charge_minor ? amount(cell.customer_charge_minor) : '<span class="muted">—</span>'}</td>`;
      }).join('');
      return `<tr><th class="rowhead">${esc(c.name)} <span class="sub">${esc(c.iso2)}</span></th>${cells}</tr>`;
    }).join('');
    return `<div class="card-head"><b>${esc(card.courier)}</b> · ${esc(card.service)} <span class="tag">International</span><span class="ccy">Per parcel, ${esc(ccy)}</span></div>
<table class="grid"><thead><tr><th>Destination</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }).join('');

  const zoneKey = rates.zones.map((z) => `<li><b>${esc(z.code)}</b> ${esc(z.name)} <span>${z.cities.toLocaleString('en-LK')} cities</span></li>`).join('');
  return `${tables}${intl}
<ul class="key">${zoneKey}</ul>
<p class="note">${esc(rates.note)}</p>`;
}

/** The cheapest domestic charge on the card, for "delivery from" in the summary. */
function lowestCharge(rates: SellerRates): string | null {
  let low: bigint | null = null;
  for (const card of rates.cards) {
    for (const c of card.cells) {
      if (!c.customer_charge_minor) continue;
      const v = BigInt(c.customer_charge_minor);
      if (v > 0n && (low == null || v < low)) low = v;
    }
  }
  return low == null ? null : fmt(low, rates.currency);
}

/** Only what a CSS string in a page margin box can carry safely. */
const cssText = (t: string) => t.replace(/[^A-Za-z0-9 ._\-]/g, '');

export function agreementHtml(d: AgreementInput): string {
  const s = d.seller;
  const ccy = s.currency;
  const p = d.platform;

  const branches = s.branches.length
    ? s.branches.map((b) => `<tr><td>${esc(b.name)}${b.code ? `<div class="sub">${esc(b.code)}</div>` : ''}</td>
        <td>${esc(b.address ?? '—')}</td><td class="mono">${esc(b.phone ?? '—')}</td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">No pickup location has been registered yet.</td></tr>';

  const bank = s.bank
    ? `${esc(s.bank.bankName)}${s.bank.branchName ? ` — ${esc(s.bank.branchName)}` : ''}, account ending ${esc(s.bank.last4)}, held by ${esc(s.bank.holderName)}${s.bank.verified ? '' : ' (pending verification)'}`
    : 'No bank account has been registered. Settlement cannot be paid until one is provided.';

  const settlement = `Settlements run ${esc(CYCLE[s.settlementCycle] ?? s.settlementCycle.toLowerCase())}`
    + (s.settlementDay != null ? ` on day ${s.settlementDay}` : '')
    + `, covering parcels delivered at least ${s.settlementHoldDays} day${s.settlementHoldDays === 1 ? '' : 's'} earlier.`;

  const clauses: [string, string][] = [
    ['Appointment and scope', `${esc(p.name)} ("the Platform") accepts parcels handed over by ${esc(s.businessName)} ("the Seller") and arranges their carriage and delivery through its network of licensed carrier partners. The Platform books, labels, tracks and settles each parcel; the carriage itself is performed by the carrier selected for that parcel. This Agreement covers every parcel booked under the Seller's account from the effective date until it is terminated.`],
    ['Charges', `The Seller is charged the delivery charge set out in Schedule B for each parcel, determined by destination zone and chargeable weight, together with the charges in Schedule C where they apply. Chargeable weight is the greater of actual and volumetric weight as measured at the point of handover. Parcels above the highest weight slab are charged pro rata per additional kilogram.`],
    ['Revision of charges', `Charges may be revised by the Platform on fourteen (14) days' written notice, which includes notice given in the Seller's account on the platform. A revision applies only to parcels booked after it takes effect. Rates quoted at the time of booking are the rates invoiced for that parcel.`],
    ['Cash on delivery', `Where a parcel is booked with cash on delivery, the carrier collects the stated amount from the recipient on the Seller's behalf. ${esc(sentence(COD_MODE[s.codMode] ?? ''))} Collected cash is held by the Platform on trust for the Seller, less the charges due under this Agreement, and is remitted under clause 5. A collection differing from the booked amount by no more than ${fmt(d.policy.codToleranceMinor, ccy)} is treated as collected in full; anything beyond that is investigated before it is settled.`],
    ['Settlement', `${esc(settlement)} Amounts are paid to the bank account named in Schedule C, which the Seller warrants is its own. The Platform may withhold from any settlement amounts the Seller owes it, disputed collections, and amounts subject to an open investigation. A statement of account is available to the Seller at all times in its account and is the record of what has been settled.`],
    ['Credit and exposure limits', `The Platform may carry unsettled cash on delivery for the Seller up to ${s.riskLimitMinor > 0n ? fmt(s.riskLimitMinor, ccy) : 'the limit notified to the Seller from time to time'}${s.creditLimitMinor > 0n ? `, and may suspend new bookings while the Seller owes the Platform more than ${fmt(s.creditLimitMinor, ccy)}` : ''}. These limits are set by the Platform on the information the Seller provides and may be reviewed at any time.`],
    ['Packaging and description', `The Seller packs each parcel so that it withstands normal handling in a parcel network, and describes its contents and value truthfully at booking. The Seller is responsible for loss or damage caused by inadequate packaging or by a description that is wrong or incomplete.`],
    ['Prohibited and restricted goods', `The Seller shall not hand over cash, negotiable instruments, precious metals or stones, live animals, human remains, firearms, ammunition, explosives, narcotics, or any item whose carriage is prohibited by Sri Lankan law or by the selected carrier. The Platform may open, hold, return or hand over to the authorities any parcel it reasonably believes contains such an item, and the Seller indemnifies the Platform against any consequence of such a parcel being handed over.`],
    ['Delivery attempts and returns', `A parcel is attempted up to ${d.policy.maxAttempts} time${d.policy.maxAttempts === 1 ? '' : 's'}. Where delivery fails, the Seller has ${d.policy.returnDecisionWindowHours} hours from notification to instruct a further attempt or a return; if no instruction is received the parcel is returned. Return charges are set out in Schedule C${d.policy.outboundLegBilling === 'FREIGHT_ONLY' ? ', and the outbound leg of a returned parcel remains chargeable as freight' : ''}.`],
    ['Claims and liability', `A claim for loss or damage must be notified to the Platform within seven (7) days of the delivery date or of the last tracking event, with the booking reference and supporting evidence. The Platform's liability for any parcel is limited to the lower of the declared value of the goods and the maximum liability of the carrier that carried it, and in no event includes loss of profit, loss of business or any indirect or consequential loss. No liability arises for delay, for a parcel refused by the recipient, or for goods the Seller was not permitted to hand over.`],
    ['Seller account and data', `The Seller is responsible for every booking made under its account and for keeping its credentials, its users and its branch staff list current. Each party shall process personal data received under this Agreement — recipient names, addresses and telephone numbers — only for the purpose of performing it, and shall not sell it or use it for unrelated marketing.`],
    ['Suspension and termination', `Either party may terminate this Agreement on thirty (30) days' written notice. The Platform may suspend bookings immediately where the Seller exceeds a limit under clause 6, hands over prohibited goods, fails to pay an amount when due, or where it reasonably suspects fraud. Termination does not affect parcels already in the network, charges already incurred, or cash collected and not yet settled, all of which are dealt with under this Agreement as if it continued.`],
    ['Force majeure', `Neither party is liable for a failure to perform caused by an event beyond its reasonable control, including natural disaster, civil disturbance, strike, fuel shortage, epidemic, or an act or restriction of government.`],
    ['Governing law and disputes', `This Agreement is governed by the laws of Sri Lanka. The parties shall first attempt to resolve any dispute in good faith between themselves; failing that, the courts of Colombo have exclusive jurisdiction.`],
    ['Entire agreement', `This Agreement, with its Schedules, is the entire agreement between the parties on its subject matter and replaces any earlier understanding. A variation is effective only when recorded in writing, including as a revision made under clause 3.`],
  ];

  const clauseHtml = clauses.map(([title, text], i) =>
    `<li><h3><span class="no">${i + 1}</span>${esc(title)}</h3><p>${text}</p></li>`).join('');

  const r = d.rates;
  const from = r ? lowestCharge(r) : null;
  const glance: [string, string, string?][] = [
    ['Pricing plan', r ? esc(r.plan.name) : '<span class="muted">Not assigned</span>'],
    ['Delivery from', from ? esc(from) : '<span class="muted">—</span>', 'per parcel · Schedule B'],
    ['COD handling', r ? esc(feeShort(r.cod_fee, ccy)) : '<span class="muted">—</span>', 'Schedule C'],
    ['Returns', r ? esc(feeShort(r.return_fee, ccy)) : '<span class="muted">—</span>', 'Schedule C'],
    ['Settlement', esc(sentence(CYCLE[s.settlementCycle] ?? s.settlementCycle.toLowerCase()).replace(/\.$/, '')),
      `${s.settlementHoldDays} day${s.settlementHoldDays === 1 ? '' : 's'} after delivery`],
    ['Payout account', s.bank ? `${esc(s.bank.bankName)} ••••${esc(s.bank.last4)}` : '<span class="warn">Not on file</span>',
      s.bank ? (s.bank.verified ? 'Verified' : 'Pending verification') : 'Required before payout'],
  ];
  const glanceHtml = glance.map(([k, v, sub]) =>
    `<div class="tile"><span class="k">${k}</span><span class="v">${v}</span>${sub ? `<span class="s">${sub}</span>` : ''}</div>`).join('');

  const signBox = (party: string, name: string | null) => `<div class="sigbox">
      <div class="for">For and on behalf of</div>
      <div class="who">${esc(party)}</div>
      <div class="sigline"><span>Signature</span></div>
      <div class="fields">
        <div><span>Name</span><b>${name ? esc(name) : ''}</b></div>
        <div><span>Designation</span><b></b></div>
        <div><span>Date</span><b></b></div>
      </div>
      <div class="stamp">Company seal</div>
    </div>`;

  const schedule = (letter: string, title: string, lede: string) =>
    `<div class="sched"><span class="letter">Schedule ${letter}</span><h2>${title}</h2><p>${lede}</p></div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Seller agreement — ${esc(s.businessName)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Inter:wght@400;500;600&display=swap">
<style>
  :root{ --ink:#16181d; --soft:#5b6170; --faint:#8a8f9c; --rule:#e3e5ea; --wash:#f7f5f2;
    --maroon:#681914; --maroon-2:#4e110d; --gold:#e8a621; --gold-soft:#fbf1dc; --red:#d9232e; }
  *{ box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  html{ background:#e9e6e1; }
  body{ font:10.5px/1.6 Inter,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--ink); margin:0; }
  h1,h2,h3,.tile .v,.who,.party .name,.letter,.brand-meta b{ font-family:Manrope,Inter,"Segoe UI",Arial,sans-serif; }
  .bar{ position:sticky; top:0; z-index:5; display:flex; gap:8px; align-items:center; padding:10px 16px; background:var(--maroon-2); box-shadow:0 2px 10px rgba(0,0,0,.25); }
  .bar .t{ color:#fff; font:600 13px/1.2 Manrope,Inter,sans-serif; margin-right:auto; }
  .bar .t small{ display:block; color:var(--gold); font-weight:500; font-size:11px; }
  .bar button{ font:700 13px/1 Manrope,Inter,sans-serif; padding:10px 18px; border:0; border-radius:999px; cursor:pointer; background:var(--gold); color:#1a1200; }
  .bar button.ghost{ background:transparent; color:#fff; border:1px solid rgba(255,255,255,.35); }
  .sheet{ width:210mm; max-width:100%; margin:18px auto 40px; background:#fff; box-shadow:0 10px 40px rgba(40,20,10,.18); }
  .pad{ padding:0 16mm; }

  /* Letterhead */
  .brand{ background:var(--maroon); color:#fff; padding:9mm 16mm 7mm; display:flex; justify-content:space-between; align-items:flex-end; gap:16px; border-bottom:4px solid var(--gold); }
  .brand .logo{ display:inline-block; background:#fff; border-radius:6px; padding:6px 10px; }
  .brand img{ height:24px; display:block; }
  .brand .co{ font-size:9.5px; color:rgba(255,255,255,.75); margin-top:8px; line-height:1.5; }
  .brand-meta{ text-align:right; font-size:9.5px; color:rgba(255,255,255,.8); line-height:1.6; }
  .brand-meta .lbl{ color:var(--gold); text-transform:uppercase; letter-spacing:.14em; font-size:8.5px; font-weight:600; }
  .brand-meta b{ display:block; font-size:12.5px; color:#fff; letter-spacing:.02em; margin:1px 0 3px; }

  .title{ padding:9mm 16mm 2mm; }
  h1{ font-size:24px; line-height:1.15; margin:0; font-weight:800; letter-spacing:-.01em; color:var(--maroon); }
  .lede{ color:var(--soft); margin:5px 0 0; font-size:11px; max-width:150mm; }

  .eyebrow{ font:700 9px/1 Manrope,Inter,sans-serif; letter-spacing:.16em; text-transform:uppercase; color:var(--maroon); margin:8mm 0 3mm; display:flex; align-items:center; gap:8px; }
  .eyebrow::after{ content:""; flex:1; height:1px; background:var(--rule); }

  /* Parties */
  .parties{ display:grid; grid-template-columns:1fr auto 1fr; gap:10px; align-items:stretch; }
  .party{ border:1px solid var(--rule); border-top:3px solid var(--gold); border-radius:4px; padding:10px 12px; }
  .party .role{ font-size:8.5px; text-transform:uppercase; letter-spacing:.14em; color:var(--faint); font-weight:600; }
  .party .name{ font-size:14px; font-weight:800; margin:3px 0 5px; color:var(--ink); line-height:1.25; }
  .party div{ font-size:10px; color:var(--soft); }
  .party .acct{ margin-top:6px; font-size:9px; color:var(--faint); }
  .and{ align-self:center; font:italic 600 11px Manrope,serif; color:var(--faint); }

  /* At a glance */
  .glance{ display:grid; grid-template-columns:repeat(3,1fr); border:1px solid var(--rule); border-radius:4px; overflow:hidden; background:var(--wash); }
  .tile{ padding:9px 12px; border-right:1px solid var(--rule); border-bottom:1px solid var(--rule); display:flex; flex-direction:column; gap:1px; }
  .tile:nth-child(3n){ border-right:0; }
  .tile:nth-last-child(-n+3){ border-bottom:0; }
  .tile .k{ font-size:8.5px; text-transform:uppercase; letter-spacing:.12em; color:var(--faint); font-weight:600; }
  .tile .v{ font-size:13px; font-weight:700; color:var(--ink); line-height:1.3; }
  .tile .s{ font-size:9px; color:var(--soft); }
  .glance-note{ font-size:9px; color:var(--faint); margin:4px 0 0; }

  /* Terms */
  ol.clauses{ margin:0; padding:0; list-style:none; columns:2; column-gap:9mm; column-rule:1px solid var(--rule); }
  ol.clauses li{ break-inside:avoid; margin:0 0 9px; }
  h3{ font-size:11px; margin:0 0 2px; font-weight:700; display:flex; gap:7px; align-items:baseline; color:var(--ink); }
  h3 .no{ flex:none; min-width:17px; height:17px; border-radius:50%; background:var(--maroon); color:#fff; font-size:9px; display:inline-flex; align-items:center; justify-content:center; transform:translateY(-1px); }
  ol.clauses p{ margin:0; color:#2c2f36; font-size:10px; line-height:1.55; }

  /* Signatures */
  .sign-intro{ font-size:10px; color:var(--soft); margin:0 0 4mm; }
  .sign{ display:grid; grid-template-columns:1fr 1fr; gap:8mm; break-inside:avoid; }
  .sigbox{ position:relative; border:1px solid var(--rule); border-radius:4px; padding:10px 12px 12px; }
  .sigbox .for{ font-size:8.5px; text-transform:uppercase; letter-spacing:.12em; color:var(--faint); font-weight:600; }
  .sigbox .who{ font-size:13px; font-weight:800; margin:2px 0 0; padding-right:24mm; line-height:1.25; }
  .sigline{ height:15mm; border-bottom:1.5px solid var(--ink); position:relative; margin-bottom:6px; }
  .sigline span{ position:absolute; bottom:-15px; left:0; font-size:8.5px; color:var(--faint); text-transform:uppercase; letter-spacing:.1em; }
  .fields{ margin-top:16px; display:grid; gap:6px; }
  .fields div{ display:flex; align-items:baseline; gap:8px; font-size:10px; }
  .fields span{ width:20mm; color:var(--soft); flex:none; }
  .fields b{ flex:1; border-bottom:1px dotted #aeb2bb; min-height:14px; font-weight:600; }
  .stamp{ position:absolute; top:10px; right:12px; width:21mm; height:21mm; border:1px dashed #c9ccd3; border-radius:50%; display:flex; align-items:center; justify-content:center; text-align:center; font-size:7.5px; color:var(--faint); text-transform:uppercase; letter-spacing:.08em; padding:4px; }

  .keep{ break-inside:avoid; }

  /* Schedules */
  .annex{ break-before:page; }
  .sched{ margin:9mm 0 4mm; padding:0 0 0 12px; border-left:4px solid var(--gold); }
  .annex .sched:first-child{ margin-top:0; }
  .sched .letter{ font:800 9px/1 Manrope,Inter,sans-serif; letter-spacing:.16em; text-transform:uppercase; color:var(--maroon); }
  .sched h2{ font-size:16px; margin:3px 0 2px; font-weight:800; color:var(--ink); }
  .sched p{ margin:0; font-size:10px; color:var(--soft); }
  .annex-head{ padding:9mm 16mm 0; display:flex; justify-content:space-between; align-items:center; font-size:9px; color:var(--faint); }
  .annex-head img{ height:18px; }

  table{ width:100%; border-collapse:collapse; margin:0 0 6px; }
  th,td{ padding:6px 8px; text-align:left; vertical-align:top; font-size:10px; border-bottom:1px solid var(--rule); }
  thead th{ background:var(--maroon); color:#fff; font-size:8.5px; text-transform:uppercase; letter-spacing:.08em; font-weight:600; border-bottom:0; vertical-align:bottom; }
  thead th .sub{ color:var(--gold); }
  thead th:first-child{ border-top-left-radius:4px; } thead th:last-child{ border-top-right-radius:4px; }
  tbody tr:nth-child(even) td, tbody tr:nth-child(even) th{ background:#faf9f7; }
  .num{ text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  td.num{ font-weight:500; }
  .grid .rowhead{ font-weight:600; white-space:nowrap; color:var(--ink); }
  .sub{ font-size:8.5px; color:var(--faint); font-weight:500; text-transform:none; letter-spacing:.04em; }
  .mono{ font-variant-numeric:tabular-nums; }
  .muted{ color:var(--faint); }
  .warn{ color:var(--red); }
  .card-head{ display:flex; align-items:baseline; gap:6px; font-size:11px; margin:12px 0 5px; }
  .card-head .ccy{ margin-left:auto; font-size:9px; color:var(--faint); }
  .tag{ font-size:8px; text-transform:uppercase; letter-spacing:.1em; background:var(--gold-soft); color:#7a5300; padding:2px 6px; border-radius:999px; font-weight:600; }
  ul.key{ list-style:none; margin:10px 0 0; padding:0; display:flex; flex-wrap:wrap; gap:5px; }
  ul.key li{ font-size:9.5px; border:1px solid var(--rule); border-radius:999px; padding:3px 9px 3px 3px; color:var(--ink); }
  ul.key b{ background:var(--maroon); color:#fff; border-radius:999px; padding:1px 7px; font-size:8.5px; letter-spacing:.06em; margin-right:3px; }
  ul.key span{ color:var(--faint); }
  .note{ font-size:9.5px; color:var(--soft); margin:8px 0 0; }
  .terms th{ width:32%; color:var(--soft); font-weight:600; background:transparent !important; }
  .terms td{ background:transparent !important; }
  .terms tr:first-child th, .terms tr:first-child td{ border-top:1px solid var(--rule); }

  .foot{ margin:10mm 16mm 0; border-top:1px solid var(--rule); padding:8px 0 12mm; font-size:9px; color:var(--faint); display:flex; justify-content:space-between; gap:12px; }

  @media print{
    html,body{ background:#fff; }
    .bar,.foot{ display:none; }
    .sheet{ width:auto; margin:0; box-shadow:none; }
    @page{ size:A4; margin:12mm 0 16mm;
      @bottom-left{ content:"${cssText(d.ref)}"; font:9px Inter,Arial,sans-serif; color:#8a8f9c; padding-left:16mm; }
      @bottom-center{ content:"Seller's initials  ________"; font:9px Inter,Arial,sans-serif; color:#8a8f9c; }
      @bottom-right{ content:"Page " counter(page) " of " counter(pages); font:9px Inter,Arial,sans-serif; color:#8a8f9c; padding-right:16mm; }
    }
    @page :first{ margin-top:0; }
    .eyebrow,.sched,.card-head{ break-after:avoid; }
    table{ break-inside:auto; }
    tr{ break-inside:avoid; }
    thead{ display:table-header-group; }
  }
  @media screen and (max-width:820px){
    .bar{ padding:8px 12px; } .bar .t small{ display:none; }
    .bar button{ padding:9px 14px; font-size:12px; white-space:nowrap; }
    .sheet{ margin:0; box-shadow:none; }
    .pad,.title,.annex-head{ padding-left:16px; padding-right:16px; }
    .brand{ padding:20px 16px 16px; flex-direction:column; align-items:flex-start; }
    .brand-meta{ text-align:left; }
    .parties,.sign{ grid-template-columns:1fr; } .and{ display:none; }
    .glance{ grid-template-columns:1fr 1fr; }
    .tile:nth-child(n){ border-right:1px solid var(--rule); border-bottom:1px solid var(--rule); }
    ol.clauses{ columns:1; }
    .scroll{ overflow-x:auto; }
    .foot{ margin:24px 16px 0; flex-direction:column; }
  }
</style></head>
<body>
<div class="bar">
  <div class="t">Seller service agreement<small>${esc(s.businessName)} · ${esc(d.ref)}</small></div>
  <button type="button" data-act="print">Print / Save as PDF</button>
  <button type="button" class="ghost" data-act="close">Close</button>
</div>
<div class="sheet">

  <header class="brand">
    <div>
      <span class="logo"><img src="${esc(LEOEX_LABEL_LOGO)}" alt="${esc(p.name)}"></span>
      <div class="co">${esc(p.address)}${p.regNo ? ` · Reg. ${esc(p.regNo)}` : ''}<br>${esc(p.email)}${p.phone ? ` · ${esc(p.phone)}` : ''}${p.website ? ` · ${esc(p.website)}` : ''}</div>
    </div>
    <div class="brand-meta">
      <div class="lbl">Agreement no.</div>
      <b>${esc(d.ref)}</b>
      Issued ${esc(day(d.printedAt))}<br>
      Effective ${esc(day(d.effectiveFrom))}
    </div>
  </header>

  <div class="title">
    <h1>Seller service agreement</h1>
    <p class="lede">Between ${esc(p.name)} and ${esc(s.businessName)}, for the carriage, tracking and settlement of parcels booked on the ${esc(p.name)} platform.</p>
  </div>

  <div class="pad">
    <div class="eyebrow">Parties</div>
    <div class="parties">
      <div class="party">
        <div class="role">The Platform</div>
        <div class="name">${esc(p.name)}</div>
        <div>${esc(p.address)}</div>
        <div>${esc(p.email)}${p.phone ? ` · ${esc(p.phone)}` : ''}</div>
        ${p.regNo ? `<div>Registration ${esc(p.regNo)}</div>` : ''}
      </div>
      <div class="and">and</div>
      <div class="party">
        <div class="role">The Seller</div>
        <div class="name">${esc(s.businessName)}</div>
        <div>Proprietor / authorised signatory: <b>${esc(s.ownerName)}</b></div>
        <div>${esc(s.phone)}${s.email ? ` · ${esc(s.email)}` : ''}</div>
        <div>${s.registrationNo ? `Business registration ${esc(s.registrationNo)}` : 'Business registration not recorded'}${s.nic ? ` · NIC ${esc(s.nic)}` : ''}</div>
        <div class="acct">Account #${s.id} · ${esc(s.status.toLowerCase())}${s.approvedAt ? ` since ${esc(day(s.approvedAt))}` : ''}</div>
      </div>
    </div>

    <div class="eyebrow">At a glance</div>
    <div class="glance">${glanceHtml}</div>
    <p class="glance-note">A summary only. The Schedules and the terms below are what bind the parties.</p>

    <div class="eyebrow">Terms and conditions</div>
    <ol class="clauses">${clauseHtml}</ol>

    <div class="keep">
    <div class="eyebrow">Signatures</div>
    <p class="sign-intro">Signed by the parties on the dates shown. A copy signed and returned by the Seller, including a scanned or photographed copy, is binding. The Schedules that follow form part of this Agreement.</p>
    <div class="sign">
      ${signBox(p.name, null)}
      ${signBox(s.businessName, s.ownerName)}
    </div>
    </div>
  </div>

  <section class="annex">
    <div class="annex-head"><img src="${esc(LEOEX_LABEL_LOGO)}" alt=""><span>${esc(d.ref)} · ${esc(s.businessName)}</span></div>
    <div class="pad">
      <div style="height:6mm"></div>
      ${schedule('A', 'Pickup locations', 'Where the Platform collects parcels from the Seller.')}
      <div class="scroll"><table><thead><tr><th>Branch</th><th>Pickup address</th><th>Contact</th></tr></thead><tbody>${branches}</tbody></table></div>

      ${schedule('B', 'Delivery charges', 'By destination zone and chargeable weight, as the platform quotes this Seller today.')}
      ${d.rates ? `<div class="scroll">${rateTables(d.rates)}</div>` : `<p class="muted">${esc(d.ratesNote ?? 'No pricing plan is assigned to this seller yet, so no schedule of charges can be printed.')}</p>`}

      <div class="keep">
      ${schedule('C', 'Other charges and settlement', 'Cash on delivery, returns, limits and how the Seller is paid.')}
      <table class="terms">
        <tbody>
          <tr><th>Pricing plan</th><td>${d.rates ? esc(d.rates.plan.name) : '<span class="muted">Not assigned</span>'}${d.rates?.plan.description ? `<div class="sub">${esc(d.rates.plan.description)}</div>` : ''}</td></tr>
          <tr><th>Cash on delivery handling</th><td>${d.rates ? esc(feeSentence(d.rates.cod_fee, ccy, 'the amount collected from the recipient')) : '—'}</td></tr>
          <tr><th>Return handling</th><td>${d.rates ? esc(feeSentence(d.rates.return_fee, ccy, 'the delivery charge on the parcel')) : '—'}</td></tr>
          <tr><th>Who pays delivery</th><td>${esc(sentence(COD_MODE[s.codMode] ?? s.codMode))}</td></tr>
          <tr><th>Settlement</th><td>${esc(settlement)}</td></tr>
          <tr><th>Settlement account</th><td>${bank}</td></tr>
          <tr><th>Unsettled COD limit</th><td>${s.riskLimitMinor > 0n ? esc(fmt(s.riskLimitMinor, ccy)) : '<span class="muted">No limit set</span>'}</td></tr>
          <tr><th>Credit limit</th><td>${s.creditLimitMinor > 0n ? esc(fmt(s.creditLimitMinor, ccy)) : '<span class="muted">No limit set</span>'}</td></tr>
          <tr><th>Currency</th><td>${esc(ccy)}</td></tr>
        </tbody>
      </table>
      </div>
    </div>
  </section>

  <div class="foot">
    <span>${esc(d.ref)} · ${esc(s.businessName)}</span>
    <span>${esc(p.name)} · generated ${esc(day(d.printedAt))}</span>
  </div>
</div>
</body></html>`;
}
