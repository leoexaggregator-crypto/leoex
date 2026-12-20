/**
 * Stores a carrier's API credentials, encrypted, without them passing through
 * a browser or a shell argument.
 *
 *   CARRIER_SLUG=daraz-express \
 *   CARRIER_APP_KEY=… CARRIER_APP_SECRET=… \
 *   node --env-file=apps/api/.env --import tsx apps/api/prisma/set-carrier-credentials.ts
 *
 * Values come from the environment, never from `process.argv`: an argument is
 * visible to every user on the box through `ps`, and lands in shell history.
 * Nothing is printed but a masked hint.
 *
 * Optional:
 *   CARRIER_ACCOUNT_ID   the merchant/integration code, if it is also changing
 *   CARRIER_ENVIRONMENT  SANDBOX | PRODUCTION | BOTH (default BOTH)
 *
 * Writing both environments is the default because the Daraz Open Platform
 * issues one app key per app and the environment is decided by which endpoint
 * it is pointed at, not by a second credential.
 */
import { PrismaClient } from '@prisma/client';
import { encryptSecret, maskSecret } from '../src/common/vault.js';

const prisma = new PrismaClient();

async function main() {
  const slug = process.env.CARRIER_SLUG?.trim();
  const appKey = process.env.CARRIER_APP_KEY?.trim();
  const appSecret = process.env.CARRIER_APP_SECRET?.trim();
  const accountId = process.env.CARRIER_ACCOUNT_ID?.trim();
  const which = (process.env.CARRIER_ENVIRONMENT ?? 'BOTH').trim().toUpperCase();

  if (!slug) throw new Error('CARRIER_SLUG is required');
  if (!appKey && !appSecret && !accountId) throw new Error('Nothing to store — set CARRIER_APP_KEY / CARRIER_APP_SECRET / CARRIER_ACCOUNT_ID');
  if (!process.env.VAULT_MASTER_KEY) {
    throw new Error('VAULT_MASTER_KEY is not set. Run with --env-file pointing at the live apps/api/.env, or the secret would be written under a throwaway development key and be unreadable to the API.');
  }

  const courier = await prisma.courier.findFirst({ where: { companyId: 1, slug }, select: { id: true, name: true } });
  if (!courier) throw new Error(`No carrier with slug "${slug}"`);

  const environments = which === 'BOTH' ? (['SANDBOX', 'PRODUCTION'] as const) : ([which] as ('SANDBOX' | 'PRODUCTION')[]);
  for (const environment of environments) {
    const data: Record<string, unknown> = { rotatedAt: new Date() };
    if (appKey) data.apiKeyEnc = encryptSecret(appKey);
    if (appSecret) data.apiSecretEnc = encryptSecret(appSecret);
    if (accountId) data.accountIdEnc = encryptSecret(accountId);
    // The hint is what the admin screen shows in place of the secret. The key
    // is masked too: for a bearer-key carrier (Magnum Xpress) the key *is* the
    // password, and this column is stored and shown in the clear.
    const tail = (v: string) => `••••${v.slice(-4)}`;
    if (appKey || appSecret) data.maskedHint = `key ${appKey ? tail(appKey) : '—'} · secret ${appSecret ? tail(appSecret) : '—'}`;

    await prisma.courierCredential.upsert({
      where: { courierId_environment: { courierId: courier.id, environment } },
      update: data,
      create: { courierId: courier.id, environment, label: `${courier.name} API credentials`, ...data },
    });

    const stored = await prisma.courierCredential.findUnique({
      where: { courierId_environment: { courierId: courier.id, environment } },
      select: { apiKeyEnc: true, apiSecretEnc: true, accountIdEnc: true },
    });
    console.log(`  ${environment}: key ${maskSecret(stored?.apiKeyEnc) ?? '—'}, secret ${maskSecret(stored?.apiSecretEnc) ?? '—'}, account ${maskSecret(stored?.accountIdEnc) ?? '—'}`);
  }

  await prisma.auditLog.create({
    data: {
      companyId: 1, entityType: 'CourierCredential', entityId: String(courier.id),
      action: 'courier.credentials.rotated',
      newValue: { carrier: slug, environments, fields: [appKey && 'app_key', appSecret && 'app_secret', accountId && 'account_id'].filter(Boolean), via: 'set-carrier-credentials script' },
      isSensitive: true,
    },
  });
  console.log(`\nStored for ${courier.name} (#${courier.id}). Test it on /admin/carriers/${courier.id} → API → Test connection.`);
}

main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
