import { createHmac, timingSafeEqual } from 'node:crypto';
import { deadlineText, weeklyDue } from './weekly-due.js';

/**
 * What merchants owe us, and how old it is.
 *
 * A counter shop takes the whole delivery charge in notes and keeps its own
 * margin; the rest is ours and sits in its till until it pays. The balance
 * screens say *how much* each shop owes. This says *since when* — the thing a
 * collections desk actually works from — and produces the notice a shop is
 * sent.
 *
 * The ageing is first-in-first-out over the shop's own account statement:
 * every payment, COD credit or margin pays off the oldest charge first, and
 * whatever charges are left unpaid are aged from the day they were posted.
 * Nothing here is a second set of books — the lines are the statement's
 * lines, and the open items always add up to the statement's closing balance.
 */

export const DEFAULT_TERM_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DebtLine {
  readonly at: Date;
  readonly label: string;
  readonly ref: string | null;
  /** Positive: we owe the seller more. Negative: the seller owes us more. */
  readonly amountMinor: bigint;
}

export interface OpenItem {
  readonly at: Date;
  readonly label: string;
  readonly ref: string | null;
  readonly chargedMinor: bigint;
  /** What is still unpaid of it. */
  readonly openMinor: bigint;
  readonly ageDays: number;
  readonly overdue: boolean;
}

export interface Ageing {
  /** Posted and unpaid: the closing balance of the statement, as a positive debt. Zero when the shop is square or in credit. */
  readonly dueMinor: bigint;
  /** The part of `dueMinor` older than the payment term. */
  readonly overdueMinor: bigint;
  readonly buckets: { readonly current: bigint; readonly d8to14: bigint; readonly d15to30: bigint; readonly over30: bigint };
  readonly oldestAt: Date | null;
  readonly oldestDays: number;
  readonly items: readonly OpenItem[];
  readonly termDays: number;
}

/**
 * Ages a seller's debt, oldest charge first.
 *
 * Credits that arrive before any charge (a shop paid ahead, or COD came in
 * first) are held and used against the charges that follow, so a shop in
 * credit never shows an open item.
 */
export function ageDebt(lines: readonly DebtLine[], now: Date, termDays = DEFAULT_TERM_DAYS): Ageing {
  const open: { at: Date; label: string; ref: string | null; chargedMinor: bigint; openMinor: bigint }[] = [];
  let credit = 0n;
  for (const l of [...lines].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (l.amountMinor < 0n) {
      let charge = -l.amountMinor;
      const used = credit < charge ? credit : charge;
      credit -= used; charge -= used;
      if (charge > 0n) open.push({ at: l.at, label: l.label, ref: l.ref, chargedMinor: -l.amountMinor, openMinor: charge });
    } else if (l.amountMinor > 0n) {
      let pay = l.amountMinor;
      while (pay > 0n && open.length > 0) {
        const first = open[0]!;
        const take = first.openMinor < pay ? first.openMinor : pay;
        first.openMinor -= take; pay -= take;
        if (first.openMinor === 0n) open.shift();
      }
      credit += pay;
    }
  }

  const buckets = { current: 0n, d8to14: 0n, d15to30: 0n, over30: 0n };
  const items: OpenItem[] = open.map((o) => {
    const ageDays = Math.max(0, Math.floor((now.getTime() - o.at.getTime()) / DAY_MS));
    if (ageDays <= 7) buckets.current += o.openMinor;
    else if (ageDays <= 14) buckets.d8to14 += o.openMinor;
    else if (ageDays <= 30) buckets.d15to30 += o.openMinor;
    else buckets.over30 += o.openMinor;
    return { ...o, ageDays, overdue: ageDays > termDays };
  });
  const dueMinor = items.reduce((a, i) => a + i.openMinor, 0n);
  const overdueMinor = items.filter((i) => i.overdue).reduce((a, i) => a + i.openMinor, 0n);
  const oldest = items[0] ?? null;
  return { dueMinor, overdueMinor, buckets, oldestAt: oldest?.at ?? null, oldestDays: oldest?.ageDays ?? 0, items, termDays };
}

