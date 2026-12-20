/**
 * QR Code encoder (ISO/IEC 18004), model 2, versions 1–10.
 *
 * The label carries two codes of the same tracking number: a Code 128 barcode
 * for the linear scanners on a sorting belt, and this QR for the phone in a
 * rider's hand. A rider photographing a label with the courier app must get the
 * tracking number without typing it, and the barcode alone does not give them
 * that — phone cameras read 2-D codes far more reliably than 1-D ones.
 *
 * Versions stop at 10 (up to 213 bytes at EC level M) deliberately. A label QR
 * carries a tracking number and at most a short routing hint; anything that
 * does not fit in 213 bytes is a payload bug, not a version-table gap, and
 * `QrError` says so rather than silently printing a code too dense for a 203
 * dpi thermal head to resolve.
 *
 * Pure: it emits a boolean matrix. Rendering to SVG is a separate concern, the
 * same split `code128.ts` makes.
 */

export type QrErrorCorrection = 'L' | 'M' | 'Q' | 'H';
export type QrMode = 'numeric' | 'alphanumeric' | 'byte';

export class QrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QrError';
  }
}

/** Total codewords (data + error correction) per version, index = version - 1. */
const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346] as const;

/**
 * Block structure per version and EC level:
 * `[ecCodewordsPerBlock, group1Blocks, group2Blocks]`.
 *
 * Group 2 blocks hold exactly one more data codeword than group 1 blocks — the
 * standard's way of spreading an uneven division across blocks.
 */
const EC_BLOCKS: Readonly<Record<QrErrorCorrection, readonly (readonly [number, number, number])[]>> = {
  L: [[7, 1, 0], [10, 1, 0], [15, 1, 0], [20, 1, 0], [26, 1, 0], [18, 2, 0], [20, 2, 0], [24, 2, 0], [30, 2, 0], [18, 2, 2]],
  M: [[10, 1, 0], [16, 1, 0], [26, 1, 0], [18, 2, 0], [24, 2, 0], [16, 4, 0], [18, 4, 0], [22, 2, 2], [22, 3, 2], [26, 4, 1]],
  Q: [[13, 1, 0], [22, 1, 0], [18, 2, 0], [26, 2, 0], [18, 2, 2], [24, 4, 0], [18, 2, 4], [22, 4, 2], [20, 4, 4], [24, 6, 2]],
  H: [[17, 1, 0], [28, 1, 0], [22, 2, 0], [16, 4, 0], [22, 2, 2], [28, 4, 0], [26, 4, 1], [26, 4, 2], [24, 4, 4], [28, 6, 2]],
};

/** Alignment pattern centre coordinates per version, index = version - 1. */
const ALIGNMENT_CENTRES: readonly (readonly number[])[] = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

/** Bits of padding after the interleaved codewords, per version. */
const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0] as const;

/** Two-bit EC level indicator used in the format information. */
const EC_INDICATOR: Readonly<Record<QrErrorCorrection, number>> = { L: 0b01, M: 0b00, Q: 0b11, H: 0b10 };

const MODE_INDICATOR: Readonly<Record<QrMode, number>> = { numeric: 0b0001, alphanumeric: 0b0010, byte: 0b0100 };

const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/** Character count indicator width. Versions 1–9 and 10–26 differ. */
function countBits(mode: QrMode, version: number): number {
  const small = version <= 9;
  if (mode === 'numeric') return small ? 10 : 12;
  if (mode === 'alphanumeric') return small ? 9 : 11;
  return small ? 8 : 16;
}

// ---------------------------------------------------------------------------
// GF(256) arithmetic for Reed–Solomon, primitive polynomial 0x11D.
// ---------------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a]! + LOG[b]!]!;
}

/** Generator polynomial for `degree` error correction codewords. */
function generatorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      // Multiply by (x + a^i): the shifted term keeps its index, the scaled
      // term moves one place down in this descending-power layout.
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly;
}

function reedSolomon(data: readonly number[], ecCount: number): number[] {
  const gen = generatorPoly(ecCount);
  const remainder = new Array<number>(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0]!;
    remainder.shift();
    remainder.push(0);
    for (let i = 0; i < ecCount; i += 1) {
      remainder[i] = remainder[i]! ^ gfMul(gen[i + 1]!, factor);
    }
  }
  return remainder;
}

