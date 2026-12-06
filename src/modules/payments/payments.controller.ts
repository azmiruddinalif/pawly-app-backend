import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { PaymentProvider, PaymentPurpose } from '@prisma/client';
import { type Response } from 'express';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { PaymentDto, PaymentListQueryDto, PaymentMethodDto } from './dto/payment.dto';
import { formatTaka, PaymentsService } from './payments.service';

const UUID = new ParseUUIDPipe();
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Public()
  @Get('methods')
  @ResponseMessage('Payment methods retrieved')
  @ApiOperation({
    summary:
      'Payment methods available right now (bKash, Nagad, card via SSLCommerz, cash on delivery for shop orders)',
  })
  @ApiQuery({ name: 'purpose', enum: PaymentPurpose })
  @ApiEnvelopedResponse(PaymentMethodDto, {
    status: HttpStatus.OK,
    description: 'Methods',
    message: 'Payment methods retrieved',
    isArray: true,
  })
  methods(
    @Query('purpose', new ParseEnumPipe(PaymentPurpose)) purpose: PaymentPurpose,
  ): PaymentMethodDto[] {
    return this.payments.methods(purpose);
  }

  @Get()
  @ApiBearerAuth()
  @ResponseMessage('Payments retrieved')
  @ApiOperation({ summary: 'My payment history' })
  @ApiEnvelopedResponse(PaymentDto, {
    status: HttpStatus.OK,
    description: 'Payments',
    message: 'Payments retrieved',
    isArray: true,
  })
  list(@CurrentUser() user: AuthUser, @Query() query: PaymentListQueryDto): Promise<PaymentDto[]> {
    return this.payments.list(user.userId, query);
  }

  @Get(':paymentId')
  @ApiBearerAuth()
  @ResponseMessage('Payment retrieved')
  @ApiOperation({ summary: 'Payment status (poll after returning from the checkout)' })
  @ApiEnvelopedResponse(PaymentDto, {
    status: HttpStatus.OK,
    description: 'Payment',
    message: 'Payment retrieved',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'PAYMENT_NOT_FOUND')
  get(
    @CurrentUser() user: AuthUser,
    @Param('paymentId', UUID) paymentId: string,
  ): Promise<PaymentDto> {
    return this.payments.get(user.userId, paymentId);
  }

  @Post(':paymentId/verify')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Payment verified')
  @ApiOperation({ summary: 'Ask the provider again for the result of a pending payment' })
  @ApiEnvelopedResponse(PaymentDto, {
    status: HttpStatus.OK,
    description: 'Payment',
    message: 'Payment verified',
  })
  verify(
    @CurrentUser() user: AuthUser,
    @Param('paymentId', UUID) paymentId: string,
  ): Promise<PaymentDto> {
    return this.payments.refresh(user.userId, paymentId);
  }

  // ─── Provider redirects (browser) ────────────────────────────────────────

  @Public()
  @Get('callback/bkash/:paymentId')
  @ApiExcludeEndpoint()
  async bkash(
    @Param('paymentId', UUID) paymentId: string,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    await this.redirectAfter(PaymentProvider.BKASH, paymentId, query, res);
  }

  @Public()
  @Get('callback/nagad/:paymentId')
  @ApiExcludeEndpoint()
  async nagad(
    @Param('paymentId', UUID) paymentId: string,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    await this.redirectAfter(PaymentProvider.NAGAD, paymentId, query, res);
  }

  @Public()
  @Post('callback/sslcommerz/:paymentId/:outcome')
  @ApiExcludeEndpoint()
  async sslcommerz(
    @Param('paymentId', UUID) paymentId: string,
    @Param('outcome') outcome: string,
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    await this.redirectAfter(PaymentProvider.SSLCOMMERZ, paymentId, { ...body, outcome }, res);
  }

  /** Sandbox checkout page (development/staging only). */
  @Public()
  @Get('mock/:paymentId')
  @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async mockPage(@Param('paymentId', UUID) paymentId: string, @Res() res: Response): Promise<void> {
    const payment = await this.payments.getForMock(paymentId);
    const link = (outcome: string) =>
      `/api/v1/payments/callback/mock/${payment.id}?outcome=${outcome}`;
    res.send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pawly test payment</title>
<style>body{font-family:system-ui;margin:0;padding:32px;background:#fff7ef;color:#111}main{max-width:420px;margin:auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 2px 12px #0001}
a{display:block;text-align:center;padding:14px;border-radius:12px;margin-top:12px;text-decoration:none;font-weight:600}.ok{background:#16a34a;color:#fff}.fail{background:#dc2626;color:#fff}.cancel{background:#e5e7eb;color:#111}</style></head>
<body><main><h2>🐾 Pawly sandbox payment</h2><p>${escapeHtml(payment.purpose.toLowerCase())} · <strong>${escapeHtml(formatTaka(payment.amountMinor))}</strong></p>
<p style="color:#6b7280">No real money moves. Choose an outcome:</p>
<a class="ok" href="${link('success')}">Pay successfully</a><a class="fail" href="${link('fail')}">Fail payment</a><a class="cancel" href="${link('cancel')}">Cancel</a></main></body></html>`);
  }

  @Public()
  @Get('callback/mock/:paymentId')
  @ApiExcludeEndpoint()
  async mock(
    @Param('paymentId', UUID) paymentId: string,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    await this.redirectAfter(PaymentProvider.MOCK, paymentId, query, res);
  }

  private async redirectAfter(
    provider: PaymentProvider,
    paymentId: string,
    params: Record<string, string>,
    res: Response,
  ): Promise<void> {
    const payment = await this.payments.handleCallback(provider, paymentId, params);
    res.redirect(303, this.payments.returnRedirect(payment));
  }
}

/** Server-to-server notifications (IPN). */
@ApiTags('Payments')
@Controller('webhooks/payments')
export class PaymentWebhooksController {
  constructor(private readonly payments: PaymentsService) {}

  @Public()
  @Post('sslcommerz')
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async sslcommerzIpn(@Body() body: Record<string, string>): Promise<{ received: boolean }> {
    const paymentId = body.tran_id ?? body.value_a;
    if (!paymentId || !/^[0-9a-f-]{36}$/i.test(paymentId)) return { received: false };
    await this.payments.handleCallback(PaymentProvider.SSLCOMMERZ, paymentId, body);
    return { received: true };
  }
}