export interface Receivable {
  readonly sellerId: number;
  readonly sellerName: string;
  readonly ownerName: string | null;
  readonly phone: string | null;
  readonly status: string;
  readonly currency: string;
  /** What the app shows the shop. Negative: they owe us. */
  readonly balanceMinor: bigint;
  /** Charges riding on parcels still moving. Negative: they will owe it once delivered. */
  readonly inFlightMinor: bigint;
  readonly inFlightParcels: number;
  readonly ageing: Ageing;
  readonly lastPayment: { readonly at: Date; readonly amountMinor: bigint } | null;
  /** Slips the shop has uploaded that nobody has approved yet — money that may already be in the bank. */
  readonly pendingSlips: { readonly count: number; readonly amountMinor: bigint };
  readonly lastReminderAt: Date | null;
  /** The statement ties to the balance on screen. False means finance must look before anyone is chased. */
  readonly ties: boolean;
}

// ── The link a shop opens from the reminder text ─────────────────────────

/** How long a notice link opens for. The page always shows today's figures. */
export const NOTICE_LINK_DAYS = 30;

function secret(): string {
  return process.env.EBILL_SECRET ?? process.env.OTP_PEPPER ?? process.env.JWT_ACCESS_SECRET ?? 'change-me-ebill';
}
const epochDay = (d: Date): number => Math.floor(d.getTime() / DAY_MS);

function sign(sellerId: number, expiresDay: number): string {
  return createHmac('sha256', secret()).update(`due:v1:${sellerId}:${expiresDay}`).digest('base64url').slice(0, 16);
}

/**
 * A signed, expiring link to the shop's own payment notice. The page carries
 * a shop's name and what it owes, so the seller id alone must never open it.
 */
export function noticeUrl(sellerId: number, now = new Date()): string {
  const exp = epochDay(now) + NOTICE_LINK_DAYS;
  return `https://leoex.lk/v1/public/due/${sellerId}/${exp}/${sign(sellerId, exp)}`;
}

export function noticeLinkValid(sellerId: number, expiresDay: number, token: string, now = new Date()): boolean {
  if (!Number.isInteger(sellerId) || !Number.isInteger(expiresDay) || sellerId <= 0) return false;
  const want = Buffer.from(sign(sellerId, expiresDay));
  const got = Buffer.from(String(token ?? ''));
  if (got.length !== want.length || !timingSafeEqual(got, want)) return false;
  return epochDay(now) <= expiresDay;
}

// ── Words ────────────────────────────────────────────────────────────────

