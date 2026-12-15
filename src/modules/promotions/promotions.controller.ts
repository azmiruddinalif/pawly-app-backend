import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { CouponsService } from './coupons.service';
import {
  CouponDto,
  CouponQuoteDto,
  CreateCouponDto,
  ReferralSummaryDto,
  UpdateCouponDto,
  ValidateCouponDto,
} from './dto/promotion.dto';
import { ReferralsService } from './referrals.service';

@ApiTags('Referrals & promotions')
@ApiBearerAuth()
@Controller()
export class ReferralsController {
  constructor(
    private readonly referrals: ReferralsService,
    private readonly coupons: CouponsService,
  ) {}

  @Get('referrals/me')
  @ResponseMessage('Referral summary retrieved')
  @ApiOperation({ summary: 'My invite-a-friend code, share link and reward counts' })
  @ApiEnvelopedResponse(ReferralSummaryDto, {
    status: HttpStatus.OK,
    description: 'Referral summary',
    message: 'Referral summary retrieved',
  })
  me(@CurrentUser() user: AuthUser): Promise<ReferralSummaryDto> {
    return this.referrals.summary(user.userId);
  }

  @Post('coupons/validate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Coupon applied')
  @ApiOperation({ summary: 'Check a coupon and see the discount before paying' })
  @ApiEnvelopedResponse(CouponQuoteDto, {
    status: HttpStatus.OK,
    description: 'Quote',
    message: 'Coupon applied',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'COUPON_INVALID with the reason')
  validate(@CurrentUser() user: AuthUser, @Body() dto: ValidateCouponDto): Promise<CouponQuoteDto> {
    return this.coupons.quote(dto.code, user.userId, dto.appliesTo, dto.amountMinor, dto.sellerId);
  }
}

@ApiTags('Admin · Promotions')
@UseInterceptors(AuditedInterceptor)
@Controller('admin/coupons')
export class CouponsAdminController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  @RequirePermissions('promotions:manage')
  @ResponseMessage('Coupons retrieved')
  @ApiQuery({ name: 'sellerId', required: false })
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.OK,
    description: 'Coupons',
    message: 'Coupons retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List platform coupons' })
  list(
    @Query('sellerId', new ParseUUIDPipe({ optional: true })) sellerId?: string,
  ): Promise<CouponDto[]> {
    return this.coupons.list(sellerId);
  }

  @Post()
  @RequirePermissions('promotions:manage')
  @ResponseMessage('Coupon created')
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.CREATED,
    description: 'Coupon',
    message: 'Coupon created',
  })
  @ApiOperation({ summary: 'Create a platform coupon' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCouponDto): Promise<CouponDto> {
    return this.coupons.create(dto, user.userId);
  }

  @Patch(':couponId')
  @RequirePermissions('promotions:manage')
  @ResponseMessage('Coupon updated')
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.OK,
    description: 'Coupon',
    message: 'Coupon updated',
  })
  @ApiOperation({ summary: 'Update a platform coupon' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('couponId', new ParseUUIDPipe()) couponId: string,
    @Body() dto: UpdateCouponDto,
  ): Promise<CouponDto> {
    return this.coupons.update(couponId, dto, user.userId);
  }
}
