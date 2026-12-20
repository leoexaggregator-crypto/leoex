/**
 * A real, styled .xlsx built in the browser, no library: several sheets,
 * fonts, fills, borders, number formats (minus amounts in red), merged
 * title rows, frozen headers, column widths, SUM formulas and print setup.
 * Text is written inline, so there is no shared-strings table to keep in step.
 */
import { makeZip } from './zip';

export type XStyle =
  | 'title' | 'subtitle' | 'meta'
  | 'head' | 'headNum' | 'section'
  | 'text' | 'textB' | 'textSub' | 'hint'
  | 'int' | 'intB' | 'money' | 'moneyB'
  | 'totalText' | 'totalInt' | 'totalMoney'
  | 'good' | 'bad' | 'warnText' | 'warnMoney'
  | 'kpiLabel' | 'kpiValue' | 'kpiNote'
  | 'finalText' | 'finalMoney';

/** A cell: plain value, or value + style, or a formula with its cached value. */
export type XCell = null | string | number | { v: string | number; s?: XStyle; f?: string };

export interface XSheet {
  name: string;
  rows: XCell[][];
  /** Column widths in characters, from column A. */
  widths?: number[];
  /** Merged ranges such as "A1:F1". */
  merges?: string[];
  /** Rows and columns kept on screen while scrolling. */
  freeze?: { rows: number; cols: number };
  /** Row heights in points, by 0-based row index. */
  heights?: Record<number, number>;
  tab?: string;
  landscape?: boolean;
  /** Filter buttons on a header row, e.g. "A6:Q40". */
  autoFilter?: string;
}

const INK = 'FF111111', GOLD = 'FFC9A227', GOLD_SOFT = 'FFF7EDCB', RED = 'FFC62828', GREEN = 'FF1B7F3B',
  GREY = 'FF6B7280', LINE = 'FFE5E7EB', ROW = 'FFF4F5F7', RED_SOFT = 'FFFDECEC', WHITE = 'FFFFFFFF';

interface Spec {
  font?: { b?: boolean; i?: boolean; sz?: number; color?: string };
  fill?: string;
  fmt?: number;
  h?: 'left' | 'right' | 'center';
  wrap?: boolean;
  indent?: number;
  border?: 'bottom' | 'top' | 'topThick' | 'box';
}

const MONEY = 164, INT = 165;
const SPECS: Record<XStyle, Spec> = {
  title: { font: { b: true, sz: 18, color: WHITE }, fill: INK },
  subtitle: { font: { sz: 11, color: GOLD, b: true }, fill: INK },
  meta: { font: { i: true, sz: 9, color: GREY } },
  head: { font: { b: true, color: WHITE }, fill: INK, wrap: true },
  headNum: { font: { b: true, color: WHITE }, fill: INK, h: 'right', wrap: true },
  section: { font: { b: true, color: INK }, fill: GOLD_SOFT, border: 'bottom' },
  text: { border: 'bottom' },
  textB: { font: { b: true }, border: 'bottom' },
  textSub: { font: { color: GREY }, indent: 2, border: 'bottom' },
  hint: { font: { i: true, sz: 9, color: GREY }, wrap: true, border: 'bottom' },
  int: { fmt: INT, border: 'bottom' },
  intB: { fmt: INT, font: { b: true }, border: 'bottom' },
  money: { fmt: MONEY, border: 'bottom' },
  moneyB: { fmt: MONEY, font: { b: true }, border: 'bottom' },
  totalText: { font: { b: true }, fill: ROW, border: 'topThick' },
  totalInt: { fmt: INT, font: { b: true }, fill: ROW, border: 'topThick' },
  totalMoney: { fmt: MONEY, font: { b: true }, fill: ROW, border: 'topThick' },
  good: { fmt: MONEY, font: { b: true, color: GREEN }, border: 'bottom' },
  bad: { fmt: MONEY, font: { b: true, color: RED }, border: 'bottom' },
  warnText: { font: { b: true, color: RED }, fill: RED_SOFT, border: 'bottom' },
  warnMoney: { fmt: MONEY, font: { b: true, color: RED }, fill: RED_SOFT, border: 'bottom' },
  kpiLabel: { font: { sz: 9, color: GREY, b: true }, fill: ROW, border: 'box' },
  kpiValue: { fmt: MONEY, font: { b: true, sz: 16 }, fill: ROW, border: 'box', h: 'left' },
  kpiNote: { font: { sz: 9, color: GREY }, fill: ROW, border: 'box', wrap: true },
  finalText: { font: { b: true, sz: 13, color: WHITE }, fill: INK },
  finalMoney: { fmt: MONEY, font: { b: true, sz: 13, color: GOLD }, fill: INK },
};

const esc = (s: string) => s
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const colName = (i: number): string => {
  let n = i + 1, s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
};

