/**
 * Every shop's bank details as a CSV for Excel — the paying-out sheet.
 *
 * Full account numbers leave the vault only here, only for a Super Admin with
 * a verified authenticator login, and every download is audit-logged (see
 * AdminFinanceController.bankDetailsCsv). Owner decision, 2026-12-14.
 */

export interface BankExportRow {
  sellerId: number;
  shop: string;
  owner: string | null;
  status: string;
  bank: string;
  branch: string | null;
  holder: string;
  /** Decrypted, digits as the shop typed them. */
  accountNo: string;
  primary: boolean;
  verified: boolean;
  /** Account-statement closing: negative = the shop owes LEOEX, positive = LEOEX owes the shop. Null if it could not be read. */
  payableNowMinor: bigint | null;
}

const text = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Shop names are typed by sellers: a leading = + - @ would run as a formula.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * An account number Excel keeps exactly: as ="00123…", so leading zeros stay
 * and a 16-digit number is not turned into 1.23E+15. Only plain digits are
 * written this way; anything else goes out as ordinary text.
 */
const accountCell = (v: string) => (/^\d{1,40}$/.test(v) ? `"=""${v}"""` : text(v));

const rupees = (minor: bigint) => {
  const neg = minor < 0n; const a = neg ? -minor : minor;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};

export function bankDetailsCsv(rows: BankExportRow[]): string {
  const header = ['Shop ID', 'Shop', 'Owner', 'Shop status', 'Bank', 'Branch', 'Account holder', 'Account number',
    'Main account', 'Verified by LEOEX', 'Balance today', 'Balance today (Rs)'];
  const lines = rows.map((r) => {
    const v = r.payableNowMinor;
    const where = v == null ? 'not available' : v < 0n ? 'Shop owes LEOEX' : v > 0n ? 'LEOEX pays shop' : 'Settled';
    return [
      text(r.sellerId), text(r.shop), text(r.owner), text(r.status.toLowerCase()), text(r.bank), text(r.branch),
      text(r.holder), accountCell(r.accountNo), r.primary ? 'Yes' : 'No', r.verified ? 'Yes' : 'No',
      text(where), v == null ? '' : rupees(v < 0n ? -v : v),
    ].join(',');
  });
  // BOM so Excel reads Sinhala/Tamil names as UTF-8.
  return '﻿' + [header.map(text).join(','), ...lines].join('\r\n') + '\r\n';
}
