import { type AppConfigService } from '../../config/environment';
import { type MailMessage, type MailSender } from './mail-sender';

export interface MailAddress {
  email: string;
  name?: string;
}

/** Splits `Pawly <no-reply@pawly.app>` (or a bare address) into Mailtrap's `{ email, name }`. */
export function parseMailAddress(value: string): MailAddress {
  const match = /^\s*"?([^"<]*?)"?\s*<\s*([^>\s]+)\s*>\s*$/.exec(value);
  if (!match) return { email: value.trim() };
  const name = match[1].trim();
  return name ? { email: match[2], name } : { email: match[2] };
}

/**
 * Delivers through Mailtrap's Email Sending HTTP API (no SMTP). Mailtrap only accepts a sender on
 * a domain verified in the account; its demo domain can only send to the account owner.
 */
export class MailtrapMailSender implements MailSender {
  private readonly from: MailAddress;
  private readonly token: string;
  private readonly url: string;

  constructor(config: AppConfigService) {
    this.from = parseMailAddress(config.get('MAIL_FROM', { infer: true }));
    this.token = config.get('MAILTRAP_API_TOKEN', { infer: true }) ?? '';
    this.url = config.get('MAILTRAP_API_URL', { infer: true });
  }

  async send(message: MailMessage): Promise<void> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.from,
        to: [{ email: message.to }],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        category: 'Pawly',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // Mailtrap answers { success: false, errors: [...] }; never echo the token.
      const detail = (await response.text().catch(() => '')).slice(0, 500);
      throw new Error(`Mailtrap rejected the email (HTTP ${response.status}): ${detail}`);
    }
  }
}
