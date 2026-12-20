import { describe, expect, it } from 'vitest';
import { makeZip } from './zip';

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at, true);
const u16 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint16(at, true);

describe('makeZip', () => {
  it('stores files with the standard CRC-32 and a matching central directory', () => {
    const z = makeZip([{ name: 'a.txt', data: '123456789' }, { name: 'shops/ශ්‍රී.csv', data: 'x,y\n1,-2\n' }], new Date(2026, 11, 14, 10, 30));
    expect(u32(z, 0)).toBe(0x04034b50);
    expect(u32(z, 14)).toBe(0xcbf43926); // CRC-32("123456789")
    const end = z.length - 22;
    expect(u32(z, end)).toBe(0x06054b50);
    expect(u16(z, end + 10)).toBe(2);
    const cdStart = u32(z, end + 16);
    expect(u32(z, cdStart)).toBe(0x02014b50);
    expect(cdStart + u32(z, end + 12)).toBe(end);
  });
});
