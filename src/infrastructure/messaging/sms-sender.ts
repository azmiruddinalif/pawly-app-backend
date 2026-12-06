import { Logger } from '@nestjs/common';

export interface SmsResult {
  providerMessageId?: string;
  accepted: boolean;
  error?: string;
}

export interface SmsSender {
  readonly name: string;
  send(to: string, body: string, reference: string): Promise<SmsResult>;
}

/** Development transport: writes the SMS to the log (OTP codes are visible in `docker logs`). */
export class LogSmsSender implements SmsSender {
  readonly name = 'log';
  private readonly logger = new Logger('Sms');

  send(to: string, body: string, reference: string): Promise<SmsResult> {
    this.logger.warn(`SMS to ${to}: ${body}`);
    return Promise.resolve({ accepted: true, providerMessageId: reference });
  }
}

/** Bulk SMS BD (bulksmsbd.net). Numbers are sent as 8801XXXXXXXXX. */
export class BulkSmsBdSender implements SmsSender {
  readonly name = 'bulksmsbd';

  constructor(
    private readonly apiKey: string,
    private readonly senderId: string | undefined,
    private readonly url = 'https://bulksmsbd.net/api/smsapi',
  ) {}

  async send(to: string, body: string): Promise<SmsResult> {
    const form = new URLSearchParams({
      api_key: this.apiKey,
      type: 'text',
      number: to.replace(/^\+/, ''),
      message: body,
    });
    if (this.senderId) form.set('senderid', this.senderId);
    const response = await fetch(this.url, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await response.json().catch(() => ({}))) as {
      response_code?: number;
      message_id?: string | number;
      error_message?: string;
    };
    return json.response_code === 202
      ? { accepted: true, providerMessageId: json.message_id?.toString() }
      : { accepted: false, error: json.error_message ?? `HTTP ${response.status}` };
  }
}

/** SSL Wireless SMS Plus (v3 API). */
export class SslWirelessSender implements SmsSender {
  readonly name = 'sslwireless';

  constructor(
    private readonly apiToken: string,
    private readonly sid: string,
    private readonly url = 'https://smsplus.sslwireless.com/api/v3/send-sms',
  ) {}

  async send(to: string, body: string, reference: string): Promise<SmsResult> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        api_token: this.apiToken,
        sid: this.sid,
        msisdn: to.replace(/^\+/, ''),
        sms: body,
        csms_id: reference.replace(/-/g, '').slice(0, 20),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await response.json().catch(() => ({}))) as {
      status?: string;
      error_message?: string;
      smsinfo?: { reference_id?: string }[];
    };
    return json.status === 'SUCCESS'
      ? { accepted: true, providerMessageId: json.smsinfo?.[0]?.reference_id }
      : { accepted: false, error: json.error_message ?? `HTTP ${response.status}` };
  }
}

/** SMS segments: 160 GSM-7 chars, or 70 UCS-2 chars when the text has Bangla or emoji. */
export function smsSegments(body: string): number {
  // eslint-disable-next-line no-control-regex
  const unicode = /[^\u0000-\u007f]/.test(body);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return body.length <= single ? 1 : Math.ceil(body.length / multi);
}
