import { type AppConfigService } from '../../config/environment';
import { type MailMessage, type MailSender } from './mail-sender';

export interface MailAddress {
  email: string;
  name?: string;
}

/** Splits `Pawly <no-reply@pawly.app>` (or a bare address) into `{ email, name }`. */
export function parseMailAddress(value: string): MailAddress {
  const match = /^\s*"?([^"<]*?)"?\s*<\s*([^>\s]+)\s*>\s*$/.exec(value);
  if (!match) return { email: value.trim() };
  const name = match[1].trim();
  return name ? { email: match[2], name } : { email: match[2] };
}

/**
 * Delivers through Brevo's transactional email HTTP API (no SMTP, which Render's free plan
 * blocks). The MAIL_FROM address must be a sender verified in the Brevo account; a single
 * verified address (even a Gmail one) is enough, no domain is needed.
 */
export class BrevoMailSender implements MailSender {
  private readonly sender: MailAddress;
  private readonly apiKey: string;
  private readonly url: string;

  constructor(config: AppConfigService) {
    this.sender = parseMailAddress(config.get('MAIL_FROM', { infer: true }));
    this.apiKey = config.get('BREVO_API_KEY', { infer: true }) ?? '';
    this.url = config.get('BREVO_API_URL', { infer: true });
  }

  async send(message: MailMessage): Promise<void> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: this.sender,
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        ...(message.html ? { htmlContent: message.html } : {}),
        tags: ['pawly'],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // Brevo answers { code, message }; never echo the API key.
      const detail = (await response.text().catch(() => '')).slice(0, 500);
      throw new Error(`Brevo rejected the email (HTTP ${response.status}): ${detail}`);
    }
  }
}
