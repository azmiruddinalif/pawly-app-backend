import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { AppException } from '../../common/exceptions/app.exception';
import { type AppConfigService } from '../../config/environment';

export interface AppleIdentity {
  appleId: string;
  /** Apple only shares the email on first sign-in (may be a private relay address). */
  email?: string;
  emailVerified: boolean;
}

const APPLE_ISSUER = 'https://appleid.apple.com';

/** Verifies Sign in with Apple identity tokens against Apple's published keys. */
@Injectable()
export class AppleIdentityVerifier {
  private readonly audiences: string[];
  private readonly keys = createRemoteJWKSet(new URL(`${APPLE_ISSUER}/auth/keys`));

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.audiences = config
      .get('APPLE_CLIENT_IDS', { infer: true })
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }

  async verify(identityToken: string): Promise<AppleIdentity> {
    if (this.audiences.length === 0) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'APPLE_SIGNIN_NOT_CONFIGURED',
        'Sign in with Apple is not configured on this server',
      );
    }
    try {
      const { payload } = await jwtVerify(identityToken, this.keys, {
        issuer: APPLE_ISSUER,
        audience: this.audiences,
      });
      if (!payload.sub) throw new Error('Token has no subject');
      const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
      return {
        appleId: payload.sub,
        email,
        emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      };
    } catch {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'APPLE_TOKEN_INVALID',
        'Apple sign-in token is invalid or expired',
      );
    }
  }
}