// ---------------------------------------------------------------------------
// Segment encoding
// ---------------------------------------------------------------------------

/**
 * Picks the tightest mode the whole payload fits in.
 *
 * A tracking number such as `AVC-2026-000458` is entirely inside the
 * alphanumeric set, which is why our numbers are uppercase with hyphens: the
 * same string in byte mode needs a version or two more, and every extra version
 * is finer modules on a thermal print.
 */
export function bestMode(text: string): QrMode {
  if (/^[0-9]+$/.test(text)) return 'numeric';
  if ([...text].every((c) => ALPHANUMERIC.includes(c))) return 'alphanumeric';
  return 'byte';
}

class BitBuffer {
  private readonly bits: number[] = [];

  push(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i -= 1) this.bits.push((value >>> i) & 1);
  }

  get length(): number {
    return this.bits.length;
  }

  padToBytes(): number[] {
    while (this.bits.length % 8 !== 0) this.bits.push(0);
    const bytes: number[] = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | this.bits[i + j]!;
      bytes.push(byte);
    }
    return bytes;
  }
}

function encodeSegment(text: string, mode: QrMode, version: number): BitBuffer {
  const buffer = new BitBuffer();
  buffer.push(MODE_INDICATOR[mode], 4);

  if (mode === 'byte') {
    const bytes = [...new TextEncoder().encode(text)];
    buffer.push(bytes.length, countBits(mode, version));
    for (const byte of bytes) buffer.push(byte, 8);
    return buffer;
  }

  buffer.push(text.length, countBits(mode, version));

  if (mode === 'numeric') {
    for (let i = 0; i < text.length; i += 3) {
      const group = text.slice(i, i + 3);
      buffer.push(Number(group), group.length * 3 + 1);
    }
    return buffer;
  }

  for (let i = 0; i < text.length; i += 2) {
    const first = ALPHANUMERIC.indexOf(text[i]!);
    if (i + 1 < text.length) {
      buffer.push(first * 45 + ALPHANUMERIC.indexOf(text[i + 1]!), 11);
    } else {
      buffer.push(first, 6);
    }
  }
  return buffer;
}

function dataCodewordCount(version: number, ec: QrErrorCorrection): number {
  const [ecPerBlock, g1, g2] = EC_BLOCKS[ec][version - 1]!;
  return TOTAL_CODEWORDS[version - 1]! - ecPerBlock * (g1 + g2);
}

/** Smallest version whose data capacity holds the payload at this EC level. */
function chooseVersion(text: string, mode: QrMode, ec: QrErrorCorrection): number {
  for (let version = 1; version <= TOTAL_CODEWORDS.length; version += 1) {
    if (encodeSegment(text, mode, version).length <= dataCodewordCount(version, ec) * 8) return version;
  }
  throw new QrError(
    `Payload of ${text.length} characters does not fit in a version ${TOTAL_CODEWORDS.length} QR at EC level ${ec}. ` +
      'A label QR carries a tracking number, not a document.',
  );
}

/** Terminator, byte alignment, and the standard alternating pad bytes. */
function toCodewords(text: string, mode: QrMode, version: number, ec: QrErrorCorrection): number[] {
  const capacity = dataCodewordCount(version, ec);
  const buffer = encodeSegment(text, mode, version);
  // The terminator is truncated rather than dropped when it does not fit.
  const terminator = Math.min(4, capacity * 8 - buffer.length);
  if (terminator > 0) buffer.push(0, terminator);
  const codewords = buffer.padToBytes();
  const pads = [0xec, 0x11];
  for (let i = 0; codewords.length < capacity; i += 1) codewords.push(pads[i % 2]!);
  return codewords;
}

/** Splits into blocks, computes error correction, and interleaves. */
function interleave(codewords: readonly number[], version: number, ec: QrErrorCorrection): number[] {
  const [ecPerBlock, g1, g2] = EC_BLOCKS[ec][version - 1]!;
  const shortLength = Math.floor(codewords.length / (g1 + g2));

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let cursor = 0;
  for (let i = 0; i < g1 + g2; i += 1) {
    const length = i < g1 ? shortLength : shortLength + 1;
    const block = codewords.slice(cursor, cursor + length);
    cursor += length;
    dataBlocks.push(block);
    ecBlocks.push(reedSolomon(block, ecPerBlock));
  }

  const out: number[] = [];
  for (let i = 0; i < shortLength + 1; i += 1) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]!);
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i]!);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Matrix construction
// ---------------------------------------------------------------------------

