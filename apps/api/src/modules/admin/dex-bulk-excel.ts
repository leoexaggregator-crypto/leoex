import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { canonicalPhone } from '../../common/phone.js';
import { readZip, writeZip, type ZipEntry } from '../../common/xlsx-zip.js';

/**
 * Daraz Express "Fulfillment Order Import" — the bulk Excel their OMS
 * (oms-logistics.dex.lk) takes to create many parcels at once and print their
 * stickers.
 *
 * The template is DEX's own file, downloaded from the OMS, and it is filled in
 * place: their hidden sheets carry the dropdown lists the OMS validates
 * against (our sender addresses as DEX registered them, their province /
 * district / ward names), so a value that is not spelt exactly like an entry
 * in those lists is refused on upload. That is why the district and ward here
 * are looked up in the template, never copied from our own address.
 *
 * Columns (TEMP sheet, data from row 5):
 *   A order number     — our tracking number, so the OMS export ties back
 *   B sender address   — one of the template's registered senders
 *   C name  D phone    — phone in local form, max 10 digits
 *   E province  F district (required)  G ward (optional)  H street address
 *   I product  J unit price (whole rupees > 0)  K quantity
 *   L weight kg  M/N/O length/width/height cm
 *   P COD Y/N  Q COD amount  R fail-delivery storage Y/N  S delivery note
 */

/** The template that ships with the API. Replace the file when DEX adds sender addresses. */
export const DEX_TEMPLATE_PATH = fileURLToPath(new URL('../../../assets/dex/fulfillment-order-import.xlsx', import.meta.url));

/** The owner's choice (2026-10-15): every bulk parcel goes out under this sender. */
export const DEFAULT_DEX_SENDER = 'Magnum Xpress Courier gampaha';

/** The box DEX gets when the counter measured nothing — same as the API booking. */
const FALLBACK_CM = { length: 20, width: 15, height: 10 } as const;

const FIRST_DATA_ROW = 5;
const COLUMNS = 'ABCDEFGHIJKLMNOPQRS'.split('');

export interface DexTemplate {
  readonly senders: string[];
  /** Template district name → its province. */
  readonly districts: Map<string, string>;
  /** `province + district` → ward names. */
  readonly wards: Map<string, string[]>;
  readonly entries: ZipEntry[];
}

export interface DexBulkParcel {
  readonly trackingNumber: string;
  readonly sellerName: string;
  readonly recipientName: string;
  readonly phone: string;
  readonly line1: string;
  readonly line2: string | null;
  readonly cityName: string;
  readonly district: string | null;
  readonly weightGrams: number;
  readonly lengthCm: number | null;
  readonly widthCm: number | null;
  readonly heightCm: number | null;
  readonly pieces: number;
  readonly codMinor: bigint;
  readonly declaredMinor: bigint;
  readonly parcelType: string | null;
  readonly notes: string | null;
}

export type Cell = string | number | null;

export interface DexBulkRow {
  readonly trackingNumber: string;
  readonly cells: Cell[];
  /** Things the OMS will refuse, or that a person should look at before uploading. */
  readonly problems: string[];
  /** True when the OMS would refuse the row as it stands. */
  readonly blocking: boolean;
}

// ── Reading the template ───────────────────────────────────────────────────

const unxml = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');
const xml = (s: string) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Control characters are not allowed in XML 1.0 at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function sharedStrings(sst: string): string[] {
  return [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1]!)).join(''));
}

/** Every non-empty cell of a sheet as `A7 → value`. */
function sheetCells(sheetXml: string, ss: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[2] ?? '';
    const inner = m[3] ?? '';
    const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
    let value: string | null = null;
    if (/\bt="s"/.test(attrs) && v != null) value = ss[Number(v)] ?? null;
    else if (/\bt="inlineStr"/.test(attrs)) value = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1]!)).join('');
    else if (v != null) value = unxml(v);
    if (value != null && value !== '') out.set(m[1]!, value);
  }
  return out;
}

export function parseDexTemplate(buf: Buffer): DexTemplate {
  const entries = readZip(buf);
  const part = (name: string) => {
    const e = entries.find((x) => x.name === name);
    if (!e) throw new Error(`Not the DEX order import template: ${name} is missing`);
    return e.data.toString('utf8');
  };
  const workbook = part('xl/workbook.xml');
  const rels = part('xl/_rels/workbook.xml.rels');
  const ss = sharedStrings(part('xl/sharedStrings.xml'));
  const sheetPath = (sheet: string) => {
    const rid = new RegExp(`<sheet name="${sheet}"[^>]*r:id="([^"]+)"`).exec(workbook)?.[1];
    const target = rid ? new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels) : null;
    const t = target?.[1] ?? target?.[2];
    if (!t) throw new Error(`Not the DEX order import template: no ${sheet} sheet`);
    return `xl/${t.replace(/^\/?xl\//, '')}`;
  };
  const cells = (sheet: string) => sheetCells(part(sheetPath(sheet)), ss);

  // TEMP_hide!B6 holds how many senders follow from B7 (the dropdown is an OFFSET of it).
  const hide = cells('TEMP_hide');
  const senderCount = Number(hide.get('B6') ?? 0);
  const senders: string[] = [];
  for (let r = 7; r < 7 + senderCount; r++) {
    const s = hide.get(`B${r}`);
    if (s) senders.push(s);
  }

  const districts = new Map<string, string>();
  const cityList = cells('City_list');
  for (let r = 1; cityList.has(`A${r}`); r++) districts.set(cityList.get(`B${r}`)!, cityList.get(`A${r}`)!);

  const wards = new Map<string, string[]>();
  const postcodes = cells('Postcode_list');
  for (let r = 1; postcodes.has(`A${r}`); r++) {
    const key = postcodes.get(`A${r}`)!;
    const list = wards.get(key) ?? [];
    list.push(postcodes.get(`B${r}`)!);
    wards.set(key, list);
  }
  if (senders.length === 0 || districts.size === 0) throw new Error('Not the DEX order import template: its lists are empty');
  return { senders, districts, wards, entries };
}

