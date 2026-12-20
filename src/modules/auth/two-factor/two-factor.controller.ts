import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import { type AuthUser } from '../../../common/auth/auth-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../../common/swagger/api-responses';
import {
  TwoFactorBackupCodesDto,
  TwoFactorCodeDto,
  TwoFactorEmailSentDto,
  TwoFactorEnabledDto,
  TwoFactorSetupDto,
  TwoFactorStatusDto,
  TwoFactorVerifiedDto,
  TwoFactorVerifyDto,
} from './two-factor.dto';
import { TwoFactorService } from './two-factor.service';

const CODE_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Auth · Two-step verification')
@ApiBearerAuth()
@Controller('auth/2fa')
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Get()
  @ResponseMessage('Two-step verification status')
  @ApiOperation({
    summary: 'Two-step verification status of the signed-in account',
    description:
      'Call after password sign-in. Staff with `enabled: false` set it up (`/setup`, `/enable`); ' +
      'with `enabled: true` and `verified: false` they enter a code (`/verify`). ' +
      'Or, with nothing to set up, `POST /email` sends a code and `/verify` takes it as `emailCode`.',
  })
  @ApiEnvelopedResponse(TwoFactorStatusDto, {
    status: HttpStatus.OK,
    description: 'Status',
    message: 'Two-step verification status',
  })
  status(@CurrentUser() user: AuthUser): Promise<TwoFactorStatusDto> {
    return this.twoFactor.status(user);
  }

  @Post('setup')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Scan the QR code')
  @ApiOperation({
    summary: 'Start authenticator-app setup (staff only)',
    description:
      'Returns a new secret and otpauth link for the QR code. Nothing changes until `/enable`.',
  })
  @ApiEnvelopedResponse(TwoFactorSetupDto, {
    status: HttpStatus.OK,
    description: 'Secret for the authenticator app',
    message: 'Scan the QR code',
  })
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'TWO_FACTOR_STAFF_ONLY')
  @ApiErrorResponse(HttpStatus.CONFLICT, 'TWO_FACTOR_ALREADY_ENABLED')
  setup(@CurrentUser() user: AuthUser): Promise<TwoFactorSetupDto> {
    return this.twoFactor.setup(user);
  }

  @Post('enable')
  @Throttle(CODE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step verification is on')
  @ApiOperation({
    summary: 'Confirm the first code and turn two-step verification on',
    description:
      'Returns ten one-time backup codes (shown once) and a new access token for this session that works on admin routes.',
  })
  @ApiEnvelopedResponse(TwoFactorEnabledDto, {
    status: HttpStatus.OK,
    description: 'Enabled',
    message: 'Two-step verification is on',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'TWO_FACTOR_CODE_INCORRECT or TWO_FACTOR_SETUP_NOT_STARTED',
  )
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'TWO_FACTOR_LOCKED')
  enable(
    @CurrentUser() user: AuthUser,
    @Body() dto: TwoFactorCodeDto,
    @Req() request: Request,
  ): Promise<TwoFactorEnabledDto> {
    return this.twoFactor.enable(user, dto.code, request.ip);
  }

  @Post('email')
  @Throttle(CODE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Sign-in code sent')
  @ApiOperation({
    summary: 'Sign-in step 2 by email: send a 6-digit code to the account email',
    description:
      'Staff only. The code works for 10 minutes, once; enter it with `POST /auth/2fa/verify` as `emailCode`. ' +
      'Another code can be asked for after the resend cooldown.',
  })
  @ApiEnvelopedResponse(TwoFactorEmailSentDto, {
    status: HttpStatus.OK,
    description: 'Code sent',
    message: 'Sign-in code sent',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'TWO_FACTOR_NO_EMAIL')
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'TWO_FACTOR_STAFF_ONLY')
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'OTP_RESEND_TOO_SOON or TWO_FACTOR_LOCKED')
  sendEmailCode(
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<TwoFactorEmailSentDto> {
    return this.twoFactor.sendEmailCode(user, request.ip);
  }

  @Post('verify')
  @Throttle(CODE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Code accepted')
  @ApiOperation({
    summary: 'Sign-in step 2: enter an authenticator, email or backup code',
    description:
      'Returns a new access token for this session that works on admin routes for 12 hours; keep the refresh token. Five wrong codes lock verification for 30 minutes.',
  })
  @ApiEnvelopedResponse(TwoFactorVerifiedDto, {
    status: HttpStatus.OK,
    description: 'Verified',
    message: 'Code accepted',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'TWO_FACTOR_CODE_INCORRECT or TWO_FACTOR_NOT_ENABLED')
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'TWO_FACTOR_LOCKED')
  verify(
    @CurrentUser() user: AuthUser,
    @Body() dto: TwoFactorVerifyDto,
    @Req() request: Request,
  ): Promise<TwoFactorVerifiedDto> {
    return this.twoFactor.verify(user, dto, request.ip);
  }

  @Post('backup-codes')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('New backup codes')
  @ApiOperation({ summary: 'Replace the backup codes (needs a verified session)' })
  @ApiEnvelopedResponse(TwoFactorBackupCodesDto, {
    status: HttpStatus.OK,
    description: 'New codes',
    message: 'New backup codes',
  })
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'TWO_FACTOR_REQUIRED')
  regenerate(
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<TwoFactorBackupCodesDto> {
    return this.twoFactor.regenerateBackupCodes(user, request.ip);
  }
}
