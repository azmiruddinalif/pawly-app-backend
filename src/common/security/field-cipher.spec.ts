import { randomBytes } from 'node:crypto';
import { FieldCipher } from './field-cipher';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');

function cipherWith(key: string, previous?: string): FieldCipher {
  const values: Record<string, string | undefined> = {
    DATA_ENCRYPTION_KEY: key,
    DATA_ENCRYPTION_KEY_PREVIOUS: previous,
  };
  return new FieldCipher({ get: (name: string) => values[name] });
}

describe('FieldCipher', () => {
  it('round-trips a value and never repeats a ciphertext', () => {
    const cipher = cipherWith(NEW_KEY);
    const first = cipher.encrypt('1234567890');
    expect(first).toMatch(/^v1\./);
    expect(cipher.encrypt('1234567890')).not.toBe(first);
    expect(cipher.decrypt(first)).toBe('1234567890');
    expect(cipher.mask(first)).toBe('••••7890');
  });

  it('passes empty values through', () => {
    const cipher = cipherWith(NEW_KEY);
    expect(cipher.encrypt(null)).toBeNull();
    expect(cipher.decrypt(null)).toBeNull();
    expect(cipher.reencrypt(undefined)).toBeNull();
  });

  it('rejects values encrypted with another key when no previous key is set', () => {
    const value = cipherWith(OLD_KEY).encrypt('secret');
    expect(() => cipherWith(NEW_KEY).decrypt(value)).toThrow();
    expect(() => cipherWith(NEW_KEY).reencrypt(value)).toThrow(/not encrypted/);
  });

  it('rejects tampered and malformed values', () => {
    const cipher = cipherWith(NEW_KEY);
    const [version, iv, tag, body] = cipher.encrypt('secret').split('.');
    const flipped = Buffer.from(body, 'base64url');
    flipped[0] ^= 1;
    expect(() =>
      cipher.decrypt([version, iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow();
    expect(() => cipher.decrypt('v2.a.b.c')).toThrow(/Unsupported/);
  });

  describe('during a key rotation', () => {
    const rotating = cipherWith(NEW_KEY, OLD_KEY);
    const oldValue = cipherWith(OLD_KEY).encrypt('NID-998877');

    it('still reads values encrypted with the previous key', () => {
      expect(rotating.decrypt(oldValue)).toBe('NID-998877');
    });

    it('re-encrypts old values onto the current key and skips current ones', () => {
      const moved = rotating.reencrypt(oldValue);
      expect(moved).not.toBeNull();
      expect(cipherWith(NEW_KEY).decrypt(moved)).toBe('NID-998877');
      expect(rotating.reencrypt(moved)).toBeNull();
    });

    it('encrypts new values with the current key only', () => {
      const value = rotating.encrypt('fresh');
      expect(cipherWith(NEW_KEY).decrypt(value)).toBe('fresh');
      expect(() => cipherWith(OLD_KEY).decrypt(value)).toThrow();
    });
  });
});
