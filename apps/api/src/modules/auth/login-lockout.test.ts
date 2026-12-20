import { describe, expect, it } from 'vitest';
import { AuthService } from './auth.service.js';
import { hashPassword } from '../identity/password.js';

/** Just enough of the database for `login` to reach its lockout checks. */
async function world(opts: { mfa?: boolean } = {}) {
  const activity: { userId: bigint | null; identifier: string; result: string; reason: string | null; ip: string | null; at: Date }[] = [];
  const user = {
    id: 9n, companyId: 1, type: 'ADMIN', status: 'ACTIVE', phone: '0771234567', email: 'a@b.lk',
    passwordHash: await hashPassword('right-password-123'), mfaEnabled: opts.mfa ?? false,
    mfaSecretEnc: null, mfaLastStep: null,
  };
  const matches = (row: (typeof activity)[number], where: any) =>
    (where.identifier === undefined || row.identifier === where.identifier)
    && (where.userId === undefined || row.userId === where.userId)
    && (where.reason === undefined || row.reason === where.reason)
    && (where.ip === undefined || row.ip === where.ip)
    && row.result === where.result && row.at >= where.at.gte;
  const prisma: any = {
    loginActivity: {
      count: async ({ where }: any) => activity.filter((r) => matches(r, where)).length,
      create: async ({ data }: any) => { activity.push({ ...data, at: new Date() }); return data; },
    },
    user: { findFirst: async () => user, update: async () => user },
  };
  const service = new AuthService(prisma, {} as any);
  return { service, activity };
}

const ctx = (ip: string) => ({ ip, userAgent: 'test', deviceId: null, app: 'web' } as any);

describe('login lockout', () => {
  it('counts every spelling of one phone number as the same identifier', async () => {
    const w = await world();
    const spellings = ['077 123 4567', '077-123-4567', '+94771234567', '(077)1234567', '0771 234567', '94771234567', '771234567', '0771234567'];
    for (const s of spellings) await expect(w.service.login(s, 'wrong', ctx('1.2.3.4'))).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
    expect(new Set(w.activity.map((a) => a.identifier))).toEqual(new Set(['0771234567']));
    await expect(w.service.login('077.123.4567', 'right-password-123', ctx('1.2.3.4'))).rejects.toMatchObject({ response: { code: 'ACCOUNT_LOCKED' } });
  });

  it('refuses authenticator codes after five wrong ones, from any address', async () => {
    const w = await world({ mfa: true });
    for (let i = 0; i < 5; i++) {
      w.activity.push({ userId: 9n, identifier: 'x', result: 'FAILURE', reason: 'Wrong authenticator code', ip: `10.0.0.${i}`, at: new Date() });
    }
    await expect(w.service.login('a@b.lk', 'right-password-123', ctx('5.6.7.8'), '123456')).rejects.toMatchObject({ response: { code: 'ACCOUNT_LOCKED' } });
  });
});
