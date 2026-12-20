/**
 * Client-side CSV export of whatever rows a screen is showing.
 *
 * Exports the raw API rows rather than the rendered cells, so a finance
 * export carries plain numbers and ISO timestamps a spreadsheet can sum and
 * sort — not "Rs. 1,250.00" strings that need re-parsing. Money goes out in
 * rupees and cents (see moneyColumns), never in raw minor units.
 */
/** Decimal places per currency; everything not listed (LKR, USD, …) has 2. Mirrors @avc/money MINOR_UNITS. */
const EXPONENT: Readonly<Record<string, number>> = { JPY: 0, KWD: 3, BHD: 3 };

/**
 * An integer minor-unit amount as a plain decimal string: 125000 → "1250.00",
 * -5 → "-0.05". Done on the digits, not with floating point, so a cent is
 * never lost or invented. Anything that is not a whole number comes back
 * unchanged (null, '', an already-formatted value).
 */
export function minorToDecimal(v: unknown, currency = 'LKR'): unknown {
  const raw = typeof v === 'bigint' ? v.toString() : typeof v === 'number' && Number.isInteger(v) ? String(v) : v;
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) return v;
  const exp = EXPONENT[currency.toUpperCase()] ?? 2;
  const negative = raw.startsWith('-');
  const digits = (negative ? raw.slice(1) : raw).replace(/^0+(?=\d)/, '').padStart(exp + 1, '0');
  const whole = digits.slice(0, digits.length - exp);
  const out = exp === 0 ? whole : `${whole}.${digits.slice(digits.length - exp)}`;
  return negative && /[1-9]/.test(out) ? `-${out}` : out;
}

/**
 * The API sends money as integer minor units in `*_minor` fields (cents, so
 * 125000 is Rs 1,250.00). In a spreadsheet that reads as a hundred times the
 * real amount, so every `*_minor` column is written in rupees with its cents
 * — `cod_minor: 125000` becomes `cod_rs: 1250.00`. A row that names another
 * currency gets that currency's code and decimal places instead.
 */
export function moneyColumns(row: Record<string, unknown>): Record<string, unknown> {
  const currency = typeof row.currency === 'string' && /^[A-Za-z]{3}$/.test(row.currency) ? row.currency.toUpperCase() : 'LKR';
  const suffix = currency === 'LKR' ? 'rs' : currency.toLowerCase();
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.endsWith('_minor')) out[`${k.slice(0, -'_minor'.length)}_${suffix}`] = minorToDecimal(v, currency);
    else out[k] = v;
  }
  return out;
}

/** Rows as CSV text with a BOM, money in rupees (see moneyColumns) — what downloadCsv saves. */
export function toCsv(input: Record<string, unknown>[]): string {
  const rows = input.map(moneyColumns);
  const keys = Array.from(rows.reduce((set, r) => { Object.keys(r).forEach((k) => set.add(k)); return set; }, new Set<string>()));
  const cell = (v: unknown): string => {
    if (v == null) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    // Spreadsheets execute cells that start with = + - @ (or a tab/CR) as
    // formulas — a recipient name of "=HYPERLINK(...)" would run on the
    // finance team's machine. Neutralise with a leading apostrophe.
    // A plain number ("-500.00") cannot run as a formula: leave it a number.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\n');
  return `﻿${body}`;
}

export function downloadCsv(input: Record<string, unknown>[], filename: string): void {
  if (input.length === 0) return;
  const blob = new Blob([toCsv(input)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `${filename}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

/** Saves a CSV the server already built (it carries its own BOM and header). */
export function downloadText(text: string, filename: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
