/**
 * Code 128 subset B encoder.
 *
 * The label's primary element is a scannable barcode of our tracking number.
 * Subset B covers the full printable ASCII range, which is all `AVC-2026-000458`
 * needs; subset C would compress digit pairs but complicates nothing worth the
 * saving at this length.
 *
 * Pure: it emits module widths. Rendering to SVG or to a thermal printer's own
 * language is a separate concern.
 */

/** 107 symbol patterns, each a run of alternating bar/space module widths. */
const PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export const START_B = 104;
export const START_C = 105;
/** Switch to code set C / B mid-symbol (the "Code C" and "Code B" symbols). */
export const CODE_C = 99;
export const CODE_B = 100;
export const STOP = 106;

export class Code128Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Code128Error';
  }
}

export interface Code128Encoding {
  /** Symbol values including start, data, checksum and stop. */
  readonly symbols: readonly number[];
  /** Alternating bar/space widths in modules, starting with a bar. */
  readonly modules: readonly number[];
  readonly checksum: number;
  readonly totalModules: number;
  readonly text: string;
}

/** Code B maps printable ASCII 32..126 onto values 0..94. */
function valueOf(char: string): number {
  const code = char.charCodeAt(0);
  if (code < 32 || code > 126) {
    throw new Code128Error(
      `Character ${JSON.stringify(char)} (0x${code.toString(16)}) is outside Code 128 subset B`,
    );
  }
  return code - 32;
}

/**
 * Weighted modulo-103 checksum.
 *
 * The start symbol has weight 1, then data positions weight 1, 2, 3… This is
 * what lets a scanner reject a partial or smudged read rather than returning a
 * wrong tracking number, which on a parcel label matters more than it sounds.
 */
export function checksum(startCode: number, values: readonly number[]): number {
  let sum = startCode;
  values.forEach((value, index) => {
    sum += value * (index + 1);
  });
  return sum % 103;
}

export function encode(text: string): Code128Encoding {
  if (text.length === 0) throw new Code128Error('Cannot encode an empty string');

  const values = [...text].map(valueOf);
  const check = checksum(START_B, values);
  const symbols = [START_B, ...values, check, STOP];

  const modules: number[] = [];
  for (const symbol of symbols) {
    const pattern = PATTERNS[symbol];
    if (!pattern) throw new Code128Error(`No pattern for symbol ${symbol}`);
    for (const digit of pattern) modules.push(Number(digit));
  }

  return {
    symbols,
    modules,
    checksum: check,
    totalModules: modules.reduce((a, b) => a + b, 0),
    text,
  };
}

/**
 * The shortest Code 128 for a value: code set B for text, C for runs of digits.
 *
 * Set C packs two digits into one symbol. A carrier waybill ends in a long run
 * of digits — `LK-DM-DEX-031849787` — so the compact form is 211 modules where
 * plain set B is 244, and `DRZ-B-DM-00026213` is 189: narrow enough to lie
 * across a 58 mm roll at two dots a module, which plain B never is. Every
 * scanner that reads Code 128 reads set C; it is the same symbology.
 *
 * The usual switching rule: start in C on four or more leading digits, switch
 * into C for six or more in the middle or four or more at the end, and spend
 * an odd leading digit in B so the run pairs up.
 */
export function encodeCompact(text: string): Code128Encoding {
  if (text.length === 0) throw new Code128Error('Cannot encode an empty string');
  const chars = [...text];
  chars.forEach(valueOf);
  const digitsFrom = (i: number) => { let n = 0; while (i + n < chars.length && /\d/.test(chars[i + n]!)) n++; return n; };

  const values: number[] = [];
  let set: 'B' | 'C';
  let i = 0;
  const lead = digitsFrom(0);
  let start: number;
  if (lead >= 4 && (lead % 2 === 0 || lead >= 5)) { start = START_C; set = 'C'; } else { start = START_B; set = 'B'; }

  while (i < chars.length) {
    const run = digitsFrom(i);
    if (set === 'C') {
      if (run >= 2) { values.push(Number(chars[i]! + chars[i + 1]!)); i += 2; continue; }
      values.push(CODE_B); set = 'B';
      continue;
    }
    const atEnd = i + run === chars.length;
    if (run >= (atEnd ? 4 : 6)) {
      if (run % 2 === 1) { values.push(valueOf(chars[i]!)); i += 1; }
      values.push(CODE_C); set = 'C';
      continue;
    }
    values.push(valueOf(chars[i]!)); i += 1;
  }

  const check = checksum(start, values);
  const symbols = [start, ...values, check, STOP];
  const modules: number[] = [];
  for (const symbol of symbols) for (const digit of PATTERNS[symbol]!) modules.push(Number(digit));
  return { symbols, modules, checksum: check, totalModules: modules.reduce((a, b) => a + b, 0), text };
}

