import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService } from '../../config/environment';

const VERSION = 'v1';

type KeyConfig = Pick<AppConfigService, 'get'>;

/**
 * AES-256-GCM encryption for sensitive columns (NID, trade licence, payout accounts).
 * Format: `v1.<iv>.<tag>.<ciphertext>` (base64url parts).
 *
 * Key rotation: new values are always encrypted with DATA_ENCRYPTION_KEY. While
 * DATA_ENCRYPTION_KEY_PREVIOUS is set, values it encrypted still decrypt, and `reencrypt`
 * moves them to the current key (see scripts/rotate-data-key.ts).
 */
@Injectable()
export class FieldCipher {
  private readonly key: Buffer;
  private readonly previousKey: Buffer | null;

  constructor(@Inject(ConfigService) config: KeyConfig) {
    this.key = Buffer.from(String(config.get('DATA_ENCRYPTION_KEY', { infer: true })), 'base64');
    const previous = config.get('DATA_ENCRYPTION_KEY_PREVIOUS', { infer: true });
    this.previousKey = previous ? Buffer.from(String(previous), 'base64') : null;
  }

  encrypt(plain: string): string;
  encrypt(plain: string | null | undefined): string | null;
  encrypt(plain: string | null | undefined): string | null {
    if (plain === null || plain === undefined) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [VERSION, iv, cipher.getAuthTag(), ciphertext]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  decrypt(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
      return this.decryptWith(this.key, value);
    } catch (error) {
      if (!this.previousKey) throw error;
      return this.decryptWith(this.previousKey, value);
    }
  }

  /**
   * Returns the value encrypted with the current key, or null when it already is
   * (or is empty). Throws when neither key can decrypt it.
   */
  reencrypt(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
      this.decryptWith(this.key, value);
      return null;
    } catch {
      if (!this.previousKey) throw new Error('Value is not encrypted with DATA_ENCRYPTION_KEY');
      return this.encrypt(this.decryptWith(this.previousKey, value));
    }
  }

  /** Last 4 characters only, for display. */
  mask(value: string | null | undefined): string | null {
    const plain = this.decrypt(value);
    return plain ? `••••${plain.slice(-4)}` : null;
  }

  private decryptWith(key: Buffer, value: string): string {
    const [version, iv, tag, ciphertext] = value.split('.');
    if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
      throw new Error('Unsupported encrypted value');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
