import { Logger } from '@nestjs/common';

export const PUSH_SENDER = Symbol('PUSH_SENDER');

export interface PushMessage {
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, string>;
  /** Android channel / iOS category. */
  channelId?: string;
}

export interface PushResult {
  /** Tokens the provider reported as no longer registered; the caller deletes them. */
  invalidTokens: string[];
}

export interface PushSender {
  readonly name: string;
  send(message: PushMessage): Promise<PushResult>;
}

/** Development: logs what would be pushed. In-app notifications are stored either way. */
export class LogPushSender implements PushSender {
  readonly name = 'log';
  private readonly logger = new Logger('Push');

  send(message: PushMessage): Promise<PushResult> {
    this.logger.debug(`Push to ${message.tokens.length} device(s): ${message.title}`);
    return Promise.resolve({ invalidTokens: [] });
  }
}

interface ExpoTicket {
  status: 'ok' | 'error';
  message?: string;
  details?: { error?: string };
}

/** Expo push service (works for both iOS and Android builds made with Expo). */
export class ExpoPushSender implements PushSender {
  readonly name = 'expo';
  private readonly logger = new Logger('ExpoPush');

  constructor(
    private readonly accessToken?: string,
    private readonly url = 'https://exp.host/--/api/v2/push/send',
  ) {}

  async send(message: PushMessage): Promise<PushResult> {
    const tokens = message.tokens.filter((token) => /^Expo(nent)?PushToken\[.+\]$/.test(token));
    const invalidTokens = message.tokens.filter((token) => !tokens.includes(token));
    // Expo accepts up to 100 messages per request.
    for (let index = 0; index < tokens.length; index += 100) {
      const batch = tokens.slice(index, index + 100);
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: JSON.stringify(
          batch.map((to) => ({
            to,
            title: message.title,
            body: message.body,
            data: message.data,
            sound: 'default',
            channelId: message.channelId ?? 'default',
            priority: 'high',
          })),
        ),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        throw new Error(`Expo push failed with HTTP ${response.status}`);
      }
      const json = (await response.json()) as { data?: ExpoTicket[] };
      json.data?.forEach((ticket, position) => {
        if (ticket.status === 'error') {
          if (ticket.details?.error === 'DeviceNotRegistered') invalidTokens.push(batch[position]);
          else this.logger.warn(`Expo push error: ${ticket.message}`);
        }
      });
    }
    return { invalidTokens };
  }
}