export interface BarcodeSvgOptions {
  readonly moduleWidth?: number;
  readonly height?: number;
  readonly quietZoneModules?: number;
  readonly showText?: boolean;
  readonly fontSize?: number;
  readonly barColor?: string;
  readonly background?: string;
  /**
   * Widest the barcode may be, in the same units as `moduleWidth`.
   *
   * Code 128 grows linearly with the payload, so a carrier waybill like
   * `LK-DM-DEX-031831167` needs 264 modules — 528px at the preferred module
   * width, on a label only 366px wide. Without a ceiling the bars simply run
   * off the paper and the parcel cannot be scanned at the hub. Given one, the
   * module width is reduced just enough to fit, which is always better than an
   * overflow: a narrower module still scans, a cropped barcode never does.
   */
  readonly maxWidth?: number;
}

/**
 * Renders to SVG.
 *
 * The quiet zone defaults to 10 modules because scanners need it and it is the
 * single most common reason a printed label fails to read.
 */
export function toSvg(text: string, options: BarcodeSvgOptions = {}): string {
  const {
    moduleWidth: preferredModuleWidth = 2,
    height = 60,
    quietZoneModules = 10,
    showText = true,
    fontSize = 12,
    barColor = '#000000',
    background = '#FFFFFF',
    maxWidth,
  } = options;

  const encoding = encode(text);
  const units = encoding.totalModules + quietZoneModules * 2;
  const moduleWidth = maxWidth ? Math.min(preferredModuleWidth, maxWidth / units) : preferredModuleWidth;
  const textHeight = showText ? fontSize + 6 : 0;
  const width = units * moduleWidth;
  const totalHeight = height + textHeight;

  const rects: string[] = [];
  let cursor = quietZoneModules;
  encoding.modules.forEach((moduleCount, index) => {
    const isBar = index % 2 === 0;
    if (isBar) {
      rects.push(
        `<rect x="${(cursor * moduleWidth).toFixed(2)}" y="0" ` +
          `width="${(moduleCount * moduleWidth).toFixed(2)}" height="${height}" fill="${barColor}"/>`,
      );
    }
    cursor += moduleCount;
  });

  const label = showText
    ? `<text x="${(width / 2).toFixed(2)}" y="${totalHeight - 3}" text-anchor="middle" ` +
      `font-family="monospace" font-size="${fontSize}" letter-spacing="1" fill="${barColor}">` +
      `${escapeXml(text)}</text>`
    : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(2)}" height="${totalHeight}" ` +
    `viewBox="0 0 ${width.toFixed(2)} ${totalHeight}" role="img" aria-label="Barcode ${escapeXml(text)}">` +
    `<rect width="100%" height="100%" fill="${background}"/>${rects.join('')}${label}</svg>`
  );
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Decodes an encoding back to its text.
 *
 * Exists so the encoder can be verified by round trip rather than by trusting a
 * hand-copied pattern table — a single transposed digit in that table would
 * produce labels that look right and scan wrong.
 */
export function decode(modules: readonly number[]): string {
  const symbols: number[] = [];
  let index = 0;
  while (index < modules.length) {
    const remaining = modules.length - index;
    const length = remaining === 7 ? 7 : 6;
    const pattern = modules.slice(index, index + length).join('');
    const symbol = PATTERNS.indexOf(pattern);
    if (symbol === -1) throw new Code128Error(`Unknown pattern "${pattern}" at module ${index}`);
    symbols.push(symbol);
    index += length;
  }

  const [start, ...rest] = symbols;
  if (start !== START_B && start !== START_C) throw new Code128Error(`Expected start B or C, got ${start}`);
  const stop = rest.pop();
  if (stop !== STOP) throw new Code128Error(`Expected stop (${STOP}), got ${stop}`);
  const check = rest.pop();
  if (check !== checksum(start, rest)) {
    throw new Code128Error(`Checksum mismatch: read ${check}, expected ${checksum(start, rest)}`);
  }
  let set = start === START_C ? 'C' : 'B';
  let out = '';
  for (const value of rest) {
    // 99 switches B to C, but inside C it is the digits "99".
    if (set === 'B' && value === CODE_C) { set = 'C'; continue; }
    if (set === 'C' && value === CODE_B) { set = 'B'; continue; }
    out += set === 'C' ? String(value).padStart(2, '0') : String.fromCharCode(value + 32);
  }
  return out;
}
