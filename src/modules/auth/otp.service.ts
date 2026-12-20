import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { AppException } from '../../common/exceptions/app.exception';
import { type AppConfigService } from '../../config/environment';
import { REDIS_CLIENT } from '../../infrastructure/cache/redis.module';

export type OtpPurpose =
  'register' | 'password-reset' | 'phone-login' | 'phone-verify' | 'account-delete' | 'admin-2fa';

export interface IssuedOtp {
  code: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
}

/**
 * Email one-time codes kept in Redis. Codes are stored hashed, expire, are single-use,
 * have a resend cooldown and lock after too many wrong attempts.
 */
@Injectable()
export class OtpService {
  private readonly ttl: number;
  private readonly cooldown: number;
  private readonly maxAttempts: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.ttl = config.get('OTP_TTL_SECONDS', { infer: true });
    this.cooldown = config.get('OTP_RESEND_COOLDOWN_SECONDS', { infer: true });
    this.maxAttempts = config.get('OTP_MAX_ATTEMPTS', { infer: true });
  }

  /**
   * `ttlSeconds` lengthens the code's life (the set-password email for invited staff uses 72 h);
   * `skipCooldown` is for codes the server sends on its own, not on a user's request.
   */
  async issue(
    purpose: OtpPurpose,
    email: string,
    options: { ttlSeconds?: number; skipCooldown?: boolean } = {},
  ): Promise<IssuedOtp> {
    const ttl = options.ttlSeconds ?? this.ttl;
    if (this.cooldown > 0 && !options.skipCooldown) {
      const acquired = await this.redis.set(
        this.cooldownKey(purpose, email),
        '1',
        'EX',
        this.cooldown,
        'NX',
      );
      if (acquired !== 'OK') {
        const retryAfter = Math.max(1, await this.redis.ttl(this.cooldownKey(purpose, email)));
        throw new AppException(
          HttpStatus.TOO_MANY_REQUESTS,
          'OTP_RESEND_TOO_SOON',
          `Please wait ${retryAfter} seconds before requesting another code`,
          { retryAfterSeconds: retryAfter },
        );
      }
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const key = this.codeKey(purpose, email);
    await this.redis
      .multi()
      .del(key)
      .hset(key, { hash: this.hash(purpose, email, code), attempts: 0 })
      .expire(key, ttl)
      .exec();

    return { code, expiresInSeconds: ttl, resendAvailableInSeconds: this.cooldown };
  }

  /** Consumes the code if it matches; throws otherwise. */
  async verify(purpose: OtpPurpose, email: string, code: string): Promise<void> {
    const key = this.codeKey(purpose, email);
    // Count the attempt before comparing so concurrent guesses cannot exceed the limit.
    const attempts = await this.redis.hincrby(key, 'attempts', 1);
    const stored = await this.redis.hget(key, 'hash');

    if (!stored) {
      await this.redis.del(key);
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'OTP_INVALID_OR_EXPIRED',
        'The code is invalid or has expired. Request a new one.',
      );
    }
    if (attempts > this.maxAttempts) {
      await this.redis.del(key);
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        'OTP_TOO_MANY_ATTEMPTS',
        'Too many incorrect attempts. Request a new code.',
      );
    }

    const expected = Buffer.from(stored, 'hex');
    const actual = Buffer.from(this.hash(purpose, email, code), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'OTP_INCORRECT', 'The code is incorrect', {
        attemptsRemaining: Math.max(0, this.maxAttempts - attempts),
      });
    }

    await this.redis.del(key);
  }

  private hash(purpose: OtpPurpose, email: string, code: string): string {
    return createHash('sha256').update(`${purpose}:${email}:${code}`).digest('hex');
  }

  private codeKey(purpose: OtpPurpose, email: string): string {
    return `otp:${purpose}:${email}`;
  }

  private cooldownKey(purpose: OtpPurpose, email: string): string {
    return `otp-cooldown:${purpose}:${email}`;
  }
}
