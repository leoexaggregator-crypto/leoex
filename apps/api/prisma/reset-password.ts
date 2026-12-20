/**
 * Resets an existing user's password.
 *
 * Separate from create-admin.ts on purpose: creating a bootstrap account and
 * rotating a live credential are different operations with different blast
 * radii, and folding them into one script invites "create" silently becoming
 * "overwrite" when an email is mistyped.
 *
 * Usage:
 *   ADMIN_PASSWORD=… npx tsx prisma/reset-password.ts <email> [--force] [--keep-sessions]
 *   npx tsx prisma/reset-password.ts <email> <password>
 *
 * --force skips the password policy (recorded in the audit log).
 * --keep-sessions leaves existing refresh sessions alive. By default they are
 * revoked: a rotation usually means the old secret is no longer trusted, and a
 * session minted with it must not outlive it.
 */
import { PrismaClient } from '@prisma/client';
import { checkPolicy, hashPassword } from '../src/modules/identity/password.js';

// An explicit DATABASE_URL wins, so the same script can be pointed at the live
// database from a source checkout whose own .env names a different one.
if (!process.env.DATABASE_URL) {
  try {
    process.loadEnvFile(process.env.ENV_FILE ?? new URL('../.env', import.meta.url).pathname);
  } catch { /* already in the environment */ }
}

const prisma = new PrismaClient();

const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const keepSessions = args.includes('--keep-sessions');
  const [email, providedPassword] = args.filter((a) => !a.startsWith('--'));
  if (!email) {
    console.error('Usage: ADMIN_PASSWORD=… tsx prisma/reset-password.ts <email> [--force] [--keep-sessions]');
    process.exit(1);
  }

  const password = process.env.ADMIN_PASSWORD?.trim() || providedPassword;
  if (!password) {
    console.error('No password given. Set ADMIN_PASSWORD or pass it as the 2nd argument.');
    process.exit(1);
  }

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

  const normalised = email.trim().toLowerCase();
  const user = await prisma.user.findFirst({
    where: { companyId: 1, email: normalised },
    select: { id: true, name: true, type: true, status: true, deletedAt: true },
  });
  if (!user) {
    console.error(`No user with email ${normalised}.`);
    process.exit(1);
  }
  if (user.deletedAt) {
    console.error(`${normalised} is soft-deleted (deletedAt ${user.deletedAt.toISOString()}) — restore it first.`);
    process.exit(1);
  }

  const passwordHash = await hashPassword(password);

  const revoked = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });

    const revokedCount = keepSessions
      ? 0
      : (await tx.session.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: 'password_reset' },
        })).count;

    // Lockout is counted from recent FAILURE rows keyed on the identifier, so
    // an account locked out at the moment of the reset would reject the new
    // password too. Clearing that window makes the new credential usable now;
    // the rows are replaced by an explicit audit entry, not silently dropped.
    const clearedFailures = (await tx.loginActivity.deleteMany({
      where: {
        identifier: normalised,
        result: 'FAILURE',
        at: { gte: new Date(Date.now() - LOCKOUT_WINDOW_MS) },
      },
    })).count;

    await tx.auditLog.create({
      data: {
        companyId: 1,
        actorType: 'SYSTEM',
        entityType: 'User',
        entityId: user.id.toString(),
        action: 'admin.password_reset',
        newValue: {
          email: normalised,
          sessions_revoked: revokedCount,
          recent_failures_cleared: clearedFailures,
          password_policy_bypassed: !policy.ok,
          policy_problems: policy.ok ? undefined : policy.problems,
        },
        isSensitive: true,
      },
    });

    return { revokedCount, clearedFailures };
  });

  console.log('\nPassword reset.\n');
  console.log(`  user      ${user.name} (id ${user.id}, ${user.type}, ${user.status})`);
  console.log(`  email     ${normalised}`);
  console.log(`  sessions  ${keepSessions ? 'left alive (--keep-sessions)' : `${revoked.revokedCount} revoked`}`);
  if (revoked.clearedFailures > 0) {
    console.log(`  lockout   cleared ${revoked.clearedFailures} recent failed attempt(s)`);
  }
  console.log('');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
