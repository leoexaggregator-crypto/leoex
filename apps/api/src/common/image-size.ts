/**
 * Pixel size of a JPG, PNG or WEBP, read from the file's own header.
 *
 * Enough to check that an uploaded banner has the shape the apps lay out for,
 * without pulling an image library onto the server. Returns null for anything
 * it cannot read — the caller treats that as "not an image we accept".
 */
export interface ImageSize { readonly width: number; readonly height: number }

export function imageSize(b: Buffer): ImageSize | null {
  // PNG: 8-byte signature, then IHDR with width and height.
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') {
    return ok(b.readUInt32BE(16), b.readUInt32BE(20));
  }
  // JPEG: walk the segments to the first start-of-frame.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const marker = b[i + 1]!;
      if (marker === 0xff) { i += 1; continue; }
      // Markers with no length.
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const length = b.readUInt16BE(i + 2);
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) return ok(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
      if (length < 2) return null;
      i += 2 + length;
    }
    return null;
  }
  // WEBP: RIFF container, three encodings.
  if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') return ok(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    if (kind === 'VP8 ') return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    if (kind === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
  }
  return null;
}

function ok(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 && width <= 20000 && height <= 20000 ? { width, height } : null;
}
