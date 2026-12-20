/**
 * Brings the `permissions` table and the system-role grants in line with
 * `PERMISSIONS` / `DEFAULT_ROLE_PERMISSIONS` in @avc/shared-types.
 *
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/seed-permissions.ts [--prune]
 *
 * The full `seed.ts` does this too, but it also writes geography, settings and
 * pricing rows. On a live database a permission change should not drag all of
 * that along, so this script does the permission half and nothing else.
 *
 * Idempotent. Existing grants are never removed unless `--prune` is passed,
 * and even then only permission rows whose slug has disappeared from the code
 * are deleted — a hand-granted extra permission on a role is left alone,
 * because revoking access nobody asked to revoke is the worse failure.
 */
import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, RESTRICTED_PERMISSIONS, ROLE_SCOPE, SYSTEM_ROLES,
} from '@avc/shared-types';

const prisma = new PrismaClient();
const prune = process.argv.includes('--prune');

async function main() {
  let created = 0;
  for (const slug of PERMISSIONS) {
    const [resource, action] = slug.split('.') as [string, string];
    const isRestricted = (RESTRICTED_PERMISSIONS as readonly string[]).includes(slug);
    const before = await prisma.permission.findUnique({ where: { slug }, select: { id: true } });
    await prisma.permission.upsert({
      where: { slug },
      update: { isRestricted, resource, action },
      create: { slug, resource, action, isRestricted },
    });
    if (!before) { created += 1; console.log(`  + permission ${slug}`); }
  }
  console.log(`permissions: ${PERMISSIONS.length} in code, ${created} newly created`);

  let granted = 0;
  for (const [slug, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const role = await prisma.role.findUnique({
      where: { companyId_slug: { companyId: 1, slug } },
      select: { id: true },
    }) ?? await prisma.role.create({
      data: {
        companyId: 1, slug, isSystem: true,
        name: slug.split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' '),
        scopeType: ROLE_SCOPE[slug as keyof typeof ROLE_SCOPE],
      },
      select: { id: true },
    });

    for (const permissionSlug of permissions) {
      const permission = await prisma.permission.findUnique({ where: { slug: permissionSlug } });
      if (!permission) continue;
      // Belt and braces, same rule as seed.ts: a restricted permission never
      // lands on a non-super role, whatever the defaults say.
      if (permission.isRestricted && slug !== SYSTEM_ROLES.SUPER_ADMIN) continue;
      const existing = await prisma.rolePermission.findUnique({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        select: { roleId: true },
      });
      if (existing) continue;
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      granted += 1;
      console.log(`  + ${slug} → ${permissionSlug}`);
    }
  }
  console.log(`role grants: ${granted} added`);

  const stale = await prisma.permission.findMany({
    where: { slug: { notIn: PERMISSIONS as unknown as string[] } },
    select: { id: true, slug: true },
  });
  if (stale.length === 0) return;
  if (!prune) {
    console.log(`\n${stale.length} permission row(s) no longer in the code: ${stale.map((p) => p.slug).join(', ')}`);
    console.log('Re-run with --prune to delete them (their role grants go too).');
    return;
  }
  await prisma.rolePermission.deleteMany({ where: { permissionId: { in: stale.map((p) => p.id) } } });
  await prisma.permission.deleteMany({ where: { id: { in: stale.map((p) => p.id) } } });
  console.log(`pruned: ${stale.map((p) => p.slug).join(', ')}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
