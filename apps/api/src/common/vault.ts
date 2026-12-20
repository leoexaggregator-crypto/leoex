import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * At-rest encryption for the few secrets the platform has to keep in a
 * readable form: carrier API keys (sent on every carrier call) and seller
 * bank account numbers (needed for remittance). Everything else is hashed.
 *
 * AES-256-GCM under a key derived from `VAULT_MASTER_KEY`; the ciphertext
 * carries a version tag so a key rotation or algorithm change can decrypt old
 * rows. `decryptSecret` also accepts legacy plaintext rows (no tag) so nothing
 * breaks before the one-off re-encrypt migration has run — but new writes are
 * always encrypted.
 */
const TAG = 'enc:v1:';

function key(): Buffer {
  const master = process.env.VAULT_MASTER_KEY;
  if (!master || master.length < 16) {
    if (process.env.NODE_ENV === 'production') throw new Error('VAULT_MASTER_KEY must be set (32+ random characters) in production');
    return createHash('sha256').update('dev-only-vault-key').digest();
  }
  return createHash('sha256').update(master).digest();
}

export function isEncrypted(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(TAG);
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TAG}${Buffer.concat([iv, tag, body]).toString('base64')}`;
}

/** Returns the plaintext; a legacy unencrypted value is returned as is. */
export function decryptSecret(stored: string | null | undefined): string {
  if (stored == null || stored === '') return '';
  if (!isEncrypted(stored)) return stored;
  const raw = Buffer.from(stored.slice(TAG.length), 'base64');
  const iv = raw.subarray(0, 12); const tag = raw.subarray(12, 28); const body = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/**
 * Whether a stored secret holds anything. A ciphertext of the empty string is
 * still a non-empty `enc:v1:` value, so "the column is set" is not the same as
 * "a secret is stored" — this is the check that means the latter. A row that
 * will not decrypt counts as unset, which is how the caller will experience it.
 */
export function hasSecret(stored: string | null | undefined): boolean {
  try { return decryptSecret(stored).trim() !== ''; } catch { return false; }
}

/** Last four characters for display, never the whole secret. */
export function maskSecret(stored: string | null | undefined): string | null {
  const plain = decryptSecret(stored);
  return plain ? `••••${plain.slice(-4)}` : null;
}