const rupees = (minor: bigint): string => {
  const neg = minor < 0n; const abs = neg ? -minor : minor;
  return `${neg ? '−' : ''}Rs ${(Number(abs) / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const day = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10) : '');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (d: Date) => { const [, m, dd] = day(d).split('-'); return `${Number(dd)} ${MONTHS[Number(m) - 1]}`; };

/**
 * One line per parcel. The books post a parcel's courier cost and our fee as
 * two legs; a shopkeeper thinks of it as one delivery charge on one parcel.
 */
export function byParcel(items: readonly OpenItem[]): OpenItem[] {
  const out: OpenItem[] = [];
  const seen = new Map<string, number>();
  for (const i of items) {
    const at = i.ref ? seen.get(i.ref) : undefined;
    if (at === undefined) { if (i.ref) seen.set(i.ref, out.length); out.push(i); continue; }
    const first = out[at]!;
    out[at] = { ...first, label: 'Delivery charge', chargedMinor: first.chargedMinor + i.chargedMinor, openMinor: first.openMinor + i.openMinor, overdue: first.overdue || i.overdue };
  }
  return out;
}

/**
 * The reminder text. Two SMS segments at most: the amount, how much of it is
 * late, and the link to the notice that itemises it.
 */
/**
 * `topup.payTo` on one line for a text message: the labels shortened, the
 * lines joined. Empty when no account is set, so the text simply leaves it out.
 */
export function payToSms(payTo: string): string {
  const parts = payTo.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => l.replace(/^account\s*(number|no\.?)\s*[:\-]?\s*/i, 'A/C ').replace(/^account\s*name\s*[:\-]?\s*/i, 'Name ').replace(/^(bank|bank\s*name)\s*[:\-]\s*/i, '').replace(/^branch\s*[:\-]?\s*(.+)$/i, '$1 branch'));
  return parts.length ? ` Pay to: ${parts.join(', ')}.` : '';
}

export function reminderSms(r: Receivable, url: string, hotline: string, now = new Date(), payTo = ''): string {
  const w = weeklyDue(r.ageing, now);
  const name = r.sellerName.slice(0, 30);
  const lead = w.billMinor > 0n
    ? (w.late ? `${rupees(w.billMinor)} was due ${deadlineText(w.deadline)} and is not paid` : `${rupees(w.billMinor)} must be paid before ${deadlineText(w.deadline)}`)
    : `${rupees(r.ageing.dueMinor)} is on your bill for ${deadlineText(w.nextDeadline)}`;
  return `LEOEX: ${name}, ${lead}.${payToSms(payTo)} Details: ${url} ${payTo.trim() ? 'Upload' : 'Pay by bank and upload'} the slip in the app.${hotline ? ` ${hotline}` : ''}`;
}

export interface NoticeOptions {
  /** Free text from `topup.payTo` — the bank account to pay into. */
  readonly payTo: string;
  readonly hotline: string;
  readonly whatsapp: string;
  readonly now: Date;
  /** The Monday 3:00 PM rule is switched on: missing the deadline suspends the account. */
  readonly enforced?: boolean;
}

/**
 * The payment notice: what must be paid by Monday 3:00 PM, parcel by parcel,
 * what is building up for the Monday after, and how to pay. One page for both
 * readers — the shop opening the link on a phone, and the desk printing it.
 * No script and no inline handlers.
 */
export function noticeHtml(r: Receivable, o: NoticeOptions): string {
  const a = r.ageing;
  const w = weeklyDue(a, o.now);
  const square = a.dueMinor === 0n;
  // The amount the page leads with is the nearest bill that has anything on it:
  // a notice sent early in the week is about the coming Monday, not a zero.
  const lead = w.billMinor > 0n
    ? { minor: w.billMinor, late: w.late, when: w.deadline, items: w.billItems }
    : { minor: w.nextMinor, late: false, when: w.nextDeadline, items: w.nextItems };
  const later = w.billMinor > 0n && w.nextMinor > 0n;
  const table = (items: readonly OpenItem[], total: bigint, totalLabel: string) => `<table><thead><tr><th>Date</th><th>Parcel</th><th class="num">Unpaid</th></tr></thead><tbody>${
    byParcel(items).map((i) => `<tr><td class="d">${shortDay(i.at)}</td><td>${esc(i.label)}${i.ref ? `<div class="ref">${esc(i.ref)}</div>` : ''}</td><td class="num">${rupees(i.openMinor)}</td></tr>`).join('')
  }</tbody><tfoot><tr><th colspan="2">${totalLabel}</th><th class="num">${rupees(total)}</th></tr></tfoot></table>`;
  const moving = r.inFlightMinor < 0n
    ? `<p class="note">Another <strong>${rupees(-r.inFlightMinor)}</strong> is riding on ${r.inFlightParcels} parcel${r.inFlightParcels === 1 ? '' : 's'} still on the way. It is added to your bill when they are delivered.</p>`
    : '';
  const slips = r.pendingSlips.count > 0
    ? `<p class="note ok">We have ${r.pendingSlips.count} payment slip${r.pendingSlips.count === 1 ? '' : 's'} from you (${rupees(r.pendingSlips.amountMinor)}) waiting to be checked. It is not taken off the amount above yet.</p>`
    : '';
  const pill = square ? 'Your account is clear'
    : lead.late ? `Overdue — was due ${deadlineText(lead.when)}` : `Pay before ${deadlineText(lead.when)}`;
  const sub = lead.late
    ? `<div class="latemsg">This payment is late${o.enforced ? ' — new bookings are paused until it is received' : ''}.</div>`
    : '';
  const rows = later
    ? `<dl class="split"><div><dt>Next bill · due ${deadlineText(w.nextDeadline)}</dt><dd>${rupees(w.nextMinor)}</dd></div><div><dt>Total on your account</dt><dd>${rupees(a.dueMinor)}</dd></div></dl>`
    : '';
  // `topup.payTo` is free text; "Label: value" lines are set out as a table, anything else is kept as written.
  const bank = o.payTo.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^([^:]{2,30}):\s*(.+)$/.exec(l);
    if (!m) return `<div class="free">${esc(l)}</div>`;
    return `<div class="kv${/account\s*(number|no)/i.test(m[1]!) ? ' acc' : ''}"><span>${esc(m[1]!.trim())}</span><b>${esc(m[2]!.trim())}</b></div>`;
  }).join('');
  const [, mm, dd] = day(o.now).split('-');
  const asAt = `${Number(dd)} ${MONTHS[Number(mm) - 1]} ${day(o.now).slice(0, 4)}`;
  const tel = (v: string) => v.replace(/[^\d+]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>Payment notice — ${esc(r.sellerName)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f2ec;color:#1b1412;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
.wrap{max-width:640px;margin:0 auto;padding:0 0 36px}
header{background:linear-gradient(160deg,#7a1d17 0%,#4f110e 100%);color:#fff;padding:20px 20px 64px}
.top{display:flex;justify-content:space-between;align-items:center}
.brand{font-weight:800;letter-spacing:.08em;font-size:19px;color:#f0b53a}
.tag{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:4px 10px}
header h1{margin:18px 0 2px;font-size:21px;line-height:1.25;font-weight:700;overflow-wrap:anywhere}
header p{margin:0;opacity:.8;font-size:13px}
main{padding:0 16px}
.card{background:#fff;border:1px solid #e8e0d6;border-radius:16px}
.hero{margin-top:-44px;padding:20px 18px;text-align:center;box-shadow:0 10px 28px rgba(60,20,10,.10)}
.lbl{font-size:12px;letter-spacing:.07em;text-transform:uppercase;color:#6f625a;font-weight:700}
.amt{font-size:38px;font-weight:800;line-height:1.15;margin:4px 0 10px;font-variant-numeric:tabular-nums;color:${square ? '#136c3f' : '#681914'}}
.pill{display:inline-block;border-radius:999px;padding:6px 14px;font-weight:700;font-size:13.5px;background:#fdf1d6;color:#6b4a00}
.pill.late{background:#fbe3e1;color:#a01522}.pill.ok{background:#e2f3e9;color:#136c3f}
.latemsg{margin-top:10px;color:#a01522;font-weight:600;font-size:14px}
.split{margin:16px 0 0;border-top:1px solid #efe8df;text-align:left}
.split div{display:flex;justify-content:space-between;gap:12px;padding:10px 0 0}
.split dt{color:#6f625a;font-size:13.5px}.split dd{margin:0;font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}
.rule{margin:12px 0 0;padding:12px 14px;border-radius:12px;background:#fff7e3;border:1px solid #f0d58f;color:#5a4300;font-size:13.5px}
.note{margin:12px 0 0;padding:12px 14px;border-radius:12px;background:#fff;border:1px solid #e8e0d6;color:#4b403a;font-size:13.5px}
.note.ok{background:#eef8f2;border-color:#bfe2cd;color:#135c37}
h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#6f625a;margin:26px 2px 10px}
.payc{overflow:hidden}
.kv{display:flex;justify-content:space-between;gap:16px;padding:11px 16px;border-bottom:1px solid #f1ebe3}
.kv span{color:#6f625a;font-size:13.5px}.kv b{text-align:right;overflow-wrap:anywhere;user-select:all;-webkit-user-select:all}
.kv.acc{background:#fdf6e4;align-items:center}.kv.acc b{font:700 20px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.04em;color:#681914}
.free{padding:11px 16px;border-bottom:1px solid #f1ebe3}
ol.steps{list-style:none;margin:0;padding:14px 16px 16px;counter-reset:s}
.steps li{counter-increment:s;position:relative;padding:0 0 10px 38px;font-size:14px}
.steps li:last-child{padding-bottom:0}
.steps li::before{content:counter(s);position:absolute;left:0;top:-1px;width:26px;height:26px;border-radius:50%;background:#681914;color:#fff;font-weight:700;font-size:13px;display:grid;place-items:center}
table{width:100%;border-collapse:separate;border-spacing:0;background:#fff;border:1px solid #e8e0d6;border-radius:14px;overflow:hidden}
th,td{padding:10px 12px;border-bottom:1px solid #f1ebe3;text-align:left;vertical-align:top;font-size:14px}
thead th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#6f625a;background:#faf6f0}
tfoot th{border-bottom:0;background:#faf6f0;font-size:14px;color:#1b1412}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td.num{font-weight:600}
.ref{font:12px ui-monospace,monospace;color:#6f625a}td.d{white-space:nowrap;color:#6f625a}
.fine{color:#6f625a;font-size:12.5px;margin:10px 2px 0}
footer{color:#6f625a;font-size:12.5px;padding:0 18px;margin-top:26px;text-align:center}
.help{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin:0 0 12px}
.help a{text-decoration:none;font-weight:700;font-size:13.5px;color:#681914;background:#fff;border:1px solid #e8e0d6;border-radius:999px;padding:8px 14px}
@media (max-width:380px){.amt{font-size:32px}.kv.acc b{font-size:18px}}
@media print{body{background:#fff}header,.pill,.rule,.kv.acc,.steps li::before{-webkit-print-color-adjust:exact;print-color-adjust:exact}.wrap{max-width:none}.hero{box-shadow:none}}
</style></head><body><div class="wrap">
<header><div class="top"><span class="brand">LEOEX</span><span class="tag">Payment notice</span></div><h1>${esc(r.sellerName)}</h1><p>As at ${asAt}</p></header>
<main>
<section class="card hero"><div class="lbl">${square ? 'Nothing to pay' : 'Amount to pay'}</div><div class="amt">${rupees(lead.minor)}</div><div class="pill${square ? ' ok' : lead.late ? ' late' : ''}">${pill}</div>${sub}${rows}</section>
${o.enforced && !square ? `<div class="rule">Every Monday, what you owe LEOEX must be paid before <strong>3:00 PM</strong>. An account that has not paid by then is suspended until the payment is received.</div>` : ''}
${slips}${moving}
${square ? '' : `<h2>How to pay</h2>
<section class="card payc">${bank || '<div class="free">Pay by bank transfer or deposit to the LEOEX account — call the hotline for the account details.</div>'}
<ol class="steps"><li>Pay <strong>${rupees(lead.minor)}</strong> to this account by bank transfer or deposit.</li><li>Open the LEOEX app → Money → Pay LEOEX and upload the slip.</li><li>Your balance updates as soon as the slip is checked.</li></ol></section>
<h2>${later ? 'This bill — the parcels it is for' : 'The parcels this bill is for'}</h2>${table(lead.items, lead.minor, 'To pay')}
${later ? `<h2>Next bill — due ${deadlineText(w.nextDeadline)}</h2>${table(w.nextItems, w.nextMinor, 'So far')}` : ''}
<p class="fine">Your payments and earnings are taken off the oldest charges first, so the lists show only what is still unpaid.</p>`}
</main>
<footer>${o.hotline || o.whatsapp ? `<div class="help">${o.hotline ? `<a href="tel:${esc(tel(o.hotline))}">Call ${esc(o.hotline)}</a>` : ''}${o.whatsapp ? `<a href="https://wa.me/94${esc(tel(o.whatsapp).replace(/^(\+?94|0)/, ''))}">WhatsApp ${esc(o.whatsapp)}</a>` : ''}</div>` : ''}The full statement, line by line, is in the LEOEX app under Money → Statement.</footer>
</div></body></html>`;
}

