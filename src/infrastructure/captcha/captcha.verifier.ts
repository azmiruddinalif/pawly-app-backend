import { HttpStatus, Injectable, Logger, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/exceptions/app.exception';
import { type AppConfigService, CaptchaProvider } from '../../config/environment';

const VERIFY_URLS: Record<Exclude<CaptchaProvider, CaptchaProvider.None>, string> = {
  [CaptchaProvider.Turnstile]: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  [CaptchaProvider.Recaptcha]: 'https://www.google.com/recaptcha/api/siteverify',
  [CaptchaProvider.Hcaptcha]: 'https://api.hcaptcha.com/siteverify',
};

const VERIFY_TIMEOUT_MS = 5_000;

/**
 * Verifies a client captcha token. All three supported providers share the same
 * `siteverify` contract (form-encoded secret + response, JSON `{ success }`).
 */
@Injectable()
export class CaptchaVerifier {
  private readonly logger = new Logger(CaptchaVerifier.name);

  constructor(@Inject(ConfigService) private readonly config: AppConfigService) {}

  async verify(token: string | undefined, remoteIp?: string): Promise<void> {
    const config = this.config;
    const provider = config.get('CAPTCHA_PROVIDER', { infer: true });
    if (provider === CaptchaProvider.None) {
      return;
    }
    if (!token) {
      throw this.failed();
    }

    const body = new URLSearchParams({
      secret: config.get('CAPTCHA_SECRET_KEY', { infer: true }) ?? '',
      response: token,
    });
    if (remoteIp) {
      body.set('remoteip', remoteIp);
    }

    let success = false;
    try {
      const response = await fetch(VERIFY_URLS[provider], {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      success = ((await response.json()) as { success?: boolean }).success === true;
    } catch (error) {
      this.logger.error(`Captcha verification request failed: ${(error as Error).message}`);
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'CAPTCHA_UNAVAILABLE',
        'Captcha verification is temporarily unavailable. Please try again.',
      );
    }

    if (!success) {
      throw this.failed();
    }
  }

  private failed(): AppException {
    return new AppException(
      HttpStatus.BAD_REQUEST,
      'CAPTCHA_FAILED',
      'Captcha verification failed. Please try again.',
    );
  }
}
