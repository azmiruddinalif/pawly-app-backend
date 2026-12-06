import { Body, Controller, HttpCode, HttpStatus, Inject, Param, Post, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { forbidden } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { MessagingService } from './messaging.service';

const DELIVERED = new Set(['delivered', 'success', 'deliverd', '1', 'DELIVRD']);

/** Delivery reports from the SMS gateway: `POST /api/v1/webhooks/sms/:provider?token=…`. */

/** Stringifies a provider field without turning objects into "[object Object]". */
const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

@ApiExcludeController()
@Public()
@Controller('webhooks/sms')
export class SmsWebhookController {
  constructor(
    private readonly messaging: MessagingService,
    @Inject(ConfigService) private readonly config: AppConfigService,
  ) {}

  @Post(':provider')
  @HttpCode(HttpStatus.OK)
  async deliveryReport(
    @Param('provider') _provider: string,
    @Query('token') token: string | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<{ updated: number }> {
    const expected = this.config.get('SMS_WEBHOOK_TOKEN', { infer: true });
    if (!expected || token !== expected) {
      throw forbidden('WEBHOOK_TOKEN_INVALID', 'Invalid webhook token');
    }
    const id = text(body.message_id ?? body.reference_id ?? body.csms_id ?? body.id);
    const status = text(body.status ?? body.dlr_status ?? body.sms_status);
    if (!id) return { updated: 0 };
    const updated = await this.messaging.recordDeliveryReport(
      id,
      DELIVERED.has(status) || DELIVERED.has(status.toLowerCase()),
      DELIVERED.has(status.toLowerCase()) ? undefined : status,
    );
    return { updated };
  }
}
