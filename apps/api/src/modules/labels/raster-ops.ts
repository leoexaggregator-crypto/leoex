/**
 * Small edits to a one-bit bitmap, after it has been rendered.
 *
 * Used for one thing: taking the carrier's own barcode and QR off the waybill
 * once they have been reprinted underneath at a size that scans. At 58 mm the
 * originals are too fine to read, so all they do is use ink and invite someone
 * to aim a scanner at the wrong mark. Everything else on the page — the
 * address, the routing code, the weight, the layout — is untouched.
 *
 * Nothing here reflows or redraws. A region is set to paper and, where that
 * leaves a whole band of the page blank, the blank rows are dropped so the
 * strip does not carry several centimetres of nothing.
 */

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Bitmap {
  readonly width: number;
  readonly height: number;
  /** Rows packed MSB-first, one bit per dot, 1 = ink. */
  readonly data: Buffer;
}

/** How much white to leave where a fully blank band was removed. One millimetre. */
const KEEP_GAP = 8;

/**
 * Erases the given regions and closes the gap they leave.
 *
 * A row is only dropped when it is blank right across the paper *and* it sits
 * inside a region that was erased. That is what keeps the address block: the
 * QR beside it is erased, but those rows still carry the address, so they are
 * not blank and they stay. The barcode band spans the full width, so its rows
 * do go.
 */
export function eraseRegions(page: Bitmap, rects: readonly Rect[], options: { gap?: number } = {}): Bitmap {
  const live = rects.filter((r) => r.width > 0 && r.height > 0);
  if (live.length === 0) return page;

  const bytesPerRow = Math.ceil(page.width / 8);
  const data = Buffer.from(page.data);
  const touched = new Uint8Array(page.height);

  for (const rect of live) {
    const x0 = Math.max(0, Math.floor(rect.x));
    const x1 = Math.min(page.width, Math.ceil(rect.x + rect.width));
    const y0 = Math.max(0, Math.floor(rect.y));
    const y1 = Math.min(page.height, Math.ceil(rect.y + rect.height));
    for (let y = y0; y < y1; y++) {
      touched[y] = 1;
      const base = y * bytesPerRow;
      for (let x = x0; x < x1; x++) data[base + (x >> 3)]! &= ~(0x80 >> (x & 7));
    }
  }

  const blank = (y: number): boolean => {
    const base = y * bytesPerRow;
    for (let i = 0; i < bytesPerRow; i++) if (data[base + i] !== 0) return false;
    return true;
  };

  const gap = options.gap ?? KEEP_GAP;
  const keep: number[] = [];
  let run = 0;
  for (let y = 0; y < page.height; y++) {
    if (touched[y] && blank(y)) {
      run += 1;
      if (run <= gap) keep.push(y);
    } else {
      run = 0;
      keep.push(y);
    }
  }
  if (keep.length === page.height) return { width: page.width, height: page.height, data };

  const out = Buffer.alloc(bytesPerRow * keep.length);
  keep.forEach((y, i) => { data.copy(out, i * bytesPerRow, y * bytesPerRow, (y + 1) * bytesPerRow); });
  return { width: page.width, height: keep.length, data: out };
}
