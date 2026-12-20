import { beforeEach, describe, expect, it, vi } from 'vitest';

const applied: any[] = [];
vi.mock('../tracking/status-apply.js', () => ({
  applyShipmentStatus: async (tx: any, _ledger: unknown, input: any) => {
    applied.push(input);
    await tx.trackingEvent.create({ data: { shipmentId: input.shipment.id, internalStatus: input.status, source: input.source, createdBy: input.actorUserId, occurredAt: input.occurredAt, description: input.description, locationText: input.locationText } });
    return { kind: 'APPLY', status: input.status, rank: 0 };
  },
}));

const { AdminService } = await import('./admin.service.js');

/**
 * Correcting a wrongly entered status. What is checked is which of the three
 * things "edit" means gets done — not the money, which is `applyShipmentStatus`
 * and has its own tests.
 */
const TN = 'LEO-2026-000108';
const actor: any = { userId: '7', roleSlugs: ['admin'] };

function world(parcelStatus = 'DELIVERED') {
  const events: any[] = [
    { id: 1n, shipmentId: 106n, internalStatus: 'CONFIRMED', description: 'Order confirmed', locationText: null, supersededAt: null, occurredAt: new Date(1) },
    { id: 2n, shipmentId: 106n, internalStatus: 'IN_TRANSIT', description: 'On the way', locationText: 'Colombo', supersededAt: null, occurredAt: new Date(2) },
    { id: 3n, shipmentId: 106n, internalStatus: 'DELIVERED', description: 'Delivered', locationText: 'Galle', supersededAt: null, occurredAt: new Date(3) },
  ];
  const files: any[] = [{ id: 1n, ownerType: 'TrackingEventPhoto', ownerId: 3n }];
  const audits: any[] = [];
  const hit = (e: any, where: any) => Object.entries(where).every(([k, v]) => e[k] === v);
  const prisma: any = {
    shipment: { findUniqueOrThrow: async () => ({ id: 106n, status: parcelStatus }) },
    trackingEvent: {
      findFirst: async ({ where, orderBy }: any) => {
        const rows = events.filter((e) => hit(e, where));
        return (orderBy ? rows.sort((a, b) => Number(b.id - a.id)) : rows)[0] ?? null;
      },
      update: async ({ where, data }: any) => Object.assign(events.find((e) => e.id === where.id), data),
      updateMany: async ({ where, data }: any) => { const rows = events.filter((e) => hit(e, where)); rows.forEach((e) => Object.assign(e, data)); return { count: rows.length }; },
      create: async ({ data }: any) => { const row = { supersededAt: null, ...data, id: BigInt(events.length + 1) }; events.push(row); return row; },
    },
    fileObject: { updateMany: async ({ where, data }: any) => { files.filter((f) => hit(f, where)).forEach((f) => Object.assign(f, data)); } },
    auditLog: { create: async ({ data }: any) => { audits.push(data); } },
    $transaction: async (fn: any) => fn(prisma),
  };
  const tracking: any = { resolve: async () => ({ shipmentId: 106n, number: TN }) };
  const notifications: any = { shipmentStatus: async () => undefined };
  return { service: new AdminService(prisma, tracking, {} as any, notifications), events, files, audits };
}

beforeEach(() => { applied.length = 0; });

describe('correcting a status', () => {
  it('fixes only the words when the status is unchanged', async () => {
    const w = world();
    const r = await w.service.correctStatus(TN, '3', 'DELIVERED', 'Left with neighbour', 'Galle Fort', actor);
    expect(r.mode).toBe('TEXT');
    expect(w.events[2]).toMatchObject({ description: 'Left with neighbour', locationText: 'Galle Fort', supersededAt: null });
    expect(applied).toHaveLength(0);
    expect(w.audits[0].action).toBe('shipment.status.corrected');
  });

  it('strikes out the current status, applies the right one by force and carries the photos over', async () => {
    const w = world();
    const r = await w.service.correctStatus(TN, '3', 'OUT_FOR_DELIVERY', null, null, actor);
    expect(r).toMatchObject({ mode: 'CURRENT', status: 'OUT_FOR_DELIVERY' });
    expect(w.events[2].supersededAt).toBeInstanceOf(Date);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ status: 'OUT_FOR_DELIVERY', force: true, source: 'MANUAL' });
    expect(w.files[0].ownerId).toBe(4n);
    expect(w.audits[0]).toMatchObject({ isSensitive: true, newValue: { mode: 'CURRENT' } });
  });

  it('relabels an older row without moving the parcel', async () => {
    const w = world();
    const r = await w.service.correctStatus(TN, '2', 'AT_HUB', null, 'Colombo', actor);
    expect(r).toMatchObject({ mode: 'HISTORY', status: 'DELIVERED' });
    expect(w.events[1]).toMatchObject({ internalStatus: 'AT_HUB', supersededAt: null });
    expect(applied).toHaveLength(0);
  });

  it('refuses booking rows, cancellations, a second correction and a cancelled parcel', async () => {
    const w = world();
    await expect(w.service.correctStatus(TN, '1', 'IN_TRANSIT', null, null, actor)).rejects.toMatchObject({ response: { code: 'NOT_CORRECTABLE' } });
    await expect(w.service.correctStatus(TN, '3', 'CANCELLED', null, null, actor)).rejects.toMatchObject({ response: { code: 'UNKNOWN_STATUS' } });
    await expect(w.service.correctStatus(TN, '99', 'IN_TRANSIT', null, null, actor)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await w.service.correctStatus(TN, '3', 'FAILED', null, null, actor);
    await expect(w.service.correctStatus(TN, '3', 'DELIVERED', null, null, actor)).rejects.toMatchObject({ response: { code: 'ALREADY_CORRECTED' } });
    await expect(world('CANCELLED').service.correctStatus(TN, '2', 'AT_HUB', null, null, actor)).rejects.toMatchObject({ response: { code: 'NOT_CORRECTABLE' } });
  });
});
