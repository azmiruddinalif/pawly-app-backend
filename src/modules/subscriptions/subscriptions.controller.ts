import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  ParseEnumPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PlanAudience } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse } from '../../common/swagger/api-responses';
import {
  InvoiceDto,
  SubscriptionCheckoutDto,
  SubscriptionCheckoutResultDto,
} from './dto/billing.dto';
import { PlanDto } from './dto/plan.dto';
import { SubscriptionStatusDto } from './dto/subscription-status.dto';
import { SubscriptionBillingService } from './subscription-billing.service';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('Subscriptions')
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly billing: SubscriptionBillingService,
  ) {}

  @Public()
  @Get('plans')
  @ResponseMessage('Plans retrieved')
  @ApiOperation({
    summary: 'List subscription plans',
    description:
      'Public: shown on the subscription page right after the user picks the free trial.',
  })
  @ApiEnvelopedResponse(PlanDto, {
    status: HttpStatus.OK,
    description: 'Active plans',
    message: 'Plans retrieved',
    isArray: true,
  })
  @ApiQuery({
    name: 'audience',
    enum: PlanAudience,
    required: false,
    description: 'PET_PARENT (default app), VET or CLINIC',
  })
  listPlans(
    @Query('audience', new ParseEnumPipe(PlanAudience, { optional: true })) audience?: PlanAudience,
  ): Promise<PlanDto[]> {
    return this.subscriptions.listPlans(audience);
  }

  @Get('me')
  @ApiBearerAuth()
  @ResponseMessage('Subscription retrieved')
  @ApiOperation({
    summary: 'Current subscription / free-trial status',
    description: 'Every new account starts a free trial with access to all features.',
  })
  @ApiEnvelopedResponse(SubscriptionStatusDto, {
    status: HttpStatus.OK,
    description: 'Subscription status',
    message: 'Subscription retrieved',
  })
  getStatus(@CurrentUser() user: AuthUser): Promise<SubscriptionStatusDto> {
    return this.subscriptions.getStatus(user.workspaceId);
  }

  @Post('checkout')
  @ApiBearerAuth()
  @ResponseMessage('Checkout started')
  @ApiOperation({
    summary: 'Buy or renew a pet-parent plan for the active household',
    description:
      'Creates an invoice and a payment. Open `payment.checkoutUrl` (bKash/Nagad/SSLCommerz). After paying, the app is sent to PAYMENT_RETURN_URL and the plan activates (renewals extend from the current period end).',
  })
  @ApiEnvelopedResponse(SubscriptionCheckoutResultDto, {
    status: HttpStatus.CREATED,
    description: 'Invoice and payment',
    message: 'Checkout started',
  })
  checkout(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubscriptionCheckoutDto,
  ): Promise<SubscriptionCheckoutResultDto> {
    return this.billing.checkout({ workspaceId: user.workspaceId }, user.userId, dto);
  }

  @Post('cancel')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Subscription canceled')
  @ApiOperation({ summary: 'Cancel at period end (features stay until then)' })
  @ApiEnvelopedResponse(SubscriptionStatusDto, {
    status: HttpStatus.OK,
    description: 'Status',
    message: 'Subscription canceled',
  })
  async cancel(@CurrentUser() user: AuthUser): Promise<SubscriptionStatusDto> {
    await this.billing.cancel({ workspaceId: user.workspaceId }, user.userId);
    return this.subscriptions.getStatus(user.workspaceId);
  }

  @Post('resume')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Subscription resumed')
  @ApiOperation({ summary: 'Undo a cancellation before the period ends' })
  @ApiEnvelopedResponse(SubscriptionStatusDto, {
    status: HttpStatus.OK,
    description: 'Status',
    message: 'Subscription resumed',
  })
  async resume(@CurrentUser() user: AuthUser): Promise<SubscriptionStatusDto> {
    await this.billing.resume({ workspaceId: user.workspaceId }, user.userId);
    return this.subscriptions.getStatus(user.workspaceId);
  }

  @Get('invoices')
  @ApiBearerAuth()
  @ResponseMessage('Invoices retrieved')
  @ApiOperation({ summary: 'Billing history of the active household' })
  @ApiEnvelopedResponse(InvoiceDto, {
    status: HttpStatus.OK,
    description: 'Invoices',
    message: 'Invoices retrieved',
    isArray: true,
  })
  invoices(@CurrentUser() user: AuthUser): Promise<InvoiceDto[]> {
    return this.billing.invoices({ workspaceId: user.workspaceId });
  }
}
