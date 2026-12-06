import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService } from '../../config/environment';

const VERSION = 'v1';

/**
 * AES-256-GCM encryption for sensitive columns (NID, trade licence, payout accounts).
 * Format: `v1.<iv>.<tag>.<ciphertext>` (base64url parts).
 */
@Injectable()
export class FieldCipher {
  private readonly key: Buffer;

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.key = Buffer.from(String(config.get('DATA_ENCRYPTION_KEY', { infer: true })), 'base64');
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
    const [version, iv, tag, ciphertext] = value.split('.');
    if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
      throw new Error('Unsupported encrypted value');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  /** Last 4 characters only, for display. */
  mask(value: string | null | undefined): string | null {
    const plain = this.decrypt(value);
    return plain ? `••••${plain.slice(-4)}` : null;
  }
}
