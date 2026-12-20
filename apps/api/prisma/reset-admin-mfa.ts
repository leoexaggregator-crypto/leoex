/**
 * Emergency: clears one staff login's authenticator, from the server itself.
 * For when the only Super Admin has lost their phone. Signs them out
 * everywhere; they set the authenticator up again at the next login.
 *
 *   ADMIN_EMAIL=info@avc.lk node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx prisma/reset-admin-mfa.ts
 */
import { PrismaClient } from '@prisma/client';

const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
if (!email) { console.error('Set ADMIN_EMAIL'); process.exit(1); }
const prisma = new PrismaClient();
const user = await prisma.user.findFirst({ where: { companyId: 1, email, type: 'ADMIN' } });
if (!user) { console.error(`No staff login ${email}`); process.exit(1); }
await prisma.$transaction([
  prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: false, mfaSecretEnc: null, mfaLastStep: null } }),
  prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'MFA_RESET' } }),
  prisma.auditLog.create({ data: { companyId: 1, entityType: 'User', entityId: user.id.toString(), action: 'admin.mfa_reset_console', isSensitive: true } }),
]);
console.log(`Authenticator cleared for ${email}; set it up again at the next login.`);
await prisma.$disconnect();