export async function loadDexTemplate(path = DEX_TEMPLATE_PATH): Promise<DexTemplate> {
  return parseDexTemplate(await readFile(path));
}

// ── Matching our addresses to DEX's lists ──────────────────────────────────

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** The template's spelling of a sender, or null when DEX has no such sender registered. */
export function matchSender(t: DexTemplate, wanted: string): string | null {
  return t.senders.find((s) => norm(s) === norm(wanted)) ?? null;
}

/** Our spellings that differ from DEX's for the same district. */
const DISTRICT_ALIASES: Record<string, string> = { mullaitivu: 'mulativu', moneragala: 'monaragala' };

/** `colombo 5`, `Colombo-05`, `Colombo 05 - Havelock Town` → 5. */
function colomboNumber(city: string): number | null {
  const m = /^colombo\s*0?(\d{1,2})\b/.exec(norm(city));
  const n = m ? Number(m[1]) : NaN;
  return n >= 1 && n <= 15 ? n : null;
}

/**
 * DEX's district for one of our addresses. Colombo is two districts on their
 * side: the numbered city (1–15) and everything else in the district.
 */
export function matchDistrict(t: DexTemplate, district: string | null, city: string): string | null {
  const names = [...t.districts.keys()];
  const d = norm(district);
  if (d === 'colombo') {
    const want = colomboNumber(city) ? 'Colombo (1 - 15)' : 'Colombo - Greater';
    return names.find((n) => n === want) ?? null;
  }
  const wanted = DISTRICT_ALIASES[d] ?? d;
  const hit = names.find((n) => norm(n) === wanted);
  if (hit) return hit;
  // No district on the address: the town alone may name one.
  if (!d) {
    for (const [key, list] of t.wards) {
      if (list.some((w) => norm(w) === norm(city))) return names.find((n) => key === `${t.districts.get(n)}${n}`) ?? null;
    }
  }
  return null;
}

/** DEX's ward for our town (optional on their side), tried by name and then within the street address. */
export function matchWard(t: DexTemplate, district: string, city: string, address: string): string | null {
  const list = t.wards.get(`${t.districts.get(district) ?? ''}${district}`) ?? [];
  const c = norm(city);
  if (!c && !address) return null;
  const cn = colomboNumber(city);
  if (cn) return list.find((w) => colomboNumber(w) === cn) ?? null;
  const exact = list.find((w) => norm(w) === c);
  if (exact) return exact;
  // The town we hold may be a village DEX does not list, or only the district
  // town; the street address often names the real ward ("…, Habaraduwa, Galle").
  const words = ` ${norm(address)} `;
  const named = list.filter((w) => norm(w).length >= 5 && words.includes(` ${norm(w)} `));
  if (named.length) return named.sort((a, b) => b.length - a.length)[0]!;
  const town = list.find((w) => norm(w) === `${c} town`);
  if (town) return town;
  if (c.length >= 5) {
    const near = list.filter((w) => editDistance(norm(w), c) <= (c.length >= 8 ? 2 : 1));
    if (near.length === 1) return near[0]!;
  }
  return null;
}

// ── Building rows ──────────────────────────────────────────────────────────

const rupees = (minor: bigint) => Number(minor) / 100;
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

