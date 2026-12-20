import { beforeEach, describe, expect, it } from 'vitest';
import { bustMaintenanceCache, DEFAULT_DOWN_MESSAGE, DEFAULT_MAINTENANCE_MESSAGE, readMaintenance } from './maintenance.js';
import type { PrismaService } from './prisma.service.js';

const prisma = (rows: Record<string, unknown>) => ({
  systemSetting: { findMany: async () => Object.entries(rows).map(([key, value]) => ({ key, value })) },
}) as unknown as PrismaService;

describe('readMaintenance', () => {
  beforeEach(() => bustMaintenanceCache());

  it('defaults to the maintenance page when maintenance.page is missing', async () => {
    const s = await readMaintenance(prisma({ 'maintenance.enabled': true }));
    expect(s).toEqual({ enabled: true, page: 'maintenance', message: DEFAULT_MAINTENANCE_MESSAGE });
  });

  it('gives the server-down page its own wording instead of the seeded maintenance text', async () => {
    const s = await readMaintenance(prisma({ 'maintenance.enabled': true, 'maintenance.page': 'down', 'maintenance.message': DEFAULT_MAINTENANCE_MESSAGE }));
    expect(s).toEqual({ enabled: true, page: 'down', message: DEFAULT_DOWN_MESSAGE });
  });

  it('keeps a typed message on either page', async () => {
    const s = await readMaintenance(prisma({ 'maintenance.enabled': true, 'maintenance.page': 'down', 'maintenance.message': ' Back by 6 PM ' }));
    expect(s.message).toBe('Back by 6 PM');
  });

  it('treats an unknown page value as the maintenance page', async () => {
    const s = await readMaintenance(prisma({ 'maintenance.page': 'party' }));
    expect(s.page).toBe('maintenance');
  });
});
