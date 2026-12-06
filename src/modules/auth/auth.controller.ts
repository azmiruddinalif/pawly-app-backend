import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { AuthService } from './auth.service';
import {
  AppleSignInDto,
  EmailDto,
  GoogleSignInDto,
  PhoneDto,
  PhoneSignInDto,
  SwitchHouseholdDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto/auth-requests.dto';
import {
  AuthResultDto,
  AuthTokensDto,
  OtpSentDto,
  PhoneOtpSentDto,
  RegistrationTokenDto,
  SessionDto,
} from './dto/auth-responses.dto';
import { type ClientContext } from './token.service';

// Stricter than the global limit: these endpoints send email/SMS or check credentials.
// OTP sends are additionally limited per number/email (cooldown + daily SMS cap).
const SENSITIVE_LIMIT = { default: { limit: 10, ttl: 60_000 } };

function clientContext(request: Request): ClientContext {
  return {
    ipAddress: request.ip,
    userAgent: request.get('user-agent'),
    deviceName: request.get('x-device-name') ?? undefined,
  };
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('register/send-otp')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Verification code sent')
  @ApiOperation({
    summary: 'Sign-up step 1: email a verification code',
    description: 'Sends a 6-digit code to the email. Fails with EMAIL_TAKEN if already registered.',
  })
  @ApiEnvelopedResponse(OtpSentDto, {
    status: HttpStatus.OK,
    description: 'Code sent',
    message: 'Verification code sent',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'EMAIL_TAKEN')
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'OTP_RESEND_TOO_SOON')
  sendRegistrationOtp(@Body() dto: EmailDto): Promise<OtpSentDto> {
    return this.auth.sendRegistrationOtp(dto.email);
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('register/verify-otp')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Email verified')
  @ApiOperation({
    summary: 'Sign-up step 2: verify the emailed code',
    description: 'Returns a registrationToken that is valid for 30 minutes.',
  })
  @ApiEnvelopedResponse(RegistrationTokenDto, {
    status: HttpStatus.OK,
    description: 'Email verified',
    message: 'Email verified',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'OTP_INCORRECT or OTP_INVALID_OR_EXPIRED')
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'OTP_TOO_MANY_ATTEMPTS')
  verifyRegistrationOtp(@Body() dto: VerifyOtpDto): Promise<RegistrationTokenDto> {
    return this.auth.verifyRegistrationOtp(dto.email, dto.otp);
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('register')
  @ResponseMessage('Account created')
  @ApiOperation({
    summary: 'Sign-up step 3: create the account',
    description:
      'Creates the user with username, phone, password and captcha, and starts the 15-day free trial with access to all features. Country/state are optional now but required for vet services. Returns tokens, so the user is signed in.',
  })
  @ApiEnvelopedResponse(AuthResultDto, {
    status: HttpStatus.CREATED,
    description: 'Account created and signed in',
    message: 'Account created',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED, PASSWORD_MISMATCH, CAPTCHA_FAILED or REGISTRATION_TOKEN_INVALID',
  )
  @ApiErrorResponse(HttpStatus.CONFLICT, 'USERNAME_TAKEN, PHONE_TAKEN or EMAIL_TAKEN')
  register(@Body() dto: RegisterDto, @Req() request: Request): Promise<AuthResultDto> {
    return this.auth.register(dto, clientContext(request));
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('phone/send-otp')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Code sent by SMS')
  @ApiOperation({
    summary: 'Phone sign-in step 1: SMS a one-time code',
    description:
      'Works for new and existing users. Rate limited per IP (10/min), per number (resend cooldown) and by a daily SMS cap per number.',
  })
  @ApiEnvelopedResponse(PhoneOtpSentDto, {
    status: HttpStatus.OK,
    description: 'Code sent',
    message: 'Code sent by SMS',
  })
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'OTP_RESEND_TOO_SOON or SMS_LIMIT_REACHED')
  sendPhoneOtp(@Body() dto: PhoneDto): Promise<PhoneOtpSentDto> {
    return this.auth.sendPhoneOtp(dto.phone);
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('phone/verify')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed in')
  @ApiOperation({
    summary: 'Phone sign-in step 2: verify the code and sign in',
    description:
      'Creates the account (with the 15-day free trial) on first use; `isNewUser` tells the app to show profile setup. Send an `X-Device-Name` header to label the session.',
  })
  @ApiEnvelopedResponse(AuthResultDto, {
    status: HttpStatus.OK,
    description: 'Signed in',
    message: 'Signed in',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'OTP_INCORRECT or OTP_INVALID_OR_EXPIRED')
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'ACCOUNT_SUSPENDED')
  signInWithPhone(@Body() dto: PhoneSignInDto, @Req() request: Request): Promise<AuthResultDto> {
    return this.auth.signInWithPhone(dto, clientContext(request));
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('apple')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed in with Apple')
  @ApiOperation({ summary: 'Sign in or sign up with Apple' })
  @ApiEnvelopedResponse(AuthResultDto, {
    status: HttpStatus.OK,
    description: 'Signed in',
    message: 'Signed in with Apple',
  })
  @ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'APPLE_TOKEN_INVALID')
  @ApiErrorResponse(HttpStatus.SERVICE_UNAVAILABLE, 'APPLE_SIGNIN_NOT_CONFIGURED')
  signInWithApple(@Body() dto: AppleSignInDto, @Req() request: Request): Promise<AuthResultDto> {
    return this.auth.signInWithApple(dto, clientContext(request));
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed in')
  @ApiOperation({ summary: 'Sign in with email, username or phone and password' })
  @ApiEnvelopedResponse(AuthResultDto, {
    status: HttpStatus.OK,
    description: 'Signed in',
    message: 'Signed in',
  })
  @ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS')
  login(@Body() dto: LoginDto, @Req() request: Request): Promise<AuthResultDto> {
    return this.auth.login(dto, clientContext(request));
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed in with Google')
  @ApiOperation({
    summary: 'Sign in or sign up with Google',
    description:
      'Send the Google ID token from the client SDK. Creates the account (with free trial) on first use; `isNewUser` tells the app to collect missing profile fields (see `user.missingProfileFields`).',
  })
  @ApiEnvelopedResponse(AuthResultDto, {
    status: HttpStatus.OK,
    description: 'Signed in',
    message: 'Signed in with Google',
  })
  @ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'GOOGLE_TOKEN_INVALID')
  @ApiErrorResponse(HttpStatus.SERVICE_UNAVAILABLE, 'GOOGLE_SIGNIN_NOT_CONFIGURED')
  signInWithGoogle(@Body() dto: GoogleSignInDto, @Req() request: Request): Promise<AuthResultDto> {
    return this.auth.signInWithGoogle(dto, clientContext(request));
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Tokens refreshed')
  @ApiOperation({
    summary: 'Get a new access token',
    description: 'Rotates the refresh token: always store the new one from the response.',
  })
  @ApiEnvelopedResponse(AuthTokensDto, {
    status: HttpStatus.OK,
    description: 'New token pair',
    message: 'Tokens refreshed',
  })
  @ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'REFRESH_TOKEN_INVALID or REFRESH_TOKEN_REUSED')
  refresh(@Body() dto: RefreshTokenDto, @Req() request: Request): Promise<AuthTokensDto> {
    return this.auth.refresh(dto.refreshToken, clientContext(request));
  }

  @Post('logout')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed out')
  @ApiOperation({ summary: 'Sign out this device (revokes its refresh token)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Signed out',
    message: 'Signed out',
  })
  @ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
  async logout(@CurrentUser() user: AuthUser): Promise<void> {
    await this.auth.logout(user.sessionId);
  }

  @Post('logout-all')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed out everywhere')
  @ApiOperation({ summary: 'Sign out on every device' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'All sessions revoked',
    message: 'Signed out everywhere',
  })
  async logoutEverywhere(@CurrentUser() user: AuthUser): Promise<void> {
    await this.auth.logoutEverywhere(user.userId);
  }

  @Get('sessions')
  @ApiBearerAuth()
  @ResponseMessage('Active sessions')
  @ApiOperation({ summary: 'Devices signed in to this account' })
  @ApiEnvelopedResponse(SessionDto, {
    status: HttpStatus.OK,
    description: 'Sessions',
    message: 'Active sessions',
    isArray: true,
  })
  sessions(@CurrentUser() user: AuthUser): Promise<SessionDto[]> {
    return this.auth.listSessions(user.userId, user.sessionId);
  }

  @Delete('sessions/:id')
  @ApiBearerAuth()
  @ResponseMessage('Session signed out')
  @ApiOperation({ summary: 'Sign out one device' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Session revoked',
    message: 'Session signed out',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'SESSION_NOT_FOUND')
  async revokeSession(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.auth.revokeSession(user.userId, id);
  }

  @Post('switch-household')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Household switched')
  @ApiOperation({
    summary: 'Act in another household you belong to',
    description: 'Returns new tokens scoped to that household; replace the stored tokens.',
  })
  @ApiEnvelopedResponse(AuthTokensDto, {
    status: HttpStatus.OK,
    description: 'New tokens',
    message: 'Household switched',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'HOUSEHOLD_NOT_FOUND')
  switchHousehold(
    @CurrentUser() user: AuthUser,
    @Body() dto: SwitchHouseholdDto,
    @Req() request: Request,
  ): Promise<AuthTokensDto> {
    return this.auth.switchHousehold(
      user.userId,
      user.sessionId,
      dto.workspaceId,
      clientContext(request),
    );
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('password/forgot')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('If an account exists for this email, a reset code has been sent')
  @ApiOperation({ summary: 'Email a password reset code' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Always succeeds, so emails cannot be enumerated',
    message: 'If an account exists for this email, a reset code has been sent',
  })
  async forgotPassword(@Body() dto: EmailDto): Promise<void> {
    await this.auth.forgotPassword(dto.email);
  }

  @Public()
  @Throttle(SENSITIVE_LIMIT)
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password reset. Please sign in.')
  @ApiOperation({
    summary: 'Reset password with the emailed code',
    description: 'Signs out every device.',
  })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Password reset',
    message: 'Password reset. Please sign in.',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'OTP_INCORRECT, OTP_INVALID_OR_EXPIRED or PASSWORD_MISMATCH',
  )
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    await this.auth.resetPassword(dto);
  }
}