const MASK_FUNCTIONS: readonly ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

interface Canvas {
  readonly size: number;
  readonly modules: boolean[][];
  readonly reserved: boolean[][];
}

function newCanvas(version: number): Canvas {
  const size = version * 4 + 17;
  return {
    size,
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    reserved: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
}

function set(canvas: Canvas, row: number, col: number, dark: boolean, reserve = true): void {
  if (row < 0 || col < 0 || row >= canvas.size || col >= canvas.size) return;
  canvas.modules[row]![col] = dark;
  if (reserve) canvas.reserved[row]![col] = true;
}

function drawFinder(canvas: Canvas, row: number, col: number): void {
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const inRing = (r === 0 || r === 6) && c >= 0 && c <= 6;
      const inSide = (c === 0 || c === 6) && r >= 0 && r <= 6;
      const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      set(canvas, row + r, col + c, inRing || inSide || inCore);
    }
  }
}

function drawAlignment(canvas: Canvas, version: number): void {
  const centres = ALIGNMENT_CENTRES[version - 1]!;
  const last = canvas.size - 8;
  for (const row of centres) {
    for (const col of centres) {
      // The three positions occupied by finder patterns carry no alignment mark.
      if ((row <= 8 && col <= 8) || (row <= 8 && col >= last) || (row >= last && col <= 8)) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          set(canvas, row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
        }
      }
    }
  }
}

function drawFunctionPatterns(canvas: Canvas, version: number): void {
  drawFinder(canvas, 0, 0);
  drawFinder(canvas, 0, canvas.size - 7);
  drawFinder(canvas, canvas.size - 7, 0);
  drawAlignment(canvas, version);

  for (let i = 8; i < canvas.size - 8; i += 1) {
    set(canvas, 6, i, i % 2 === 0);
    set(canvas, i, 6, i % 2 === 0);
  }

  // The dark module. Fixed, always set, and its absence is a classic silent
  // failure: most scanners still read the code, a few reject it outright.
  set(canvas, canvas.size - 8, 8, true);

  // Reserve the format information areas; the bits go in once the mask is known.
  // Index 6 is skipped in both directions: those two cells belong to the timing
  // patterns, and overwriting them yields a code that most scanners still read
  // and a few reject, which is the worst kind of bug to find in production.
  for (let i = 0; i < 9; i += 1) {
    if (i === 6) continue;
    set(canvas, 8, i, false);
    set(canvas, i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    set(canvas, 8, canvas.size - 1 - i, false);
    set(canvas, canvas.size - 1 - i, 8, false);
  }
  set(canvas, canvas.size - 8, 8, true);

  if (version >= 7) {
    const bits = versionInformation(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >> i) & 1) === 1;
      const row = Math.floor(i / 3);
      const col = canvas.size - 11 + (i % 3);
      set(canvas, row, col, dark);
      set(canvas, col, row, dark);
    }
  }
}

/** BCH(18,6) version information, versions 7 and up. */
function versionInformation(version: number): number {
  let remainder = version;
  for (let i = 0; i < 12; i += 1) {
    remainder = (remainder << 1) ^ ((remainder >> 11) * 0x1f25);
  }
  return (version << 12) | remainder;
}

/** BCH(15,5) format information, masked with the standard constant. */
export function formatInformation(ec: QrErrorCorrection, mask: number): number {
  const data = (EC_INDICATOR[ec] << 3) | mask;
  let remainder = data;
  for (let i = 0; i < 10; i += 1) {
    remainder = (remainder << 1) ^ ((remainder >> 9) * 0x537);
  }
  return ((data << 10) | remainder) ^ 0x5412;
}