export function buildDexRow(t: DexTemplate, sender: string, p: DexBulkParcel): DexBulkRow {
  const problems: string[] = [];
  let blocking = false;
  const block = (why: string) => { problems.push(why); blocking = true; };

  const phone = canonicalPhone(p.phone);
  if (!phone) block(`Phone "${p.phone}" is not a 10-digit Sri Lankan number`);

  const address = [p.line1, p.line2].map((x) => (x ?? '').trim()).filter(Boolean).join(', ');
  if (norm(address).replace(/ /g, '').length < 5) block('Street address is too short for a rider to find');

  const district = matchDistrict(t, p.district, p.cityName);
  if (!district) block(`District "${p.district ?? ''}" is not one of DEX's districts`);
  const province = district ? (t.districts.get(district) ?? null) : null;
  const ward = district ? matchWard(t, district, p.cityName, address) : null;
  if (district && !ward) problems.push(`Town "${p.cityName}" is not in DEX's ward list — left blank (optional)`);
  // The town still travels in the street line, so the rider sees it either way.
  const street = ward && norm(address).includes(norm(ward)) ? address
    : norm(address).includes(norm(p.cityName)) ? address : [address, p.cityName].filter(Boolean).join(', ');

  const cod = p.codMinor > 0n;
  // DEX wants a whole-rupee value > 0: what the recipient pays, else what the seller declared.
  const value = Math.max(1, Math.round(rupees(p.codMinor > 0n ? p.codMinor : p.declaredMinor)));
  if (p.codMinor <= 0n && p.declaredMinor <= 0n) problems.push('No COD or declared value — unit price sent as Rs 1');

  if (p.weightGrams < 50) problems.push(`Weight is only ${p.weightGrams} g — check it was not typed in kg`);
  const kg = Math.max(0.001, Math.round(p.weightGrams) / 1000);
  const dims = [p.lengthCm, p.widthCm, p.heightCm].filter((d): d is number => d != null && d > 0);
  if (dims.some((d) => d < 3)) problems.push(`Size ${dims.join(' × ')} cm looks mistyped`);

  const note = [p.trackingNumber, p.sellerName, p.pieces > 1 ? `${p.pieces} pcs` : null, p.notes?.trim() || null]
    .filter(Boolean).join(' | ');
  const product = (p.parcelType?.trim() || p.notes?.trim() || 'Parcel');

  const cells: Cell[] = [
    p.trackingNumber,
    sender,
    clip(p.recipientName.trim() || 'Recipient', 200),
    phone ?? p.phone.replace(/\D/g, '').slice(0, 15),
    province,
    district,
    ward,
    clip(street, 500),
    clip(product, 200),
    value,
    1,
    kg,
    p.lengthCm && p.lengthCm > 0 ? p.lengthCm : FALLBACK_CM.length,
    p.widthCm && p.widthCm > 0 ? p.widthCm : FALLBACK_CM.width,
    p.heightCm && p.heightCm > 0 ? p.heightCm : FALLBACK_CM.height,
    cod ? 'Y' : 'N',
    cod ? rupees(p.codMinor) : null,
    'N',
    clip(note, 256),
  ];
  return { trackingNumber: p.trackingNumber, cells, problems, blocking };
}

// ── Writing the filled workbook ────────────────────────────────────────────

/** The template with `rows` written into TEMP from row 5; every other part untouched. */
export function fillDexTemplate(t: DexTemplate, rows: readonly Cell[][]): Buffer {
  const sstEntry = t.entries.find((e) => e.name === 'xl/sharedStrings.xml')!;
  let sst = sstEntry.data.toString('utf8');
  const ss = sharedStrings(sst);
  const added: string[] = [];
  const index = new Map(ss.map((s, i) => [s, i] as const));
  let refs = 0;
  const stringIndex = (s: string) => {
    refs++;
    let i = index.get(s);
    if (i === undefined) { i = ss.length + added.length; added.push(s); index.set(s, i); }
    return i;
  };

  const rowXml = rows.map((cells, n) => {
    const r = FIRST_DATA_ROW + n;
    const cs = cells.map((v, i) => {
      if (v == null || v === '') return '';
      const ref = `${COLUMNS[i]}${r}`;
      return typeof v === 'number'
        ? `<c r="${ref}"><v>${v}</v></c>`
        : `<c r="${ref}" t="s"><v>${stringIndex(v)}</v></c>`;
    }).join('');
    return `<row r="${r}">${cs}</row>`;
  }).join('');

  const sheetName = 'xl/worksheets/sheet1.xml';
  const sheetEntry = t.entries.find((e) => e.name === sheetName);
  if (!sheetEntry) throw new Error('Not the DEX order import template: TEMP sheet is missing');
  const last = FIRST_DATA_ROW + rows.length - 1;
  const sheet = sheetEntry.data.toString('utf8')
    // Drop anything already typed below the header, then append ours.
    .replace(/<row r="(\d+)"[^>]*>[\s\S]*?<\/row>/g, (m, r: string) => (Number(r) >= FIRST_DATA_ROW ? '' : m))
    .replace('</sheetData>', `${rowXml}</sheetData>`)
    .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:S${Math.max(4, last)}"/>`);

  if (added.length) {
    sst = sst
      .replace('</sst>', `${added.map((s) => `<si><t xml:space="preserve">${xml(s)}</t></si>`).join('')}</sst>`)
      .replace(/uniqueCount="\d+"/, `uniqueCount="${ss.length + added.length}"`)
      .replace(/(<sst[^>]*\s)count="(\d+)"/, (_, pre: string, c: string) => `${pre}count="${Number(c) + refs}"`);
  } else if (refs) {
    sst = sst.replace(/(<sst[^>]*\s)count="(\d+)"/, (_, pre: string, c: string) => `${pre}count="${Number(c) + refs}"`);
  }

  return writeZip(t.entries.map((e) =>
    e.name === sheetName ? { name: e.name, data: Buffer.from(sheet, 'utf8') }
      : e.name === sstEntry.name ? { name: e.name, data: Buffer.from(sst, 'utf8') }
        : e));
}
