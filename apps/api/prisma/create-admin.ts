/**
 * Creates the first Super Admin.
 *
 * Deliberately a CLI rather than a seeded default account: a well-known
 * bootstrap login left enabled on a production host is how platforms get
 * taken over. Nothing here has a default password.
 *
 * Usage:
 *   npx tsx prisma/create-admin.ts <email> <name> [password] [--force]
 * With no password, a strong one is generated and printed once.
 *
 * --force skips the password policy. It exists because operators sometimes
 * have a legitimate reason to set a weak password (a throwaway demo, a account
 * behind a VPN) and hiding that behind a manual database edit would be worse —
 * an unaudited edit is invisible. The bypass is recorded in the audit log.
 */
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { checkPolicy, hashPassword } from '../src/modules/identity/password.js';
import { SYSTEM_ROLES } from '@avc/shared-types';

try {
  process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
} catch { /* already in the environment */ }

const prisma = new PrismaClient();

function generatePassword(): string {
  // Ambiguous characters removed: this gets read aloud and retyped.
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(24);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const [email, name, providedPassword] = args.filter((a) => a !== '--force');
  if (!email || !name) {
    console.error('Usage: ADMIN_PASSWORD=… tsx prisma/create-admin.ts <email> <name>   (or pass the password as the 3rd argument)');
    process.exit(1);
  }

  // ADMIN_PASSWORD from the environment keeps the secret out of shell history
  // and `ps`; an argv password still works for one-off use.
  const password = process.env.ADMIN_PASSWORD?.trim() || providedPassword || generatePassword();
  const policy = checkPolicy(password);
  if (!policy.ok) {
    if (!force) {
      console.error('Password rejected:');
      for (const problem of policy.problems) console.error(`  · ${problem}`);
      console.error('\nAdd --force to set it anyway (recorded in the audit log).');
      process.exit(1);
    }
    console.warn('\n⚠  Password policy bypassed with --force:');
    for (const problem of policy.problems) console.warn(`     · ${problem}`);
    console.warn('');
  }

  const role = await prisma.role.findUnique({
    where: { companyId_slug: { companyId: 1, slug: SYSTEM_ROLES.SUPER_ADMIN } },
  });
  if (!role) {
    console.error('Super Admin role not found — run the seed first.');
    process.exit(1);
  }

  const normalised = email.trim().toLowerCase();
  const existing = await prisma.user.findFirst({ where: { companyId: 1, email: normalised } });
  if (existing) {
    console.error(`A user with email ${normalised} already exists (id ${existing.id}).`);
    process.exit(1);
  }

  const user = await prisma.user.create({
    data: {
      companyId: 1,
      type: 'ADMIN',
      status: 'ACTIVE',
      name,
      email: normalised,
      passwordHash: await hashPassword(password),
      timezone: 'Asia/Colombo',
    },
  });

  await prisma.userRole.create({
    data: { userId: user.id, roleId: role.id, scopeType: 'GLOBAL', scopeId: null },
  });

  await prisma.auditLog.create({
    data: {
      companyId: 1,
      actorType: 'SYSTEM',
      entityType: 'User',
      entityId: user.id.toString(),
      action: 'admin.bootstrap_created',
      newValue: {
        email: normalised, name, role: SYSTEM_ROLES.SUPER_ADMIN,
        // Recorded so a weak-credential incident is traceable to the decision
        // that allowed it, not just to the account.
        password_policy_bypassed: !policy.ok,
        policy_problems: policy.ok ? undefined : policy.problems,
      },
      isSensitive: true,
    },
  });

  console.log('\nSuper Admin created.\n');
  console.log(`  email     ${normalised}`);
  if (!providedPassword) {
    console.log(`  password  ${password}`);
    console.log('\n  Shown once. Store it in a password manager now.');
  }
  if (!policy.ok) {
    console.log('\n⚠  This password does not meet the platform policy.');
    console.log('   Brute-force protection is active: 8 failed attempts against this');
    console.log('   identifier locks it for 15 minutes. That slows an attack; it does');
    console.log('   not stop a credential-stuffing hit on a known password.\n');
  }
  console.log('MFA is not yet enforced in code — enrol TOTP before this account');
  console.log('is used for anything beyond initial setup.\n');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
