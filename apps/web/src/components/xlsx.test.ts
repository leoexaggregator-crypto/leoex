import { describe, expect, it } from 'vitest';
import { colName, makeXlsx } from './xlsx';

const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('makeXlsx', () => {
  it('names columns past Z the Excel way', () => {
    expect([colName(0), colName(25), colName(26), colName(51), colName(52)]).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
  });

  it('writes a workbook with every part Excel needs, styled cells and formulas', () => {
    const z = text(makeXlsx([
      { name: 'Summary', rows: [[{ v: 'LEOEX <&> "report"', s: 'title' }], ['Cash', { v: -4462.5, s: 'bad' }, { v: 10, s: 'money', f: 'B2+1' }]], merges: ['A1:C1'], widths: [40, 12], freeze: { rows: 1, cols: 1 } },
      { name: 'Shops: a/b', rows: [['x']], autoFilter: 'A1:A1' },
    ]));
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) expect(z).toContain(part);
    expect(z).toContain('LEOEX &lt;&amp;&gt; &quot;report&quot;');
    expect(z).toContain('<v>-4462.5</v>');
    expect(z).toContain('<f>B2+1</f><v>10</v>');
    expect(z).toContain('<mergeCell ref="A1:C1"/>');
    expect(z).toContain('state="frozen"');
    expect(z).toContain('name="Shops  a b"'); // : and / are not allowed in a sheet name
    expect(z).toContain('<autoFilter ref="A1:A1"/>');
  });
});
