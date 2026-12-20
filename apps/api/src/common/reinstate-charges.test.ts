import { describe, expect, it } from 'vitest';
import { reinstateChargeLines, reverseChargeLines } from './charges.js';

type Line = { id: bigint; shipmentId: bigint; type: string; amountMinor: bigint; currency: string; payer: string; payee: string; pricingRuleId: bigint | null; description: string | null; isReversal: boolean; reversesId: bigint | null; createdAt: Date };

/** Enough of a Prisma transaction for the two charge helpers. */
function fakeTx(seed: Omit<Line, 'id' | 'createdAt' | 'isReversal' | 'reversesId'>[]) {
  let next = 1n;
  const lines: Line[] = seed.map((l) => ({ ...l, id: next++, isReversal: false, reversesId: null, createdAt: new Date(0) }));
  const tx = {
    chargeLine: {
      findMany: async () => [...lines],
      createMany: async ({ data }: { data: Partial<Line>[] }) => {
        for (const d of data) lines.push({ pricingRuleId: null, description: null, isReversal: false, reversesId: null, ...d, id: next++, createdAt: new Date() } as Line);
        return { count: data.length };
      },
    },
  };
  return { tx: tx as never, lines, net: () => lines.reduce((a, l) => a + l.amountMinor, 0n) };
}

const quote = [
  { shipmentId: 1n, type: 'COURIER_COST', amountMinor: 55500n, currency: 'LKR', payer: 'SELLER', payee: 'PLATFORM', pricingRuleId: null, description: null },
  { shipmentId: 1n, type: 'PLATFORM_MARGIN', amountMinor: 20750n, currency: 'LKR', payer: 'SELLER', payee: 'PLATFORM', pricingRuleId: null, description: null },
];

describe('reinstateChargeLines', () => {
  it('brings a cancelled quote back to its full amount', async () => {
    const f = fakeTx(quote);
    await reverseChargeLines(f.tx, 1n, 'Cancelled before pickup');
    expect(f.net()).toBe(0n);
    expect(await reinstateChargeLines(f.tx, 1n, 'Reopened')).toBe(2);
    expect(f.net()).toBe(76250n);
  });

  it('does nothing while charges still stand, so it can never double-bill', async () => {
    const f = fakeTx(quote);
    expect(await reinstateChargeLines(f.tx, 1n, 'Reopened')).toBe(0);
    expect(f.net()).toBe(76250n);
  });

  it('survives cancel → reopen → cancel → reopen', async () => {
    const f = fakeTx(quote);
    await reverseChargeLines(f.tx, 1n, 'c1');
    await reinstateChargeLines(f.tx, 1n, 'r1');
    expect(await reinstateChargeLines(f.tx, 1n, 'r1 again')).toBe(0);
    await reverseChargeLines(f.tx, 1n, 'c2');
    expect(f.net()).toBe(0n);
    await reinstateChargeLines(f.tx, 1n, 'r2');
    expect(f.net()).toBe(76250n);
  });
});
