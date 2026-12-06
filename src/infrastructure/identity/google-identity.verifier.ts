import { HttpStatus, Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';
import { AppException } from '../../common/exceptions/app.exception';
import { type AppConfigService } from '../../config/environment';

export interface GoogleIdentity {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

/** Verifies Google ID tokens issued to one of the app's OAuth clients. */
@Injectable()
export class GoogleIdentityVerifier {
  private readonly client = new OAuth2Client();
  private readonly audiences: string[];

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.audiences = config
      .get('GOOGLE_CLIENT_IDS', { infer: true })
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    if (this.audiences.length === 0) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'GOOGLE_SIGNIN_NOT_CONFIGURED',
        'Google sign-in is not configured on this server',
      );
    }

    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: this.audiences });
      const payload = ticket.getPayload();
      if (!payload?.sub || !payload.email) {
        throw new Error('Token has no subject or email');
      }
      return {
        googleId: payload.sub,
        email: payload.email.toLowerCase(),
        emailVerified: payload.email_verified === true,
        name: payload.name,
      };
    } catch {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'GOOGLE_TOKEN_INVALID',
        'Google sign-in token is invalid or expired',
      );
    }
  }
}
