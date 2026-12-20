import { describe, expect, it } from 'vitest';
import { encryptSecret, hasSecret } from './vault.js';

describe('hasSecret', () => {
  it('treats an encrypted empty string as no secret', () => {
    expect(encryptSecret('').startsWith('enc:v1:')).toBe(true);
    expect(hasSecret(encryptSecret(''))).toBe(false);
    expect(hasSecret(encryptSecret('   '))).toBe(false);
  });
  it('sees a real secret, plain or encrypted, and nothing in null or junk', () => {
    expect(hasSecret(encryptSecret('505866'))).toBe(true);
    expect(hasSecret('legacy-plain')).toBe(true);
    expect(hasSecret(null)).toBe(false);
    expect(hasSecret('enc:v1:not-a-real-ciphertext')).toBe(false);
  });
});