function stylesXml(): { xml: string; index: Record<XStyle, number> } {
  const fonts: string[] = ['<font><sz val="10"/><name val="Calibri"/></font>'];
  const fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const fontKey = new Map<string, number>(), fillKey = new Map<string, number>(), borderKey = new Map<string, number>();
  const xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const index = {} as Record<XStyle, number>;

  const fontId = (f: Spec['font']) => {
    const xml = `<font>${f?.b ? '<b/>' : ''}${f?.i ? '<i/>' : ''}<sz val="${f?.sz ?? 10}"/>${f?.color ? `<color rgb="${f.color}"/>` : ''}<name val="Calibri"/></font>`;
    if (!fontKey.has(xml)) { fontKey.set(xml, fonts.length); fonts.push(xml); }
    return fontKey.get(xml)!;
  };
  const fillId = (rgb?: string) => {
    if (!rgb) return 0;
    if (!fillKey.has(rgb)) { fillKey.set(rgb, fills.length); fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`); }
    return fillKey.get(rgb)!;
  };
  const borderId = (b?: Spec['border']) => {
    if (!b) return 0;
    const thin = `style="thin"><color rgb="${LINE}"/>`;
    const xml = b === 'bottom' ? `<border><left/><right/><top/><bottom ${thin}</bottom><diagonal/></border>`
      : b === 'top' ? `<border><left/><right/><top ${thin}</top><bottom/><diagonal/></border>`
        : b === 'topThick' ? `<border><left/><right/><top style="medium"><color rgb="${INK}"/></top><bottom ${thin}</bottom><diagonal/></border>`
          : `<border><left ${thin}</left><right ${thin}</right><top ${thin}</top><bottom ${thin}</bottom><diagonal/></border>`;
    if (!borderKey.has(xml)) { borderKey.set(xml, borders.length); borders.push(xml); }
    return borderKey.get(xml)!;
  };

  for (const [name, s] of Object.entries(SPECS) as [XStyle, Spec][]) {
    const align = s.h || s.wrap || s.indent
      ? `<alignment vertical="center"${s.h ? ` horizontal="${s.h}"` : ''}${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/>`
      : '<alignment vertical="center"/>';
    index[name] = xfs.length;
    xfs.push(`<xf numFmtId="${s.fmt ?? 0}" fontId="${fontId(s.font)}" fillId="${fillId(s.fill)}" borderId="${borderId(s.border)}" xfId="0"`
      + `${s.fmt ? ' applyNumberFormat="1"' : ''} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`);
  }

  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<numFmts count="2"><numFmt numFmtId="${MONEY}" formatCode="#,##0.00;[Red]\\-#,##0.00;\\-"/><numFmt numFmtId="${INT}" formatCode="#,##0"/></numFmts>`
    + `<fonts count="${fonts.length}">${fonts.join('')}</fonts>`
    + `<fills count="${fills.length}">${fills.join('')}</fills>`
    + `<borders count="${borders.length}">${borders.join('')}</borders>`
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';
  return { xml, index };
}

function sheetXml(sh: XSheet, idx: Record<XStyle, number>): string {
  const rowsXml = sh.rows.map((row, r) => {
    const cells = row.map((c, ci) => {
      if (c === null || c === undefined) return '';
      const ref = `${colName(ci)}${r + 1}`;
      const o = typeof c === 'object' ? c : { v: c };
      const s = o.s ? ` s="${idx[o.s]}"` : '';
      if (o.f) return `<c r="${ref}"${s}><f>${esc(o.f)}</f>${typeof o.v === 'number' ? `<v>${o.v}</v>` : ''}</c>`;
      if (typeof o.v === 'number' && Number.isFinite(o.v)) return `<c r="${ref}"${s}><v>${o.v}</v></c>`;
      const text = String(o.v);
      return text === '' ? (s ? `<c r="${ref}"${s}/>` : '') : `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
    }).join('');
    const h = sh.heights?.[r];
    return `<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  const fz = sh.freeze && (sh.freeze.rows || sh.freeze.cols)
    ? `<pane${sh.freeze.cols ? ` xSplit="${sh.freeze.cols}"` : ''}${sh.freeze.rows ? ` ySplit="${sh.freeze.rows}"` : ''} topLeftCell="${colName(sh.freeze.cols)}${sh.freeze.rows + 1}" activePane="${sh.freeze.rows && sh.freeze.cols ? 'bottomRight' : sh.freeze.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
    : '';
  const cols = sh.widths?.length ? `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const merges = sh.merges?.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheetPr>${sh.tab ? `<tabColor rgb="${sh.tab}"/>` : ''}<pageSetUpPr fitToPage="1"/></sheetPr>`
    + `<sheetViews><sheetView workbookViewId="0" showGridLines="0">${fz}</sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="16"/>'
    + cols + `<sheetData>${rowsXml}</sheetData>` + (sh.autoFilter ? `<autoFilter ref="${sh.autoFilter}"/>` : '') + merges
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + `<pageSetup paperSize="9" orientation="${sh.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>`
    + '</worksheet>';
}

/** Sheet names Excel accepts: 31 characters, none of []:*?/\ , unique. */
function sheetNames(sheets: XSheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    let n = s.name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${i + 1}`;
    used.add(n.toLowerCase());
    return n;
  });
}

export function makeXlsx(sheets: XSheet[]): Uint8Array {
  const { xml: styles, index } = stylesXml();
  const names = sheetNames(sheets);
  const files = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '</Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<bookViews><workbookView activeTab="0"/></bookViews><sheets>'
      + names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
      + '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + '</Relationships>' },
    { name: 'xl/styles.xml', data: styles },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s, index) })),
  ];
  return makeZip(files);
}

export function downloadXlsx(sheets: XSheet[], filename: string): void {
  const url = URL.createObjectURL(new Blob([makeXlsx(sheets).buffer as ArrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