/** The same bill as a spreadsheet: one row per parcel, this Monday's first. */
export function noticeCsv(r: Receivable, now: Date): string {
  const w = weeklyDue(r.ageing, now);
  // A cell that starts with = + - @ would run as a formula in a spreadsheet.
  const cell = (v: unknown) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const rows = [['Bill', 'Due', 'Date', 'Parcel', 'Item', 'Unpaid (Rs)']];
  for (const i of byParcel(w.billItems)) rows.push(['This Monday', deadlineText(w.deadline), day(i.at), i.ref ?? '', i.label, (Number(i.openMinor) / 100).toFixed(2)]);
  for (const i of byParcel(w.nextItems)) rows.push(['Next Monday', deadlineText(w.nextDeadline), day(i.at), i.ref ?? '', i.label, (Number(i.openMinor) / 100).toFixed(2)]);
  rows.push(['', '', '', '', 'To pay this Monday', (Number(w.billMinor) / 100).toFixed(2)]);
  rows.push(['', '', '', '', 'Next Monday so far', (Number(w.nextMinor) / 100).toFixed(2)]);
  return `\ufeff${rows.map((x) => x.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** The desk's own report: every shop that owes, one line each, oldest debt first. */
export function receivablesReportHtml(rows: readonly Receivable[], now: Date): string {
  const total = (pick: (r: Receivable) => bigint) => rows.reduce((a, r) => a + pick(r), 0n);
  const body = rows.map((r) => `<tr>
    <td><strong>${esc(r.sellerName)}</strong><div class="ref">${esc(r.phone ?? '')}${r.status !== 'APPROVED' ? ` · ${esc(r.status.toLowerCase())}` : ''}</div></td>
    <td class="num">${rupees(r.ageing.dueMinor)}</td>
    <td class="num">${rupees(r.ageing.buckets.current)}</td><td class="num">${rupees(r.ageing.buckets.d8to14)}</td>
    <td class="num">${rupees(r.ageing.buckets.d15to30)}</td><td class="num">${rupees(r.ageing.buckets.over30)}</td>
    <td class="num ${r.ageing.overdueMinor > 0n ? 'neg' : ''}">${rupees(r.ageing.overdueMinor)}</td>
    <td class="num">${r.ageing.oldestAt ? `${r.ageing.oldestDays} d` : ''}</td>
    <td>${r.lastPayment ? `${day(r.lastPayment.at)}<div class="ref">${rupees(r.lastPayment.amountMinor)}</div>` : 'never'}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Outstanding from merchants — ${day(now)}</title>
<style>
body{font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:28px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#666;margin:0 0 16px}
table{width:100%;border-collapse:collapse}th,td{padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#555;background:#f8fafc}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.ref{color:#666;font-size:12px}.neg{color:#b91c1c;font-weight:600}
tfoot th{background:#fff;border-top:2px solid #111}
@media print{body{margin:10mm}}
</style></head><body>
<h1>Outstanding from merchants</h1>
<p class="sub">LEOEX · as at ${day(now)} · ${rows.length} merchant${rows.length === 1 ? '' : 's'} with an unpaid balance · overdue = older than ${rows[0]?.ageing.termDays ?? DEFAULT_TERM_DAYS} days</p>
<table><thead><tr><th>Merchant</th><th class="num">Payable now</th><th class="num">0–7 d</th><th class="num">8–14 d</th><th class="num">15–30 d</th><th class="num">Over 30 d</th><th class="num">Overdue</th><th class="num">Oldest</th><th>Last payment</th></tr></thead>
<tbody>${body || '<tr><td colspan="9" style="color:#666">No merchant owes anything.</td></tr>'}</tbody>
<tfoot><tr><th>Total</th><th class="num">${rupees(total((r) => r.ageing.dueMinor))}</th><th class="num">${rupees(total((r) => r.ageing.buckets.current))}</th><th class="num">${rupees(total((r) => r.ageing.buckets.d8to14))}</th><th class="num">${rupees(total((r) => r.ageing.buckets.d15to30))}</th><th class="num">${rupees(total((r) => r.ageing.buckets.over30))}</th><th class="num">${rupees(total((r) => r.ageing.overdueMinor))}</th><th></th><th></th></tr></tfoot></table>
</body></html>`;
}

/** Wire shape for the admin screen. */
export function receivableView(r: Receivable, includeItems = false) {
  const a = r.ageing;
  return {
    seller_id: r.sellerId, seller: r.sellerName, owner: r.ownerName, phone: r.phone, status: r.status, currency: r.currency,
    balance_minor: r.balanceMinor.toString(),
    due_minor: a.dueMinor.toString(),
    overdue_minor: a.overdueMinor.toString(),
    in_flight_minor: r.inFlightMinor.toString(), in_flight_parcels: r.inFlightParcels,
    current_minor: a.buckets.current.toString(), d8to14_minor: a.buckets.d8to14.toString(),
    d15to30_minor: a.buckets.d15to30.toString(), over30_minor: a.buckets.over30.toString(),
    oldest_at: a.oldestAt, oldest_days: a.oldestDays, term_days: a.termDays,
    last_payment_at: r.lastPayment?.at ?? null, last_payment_minor: r.lastPayment?.amountMinor.toString() ?? null,
    pending_slips: r.pendingSlips.count, pending_slips_minor: r.pendingSlips.amountMinor.toString(),
    last_reminder_at: r.lastReminderAt, ties: r.ties,
    ...(includeItems ? { items: a.items.map((i) => ({ at: i.at, label: i.label, ref: i.ref, charged_minor: i.chargedMinor.toString(), open_minor: i.openMinor.toString(), age_days: i.ageDays, overdue: i.overdue })) } : {}),
  };
}
