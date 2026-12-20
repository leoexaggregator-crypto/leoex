import { describe, expect, it } from 'vitest';
import { CustomerController } from './customer.controller.js';
import { hashPassword } from '../identity/password.js';

/**
 * A customer closing their own account, against a database that is a handful
 * of arrays. What is being checked is what goes and what stays — the login
 * and everything given to have one goes; the delivery record does not.
 */
async function world() {
  const user: any = {
    id: 41n, companyId: 1, type: 'CUSTOMER', status: 'ACTIVE', name: 'Nimal Perera', phone: '0771234567',
    email: 'nimal@example.com', passwordHash: await hashPassword('correct horse'), deletedAt: null,
  };
  const recipient: any = { id: 9n, phone: '0771234567', name: 'Nimal Perera', email: 'nimal@example.com', userId: 41n, isRegistered: true };
  const sessions: any[] = [
    { id: 1n, userId: 41n, revokedAt: null, revokedReason: null },
    { id: 2n, userId: 41n, revokedAt: new Date('2026-09-01T00:00:00Z'), revokedReason: 'LOGOUT' },
    { id: 3n, userId: 77n, revokedAt: null, revokedReason: null },
  ];
  let devices: any[] = [{ userId: 41n, token: 'a' }, { userId: 77n, token: 'b' }];
  let otps: any[] = [{ target: 'user:41' }, { target: 'user:77' }];
  const audit: any[] = [];

  const tx = {
    recipient: { updateMany: async ({ where, data }: any) => { if (recipient.userId === where.userId) Object.assign(recipient, data); return { count: 1 }; } },
    deviceToken: { deleteMany: async ({ where }: any) => { devices = devices.filter((d) => d.userId !== where.userId); return {}; } },
    otpCode: { deleteMany: async ({ where }: any) => { otps = otps.filter((o) => o.target !== where.target); return {}; } },
    session: {
      updateMany: async ({ where, data }: any) => {
        const hit = sessions.filter((s) => s.userId === where.userId && s.revokedAt === null);
        hit.forEach((s) => Object.assign(s, data));
        return { count: hit.length };
      },
    },
    user: { update: async ({ data }: any) => Object.assign(user, data) },
    auditLog: { create: async ({ data }: any) => { audit.push(data); return data; } },
  };
  const prisma: any = {
    user: { findFirst: async ({ where }: any) => (user.id === where.id && user.type === where.type && user.deletedAt === null ? user : null) },
    $transaction: async (run: any) => run(tx),
  };
  const controller = new CustomerController(prisma, {} as any);
  const principal: any = { userId: '41' };
  return { controller, principal, user, recipient, sessions, audit, devices: () => devices, otps: () => otps };
}

describe('customer closes their account', () => {
  it('refuses without the right password, and changes nothing', async () => {
    const w = await world();
    await expect(w.controller.deleteAccount(w.principal, { password: 'wrong' })).rejects.toMatchObject({ response: { code: 'WRONG_PASSWORD' } });
    expect(w.user.deletedAt).toBeNull();
    expect(w.user.phone).toBe('0771234567');
    expect(w.recipient.userId).toBe(41n);
    expect(w.sessions[0].revokedAt).toBeNull();
    expect(w.audit).toHaveLength(0);
  });

  it('removes the login and everything given to have one', async () => {
    const w = await world();
    await expect(w.controller.deleteAccount(w.principal, { password: 'correct horse' })).resolves.toEqual({ deleted: true });
    expect(w.user.deletedAt).toBeInstanceOf(Date);
    expect(w.user).toMatchObject({ status: 'DISABLED', name: 'Deleted customer', phone: null, email: null, passwordHash: null });
    expect(w.devices()).toEqual([{ userId: 77n, token: 'b' }]);
    expect(w.otps()).toEqual([{ target: 'user:77' }]);
  });

  it('signs every device out, and nobody else', async () => {
    const w = await world();
    await w.controller.deleteAccount(w.principal, { password: 'correct horse' });
    expect(w.sessions[0]).toMatchObject({ revokedReason: 'ACCOUNT_DELETED' });
    expect(w.sessions[0].revokedAt).toBeInstanceOf(Date);
    // One that had already ended keeps its own reason; another person's is untouched.
    expect(w.sessions[1].revokedReason).toBe('LOGOUT');
    expect(w.sessions[2].revokedAt).toBeNull();
  });

  it('keeps the delivery record, cut loose from the login', async () => {
    const w = await world();
    await w.controller.deleteAccount(w.principal, { password: 'correct horse' });
    // Name and number on the recipient are what sellers addressed parcels to.
    expect(w.recipient).toMatchObject({ phone: '0771234567', name: 'Nimal Perera', userId: null, isRegistered: false, email: null });
  });

  it('frees the number, so the same person can sign up again', async () => {
    const w = await world();
    await w.controller.deleteAccount(w.principal, { password: 'correct horse' });
    expect(w.user.phone).toBeNull();
    // And the closed account can do nothing more with a token it still holds.
    await expect(w.controller.me(w.principal)).rejects.toMatchObject({ response: { code: 'NO_ACCOUNT' } });
  });

  it('writes the audit line without the whole number in it', async () => {
    const w = await world();
    await w.controller.deleteAccount(w.principal, { password: 'correct horse' });
    expect(w.audit).toHaveLength(1);
    expect(w.audit[0]).toMatchObject({ action: 'customer.account_deleted', entityId: '41', newValue: { phone: '••••4567', via: 'app' } });
    expect(JSON.stringify(w.audit[0].newValue)).not.toContain('0771234567');
  });
});
