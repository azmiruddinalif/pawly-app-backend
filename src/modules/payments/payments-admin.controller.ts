import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PaymentProvider } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse } from '../../common/swagger/api-responses';
import {
  CompleteRefundDto,
  CreateRefundDto,
  LedgerBalanceDto,
  MarkPayoutFailedDto,
  MarkPayoutPaidDto,
  PaymentDto,
  PaymentListQueryDto,
  PayoutDto,
  PayoutQueryDto,
  RefundDto,
} from './dto/payment.dto';
import { LedgerService } from './ledger.service';
import { PaymentsService } from './payments.service';
import { PayoutsService } from './payouts.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Admin · Finance')
@UseInterceptors(AuditedInterceptor)
@Controller('admin')
export class PaymentsAdminController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly ledger: LedgerService,
    private readonly payouts: PayoutsService,
  ) {}

  @Get('payments')
  @RequirePermissions('payments:read')
  @ResponseMessage('Payments retrieved')
  @ApiOperation({ summary: 'Search payments' })
  @ApiQuery({ name: 'provider', enum: PaymentProvider, required: false })
  @ApiQuery({ name: 'userId', required: false })
  @ApiEnvelopedResponse(PaymentDto, {
    status: HttpStatus.OK,
    description: 'Payments',
    message: 'Payments retrieved',
    isArray: true,
  })
  list(
    @Query() query: PaymentListQueryDto,
    @Query('provider', new ParseEnumPipe(PaymentProvider, { optional: true }))
    provider?: PaymentProvider,
    @Query('userId', new ParseUUIDPipe({ optional: true })) userId?: string,
  ): Promise<PaymentDto[]> {
    return this.payments.adminList({ ...query, provider, userId });
  }

  @Get('payments/:paymentId')
  @RequirePermissions('payments:read')
  @ResponseMessage('Payment retrieved')
  @ApiOperation({ summary: 'Payment with refunds' })
  @ApiEnvelopedResponse(PaymentDto, {
    status: HttpStatus.OK,
    description: 'Payment',
    message: 'Payment retrieved',
  })
  get(@Param('paymentId', UUID) paymentId: string): Promise<PaymentDto & { refunds: RefundDto[] }> {
    return this.payments.adminGet(paymentId);
  }

  @Post('payments/:paymentId/refunds')
  @RequirePermissions('payments:refund')
  @ResponseMessage('Refund requested')
  @ApiOperation({ summary: 'Refund a payment (full by default, or partial)' })
  @ApiEnvelopedResponse(RefundDto, {
    status: HttpStatus.CREATED,
    description: 'Refund',
    message: 'Refund requested',
  })
  refund(
    @CurrentUser() user: AuthUser,
    @Param('paymentId', UUID) paymentId: string,
    @Body() dto: CreateRefundDto,
  ): Promise<RefundDto> {
    return this.payments.refund(paymentId, dto.amountMinor, dto.reason, user.userId);
  }

  @Post('refunds/:refundId/complete')
  @RequirePermissions('payments:refund')
  @ResponseMessage('Refund completed')
  @ApiOperation({
    summary: 'Mark a pending refund as done (provider confirmed or processed manually)',
  })
  async completeRefund(
    @CurrentUser() user: AuthUser,
    @Param('refundId', UUID) refundId: string,
    @Body() dto: CompleteRefundDto,
  ): Promise<null> {
    await this.payments.completeRefund(refundId, dto.providerRef, user.userId);
    return null;
  }

  @Get('ledger/balances')
  @RequirePermissions('payments:read')
  @ResponseMessage('Ledger balances retrieved')
  @ApiOperation({
    summary: 'Ledger account balances (filter with prefix, e.g. "vet:" or "platform:")',
  })
  @ApiQuery({ name: 'prefix', required: false })
  @ApiEnvelopedResponse(LedgerBalanceDto, {
    status: HttpStatus.OK,
    description: 'Balances',
    message: 'Ledger balances retrieved',
    isArray: true,
  })
  balances(@Query('prefix') prefix?: string): Promise<LedgerBalanceDto[]> {
    return this.ledger.balances(prefix);
  }

  @Get('payouts')
  @RequirePermissions('payouts:manage')
  @ResponseMessage('Payouts retrieved')
  @ApiOperation({ summary: 'Payout queue' })
  @ApiEnvelopedResponse(PayoutDto, {
    status: HttpStatus.OK,
    description: 'Payouts',
    message: 'Payouts retrieved',
    isArray: true,
  })
  payoutList(@Query() query: PayoutQueryDto): Promise<PayoutDto[]> {
    return this.payouts.list(query);
  }

  @Post('payouts/run')
  @RequirePermissions('payouts:manage')
  @ResponseMessage('Payout run finished')
  @ApiOperation({ summary: 'Queue payouts now for every payee over the minimum balance' })
  async runPayouts(): Promise<{ created: number }> {
    return { created: await this.payouts.schedulePayouts(new Date()) };
  }

  @Post('payouts/:payoutId/processing')
  @RequirePermissions('payouts:manage')
  @ResponseMessage('Payout processing')
  @ApiEnvelopedResponse(PayoutDto, {
    status: HttpStatus.CREATED,
    description: 'Payout',
    message: 'Payout processing',
  })
  @ApiOperation({ summary: 'Mark a payout as processing' })
  processing(
    @CurrentUser() user: AuthUser,
    @Param('payoutId', UUID) payoutId: string,
  ): Promise<PayoutDto> {
    return this.payouts.markProcessing(payoutId, user.userId);
  }

  @Post('payouts/:payoutId/paid')
  @RequirePermissions('payouts:manage')
  @ResponseMessage('Payout marked paid')
  @ApiEnvelopedResponse(PayoutDto, {
    status: HttpStatus.CREATED,
    description: 'Payout',
    message: 'Payout marked paid',
  })
  @ApiOperation({ summary: 'Mark a payout as paid' })
  paid(
    @CurrentUser() user: AuthUser,
    @Param('payoutId', UUID) payoutId: string,
    @Body() dto: MarkPayoutPaidDto,
  ): Promise<PayoutDto> {
    return this.payouts.markPaid(payoutId, dto, user.userId);
  }

  @Post('payouts/:payoutId/failed')
  @RequirePermissions('payouts:manage')
  @ResponseMessage('Payout marked failed')
  @ApiEnvelopedResponse(PayoutDto, {
    status: HttpStatus.CREATED,
    description: 'Payout',
    message: 'Payout marked failed',
  })
  @ApiOperation({ summary: 'Mark a payout as failed' })
  failed(
    @CurrentUser() user: AuthUser,
    @Param('payoutId', UUID) payoutId: string,
    @Body() dto: MarkPayoutFailedDto,
  ): Promise<PayoutDto> {
    return this.payouts.markFailed(payoutId, dto.note, user.userId);
  }
}