function drawFormat(canvas: Canvas, ec: QrErrorCorrection, mask: number): void {
  const bits = formatInformation(ec, mask);
  // Bit 0 is the least significant. Copy one runs down column 8 and then left
  // along row 8; copy two runs up column 8 from the bottom and then right along
  // row 8. Two copies because losing the format information loses the whole
  // code, mask and all.
  for (let i = 0; i < 15; i += 1) {
    const dark = ((bits >> i) & 1) === 1;
    if (i < 6) set(canvas, i, 8, dark);
    else if (i === 6) set(canvas, 7, 8, dark);
    else if (i === 7) set(canvas, 8, 8, dark);
    else if (i === 8) set(canvas, 8, 7, dark);
    else set(canvas, 8, 14 - i, dark);

    if (i < 8) set(canvas, 8, canvas.size - 1 - i, dark);
    else set(canvas, canvas.size - 15 + i, 8, dark);
  }
  set(canvas, canvas.size - 8, 8, true);
}

/** Places the interleaved codewords in the standard upward/downward zigzag. */
function placeData(canvas: Canvas, codewords: readonly number[], remainder: number): void {
  const bits: number[] = [];
  for (const byte of codewords) for (let i = 7; i >= 0; i -= 1) bits.push((byte >> i) & 1);
  for (let i = 0; i < remainder; i += 1) bits.push(0);

  let index = 0;
  let upward = true;
  for (let col = canvas.size - 1; col > 0; col -= 2) {
    // Column 6 is the vertical timing pattern and is skipped entirely.
    const right = col <= 6 ? col - 1 : col;
    for (let step = 0; step < canvas.size; step += 1) {
      const row = upward ? canvas.size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (canvas.reserved[row]![c]) continue;
        canvas.modules[row]![c] = index < bits.length && bits[index] === 1;
        index += 1;
      }
    }
    upward = !upward;
  }
}

function applyMask(canvas: Canvas, mask: number): boolean[][] {
  const fn = MASK_FUNCTIONS[mask]!;
  return canvas.modules.map((row, r) =>
    row.map((dark, c) => (canvas.reserved[r]![c] ? dark : dark !== fn(r, c))));
}

/**
 * The standard's four penalty rules.
 *
 * Scoring exists so the chosen mask does not accidentally produce a pattern a
 * scanner mistakes for a finder, or a large blank field that defeats its
 * thresholding. Lowest score wins.
 */
export function penalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let score = 0;

  // Rule 1: runs of five or more same-coloured modules in a row or column.
  for (let i = 0; i < size; i += 1) {
    for (const line of [modules[i]!, modules.map((row) => row[i]!)]) {
      let run = 1;
      for (let j = 1; j < size; j += 1) {
        if (line[j] === line[j - 1]) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
  }

  // Rule 2: every 2x2 block of one colour.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r]![c];
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) score += 3;
    }
  }

  // Rule 3: the 1:1:3:1:1 finder-like pattern with a four-module quiet run.
  const finder = [true, false, true, true, true, false, true];
  const light = [false, false, false, false];
  const matches = (line: readonly boolean[], at: number, pattern: readonly boolean[]) =>
    pattern.every((v, k) => line[at + k] === v);
  for (let i = 0; i < size; i += 1) {
    for (const line of [modules[i]!, modules.map((row) => row[i]!)]) {
      for (let j = 0; j + 7 <= size; j += 1) {
        if (!matches(line, j, finder)) continue;
        const before = j >= 4 && matches(line, j - 4, light);
        const after = j + 11 <= size && matches(line, j + 7, light);
        if (before || after) score += 40;
      }
    }
  }

  // Rule 4: deviation of the overall dark ratio from 50%.
  const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;

  return score;
}

export interface QrOptions {
  readonly errorCorrection?: QrErrorCorrection;
  readonly mode?: QrMode;
  readonly minVersion?: number;
  /** Forces a mask instead of choosing by penalty. For tests and golden vectors. */
  readonly mask?: number;
}

export interface QrCode {
  readonly version: number;
  readonly size: number;
  readonly errorCorrection: QrErrorCorrection;
  readonly mode: QrMode;
  readonly mask: number;
  /** `modules[row][col]`, row 0 at the top. Excludes the quiet zone. */
  readonly modules: readonly (readonly boolean[])[];
  readonly text: string;
}

