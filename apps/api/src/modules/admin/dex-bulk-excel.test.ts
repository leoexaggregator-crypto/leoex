import { beforeAll, describe, expect, it } from 'vitest';
import { readZip } from '../../common/xlsx-zip.js';
import {
  DEFAULT_DEX_SENDER, buildDexRow, fillDexTemplate, loadDexTemplate, matchDistrict, matchSender, matchWard,
  parseDexTemplate, type DexBulkParcel, type DexTemplate,
} from './dex-bulk-excel.js';

let t: DexTemplate;
beforeAll(async () => { t = await loadDexTemplate(); });

const parcel = (over: Partial<DexBulkParcel> = {}): DexBulkParcel => ({
  trackingNumber: 'LEO-2026-000163', sellerName: 'Sky canopy', recipientName: 'LCB Finance PLC',
  phone: '076 994 2873', line1: 'No 157 Tissa road', line2: null, cityName: 'Tangalla', district: 'Hambantota',
  weightGrams: 19000, lengthCm: 150, widthCm: 15, heightCm: 15, pieces: 1,
  codMinor: 322000n, declaredMinor: 0n, parcelType: null, notes: '8*8 canopy', ...over,
});

describe('the DEX template', () => {
  it('reads the registered senders and the address lists', () => {
    expect(t.senders).toContain(DEFAULT_DEX_SENDER);
    expect(t.districts.get('Hambantota')).toBe('Southern');
    expect(t.wards.get('SouthernGalle')).toContain('Habaraduwa');
  });

  it('matches a sender however it is spaced or cased, and refuses an unknown one', () => {
    expect(matchSender(t, ' magnum xpress  courier GAMPAHA ')).toBe(DEFAULT_DEX_SENDER);
    expect(matchSender(t, 'Nobody Ltd')).toBeNull();
  });
});

describe('addresses in DEX spelling', () => {
  it('splits Colombo into the numbered city and the rest', () => {
    expect(matchDistrict(t, 'Colombo', 'Colombo 12')).toBe('Colombo (1 - 15)');
    expect(matchDistrict(t, 'Colombo', 'Battaramulla')).toBe('Colombo - Greater');
    expect(matchWard(t, 'Colombo (1 - 15)', 'Colombo 05', '')).toBe('Colombo 05 - Havelock Town & Kirulapona');
  });

  it('maps our district spellings onto theirs', () => {
    expect(matchDistrict(t, 'Mullaitivu', 'x')).toBe('Mulativu');
    expect(matchDistrict(t, 'Kurunegala', 'x')).toBe('Kurunegala');
  });

  it('finds the ward by town, by the address, then by near spelling', () => {
    expect(matchWard(t, 'Badulla', 'Bandarawela', '')).toBe('Bandarawela');
    // The address names the real ward; "Galle Town" is only the district town.
    expect(matchWard(t, 'Galle', 'Galle', 'Isuru, Pitiduwa,Habaraduwa,Galle')).toBe('Habaraduwa');
    expect(matchWard(t, 'Gampaha', 'Gampaha', 'No 45 Main Street')).toBe('Gampaha Town');
    expect(matchWard(t, 'Hambantota', 'Tangalla', '')).toBe('Tangalle');
    expect(matchWard(t, 'Anuradhapura', 'Kurundankulama', '6/2 Gorakawela')).toBeNull();
  });
});

describe('a row', () => {
  it('fills every column the OMS asks for', () => {
    const r = buildDexRow(t, DEFAULT_DEX_SENDER, parcel());
    expect(r.blocking).toBe(false);
    expect(r.cells).toEqual([
      'LEO-2026-000163', DEFAULT_DEX_SENDER, 'LCB Finance PLC', '0769942873', 'Southern', 'Hambantota', 'Tangalle',
      'No 157 Tissa road, Tangalla', '8*8 canopy', 3220, 1, 19, 150, 15, 15, 'Y', 3220, 'N',
      'LEO-2026-000163 | Sky canopy | 8*8 canopy',
    ]);
  });

  it('sends a prepaid parcel as N with no COD amount, valued at what was declared', () => {
    const r = buildDexRow(t, DEFAULT_DEX_SENDER, parcel({ codMinor: 0n, declaredMinor: 1_000_000n }));
    expect(r.cells.slice(15, 17)).toEqual(['N', null]);
    expect(r.cells[9]).toBe(10000);
  });

  it('gives an unmeasured parcel the API fallback box', () => {
    const r = buildDexRow(t, DEFAULT_DEX_SENDER, parcel({ lengthCm: null, widthCm: null, heightCm: null }));
    expect(r.cells.slice(12, 15)).toEqual([20, 15, 10]);
  });

  it('blocks what the OMS would refuse and says why', () => {
    const r = buildDexRow(t, DEFAULT_DEX_SENDER, parcel({ phone: '071152457585', weightGrams: 5 }));
    expect(r.blocking).toBe(true);
    expect(r.problems.join(' ')).toMatch(/10-digit/);
    expect(r.problems.join(' ')).toMatch(/only 5 g/);
    expect(buildDexRow(t, DEFAULT_DEX_SENDER, parcel({ district: 'Atlantis', cityName: 'Nowhere' })).blocking).toBe(true);
  });
});

describe('the filled workbook', () => {
  it('keeps DEX parts intact and reads back what was written', () => {
    const rows = [buildDexRow(t, DEFAULT_DEX_SENDER, parcel()).cells, buildDexRow(t, DEFAULT_DEX_SENDER, parcel({ trackingNumber: 'LEO-2026-000164', notes: 'A & B <x>' })).cells];
    const out = fillDexTemplate(t, rows);
    const before = new Map(t.entries.map((e) => [e.name, e.data]));
    for (const e of readZip(out)) {
      if (e.name === 'xl/worksheets/sheet1.xml' || e.name === 'xl/sharedStrings.xml') continue;
      expect(e.data.equals(before.get(e.name)!)).toBe(true);
    }
    const sheet = readZip(out).find((e) => e.name === 'xl/worksheets/sheet1.xml')!.data.toString();
    expect(sheet).toContain('<dimension ref="A1:S6"/>');
    expect(sheet).toContain('<row r="6">');
    // Still parses as the template, with the lists unchanged.
    const again = parseDexTemplate(out);
    expect(again.senders).toEqual(t.senders);
    const sst = readZip(out).find((e) => e.name === 'xl/sharedStrings.xml')!.data.toString();
    expect(sst).toContain('A &amp; B &lt;x&gt;');
  });
});