export function encodeQr(text: string, options: QrOptions = {}): QrCode {
  if (text.length === 0) throw new QrError('Cannot encode an empty string');
  const ec = options.errorCorrection ?? 'M';
  const mode = options.mode ?? bestMode(text);
  const RANK: Readonly<Record<QrMode, number>> = { numeric: 0, alphanumeric: 1, byte: 2 };
  if (RANK[mode] < RANK[bestMode(text)]) {
    throw new QrError(`${JSON.stringify(text)} contains characters outside ${mode} mode`);
  }

  const version = Math.max(chooseVersion(text, mode, ec), options.minVersion ?? 1);
  if (version > TOTAL_CODEWORDS.length) throw new QrError(`Version ${version} is beyond this encoder's range`);

  const codewords = interleave(toCodewords(text, mode, version, ec), version, ec);

  const build = (mask: number): boolean[][] => {
    const canvas = newCanvas(version);
    drawFunctionPatterns(canvas, version);
    placeData(canvas, codewords, REMAINDER_BITS[version - 1]!);
    const masked = applyMask(canvas, mask);
    const out: Canvas = { size: canvas.size, modules: masked, reserved: canvas.reserved };
    drawFormat(out, ec, mask);
    return out.modules;
  };

  let mask = options.mask ?? 0;
  let modules = build(mask);
  if (options.mask === undefined) {
    let best = penalty(modules);
    for (let candidate = 1; candidate < 8; candidate += 1) {
      const trial = build(candidate);
      const score = penalty(trial);
      if (score < best) {
        best = score;
        mask = candidate;
        modules = trial;
      }
    }
  }

  return { version, size: version * 4 + 17, errorCorrection: ec, mode, mask, modules, text };
}

export interface QrSvgOptions extends QrOptions {
  readonly moduleSize?: number;
  readonly quietZoneModules?: number;
  readonly darkColor?: string;
  readonly background?: string;
  readonly ariaLabel?: string;
  /**
   * Widest the finished code may be, quiet zone included, in the same units as
   * `moduleSize`.
   *
   * A QR grows in steps as the payload crosses a version boundary, so a fixed
   * module size cannot promise a fixed footprint the way it can for a fixed
   * payload. Given a ceiling the module size shrinks to meet it — the same
   * bargain `toSvg` makes for the barcode, and for the same reason: a code that
   * overruns the space it was given is a code nobody can scan.
   */
  readonly maxSide?: number;
}

/**
 * Renders to SVG.
 *
 * The quiet zone is four modules — the standard's minimum, and the same reason
 * the barcode reserves one: a QR printed hard against a box edge or another
 * element on the label is the usual cause of a code that looks fine and will
 * not read.
 *
 * Adjacent dark modules are emitted as merged horizontal runs rather than one
 * rect each. A version 4 code is 559 rects unmerged, and Chromium's PDF
 * rasteriser leaves hairline seams between abutting rects that a 203 dpi
 * thermal head prints as white lines through the code.
 */
export function qrToSvg(text: string, options: QrSvgOptions = {}): string {
  const {
    moduleSize: preferredModuleSize = 4,
    quietZoneModules = 4,
    darkColor = '#000000',
    background = '#FFFFFF',
    ariaLabel,
    maxSide,
  } = options;

  const qr = encodeQr(text, options);
  const span = qr.size + quietZoneModules * 2;
  const moduleSize = maxSide ? Math.min(preferredModuleSize, maxSide / span) : preferredModuleSize;
  const side = span * moduleSize;

  // Fitting to `maxSide` makes the module size fractional, so coordinates are
  // trimmed to three decimals — enough that no seam opens between runs, short
  // enough that an integer module size still prints as "8" and not "8.000".
  const n = (value: number): string => String(Number(value.toFixed(3)));

  const rects: string[] = [];
  qr.modules.forEach((row, r) => {
    let start = -1;
    for (let c = 0; c <= qr.size; c += 1) {
      const dark = c < qr.size && row[c] === true;
      if (dark && start === -1) start = c;
      if (!dark && start !== -1) {
        rects.push(
          `<rect x="${n((start + quietZoneModules) * moduleSize)}" y="${n((r + quietZoneModules) * moduleSize)}" ` +
            `width="${n((c - start) * moduleSize)}" height="${n(moduleSize)}"/>`,
        );
        start = -1;
      }
    }
  });

  const label = (ariaLabel ?? `QR code ${text}`)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(side)}" height="${n(side)}" ` +
    `viewBox="0 0 ${n(side)} ${n(side)}" shape-rendering="crispEdges" role="img" aria-label="${label}">` +
    `<rect width="100%" height="100%" fill="${background}"/>` +
    `<g fill="${darkColor}">${rects.join('')}</g></svg>`
  );
}
