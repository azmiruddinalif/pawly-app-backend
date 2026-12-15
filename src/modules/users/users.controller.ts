import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { AccountLifecycleService } from './account-lifecycle.service';
import {
  DataExportDto,
  DeletionStatusDto,
  PhoneVerificationSentDto,
  RequestDeletionDto,
  VerifyPhoneDto,
} from './dto/account.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileDto } from './dto/user-profile.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('users/me')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly lifecycle: AccountLifecycleService,
  ) {}

  @Get()
  @ResponseMessage('Profile retrieved')
  @ApiOperation({ summary: 'Get the signed-in user profile' })
  @ApiEnvelopedResponse(UserProfileDto, {
    status: HttpStatus.OK,
    description: 'Profile',
    message: 'Profile retrieved',
  })
  getProfile(@CurrentUser() user: AuthUser): Promise<UserProfileDto> {
    return this.users.getProfile(user.userId);
  }

  @Patch()
  @ResponseMessage('Profile updated')
  @ApiOperation({
    summary: 'Update profile',
    description:
      'Update username, phone, display name, language (EN/BN), location (country/state are needed for vet services; city/area/coordinates power "vets near me") or timezone.',
  })
  @ApiEnvelopedResponse(UserProfileDto, {
    status: HttpStatus.OK,
    description: 'Updated profile',
    message: 'Profile updated',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'USERNAME_TAKEN or PHONE_TAKEN')
  updateProfile(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateProfileDto,
  ): Promise<UserProfileDto> {
    return this.users.updateProfile(user.userId, dto);
  }

  @Post('password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password changed')
  @ApiOperation({
    summary: 'Change (or set) password',
    description: 'Signs out all other devices. Google-only accounts can set a first password.',
  })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Password changed',
    message: 'Password changed',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'CURRENT_PASSWORD_INCORRECT or PASSWORD_MISMATCH')
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    await this.users.changePassword(user.userId, user.sessionId, dto);
  }

  @Post('avatar')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', properties: { image: { type: 'string', format: 'binary' } } },
  })
  @ResponseMessage('Photo updated')
  @ApiOperation({ summary: 'Upload a profile photo (JPEG, PNG or WebP, max 5 MB)' })
  @ApiEnvelopedResponse(UserProfileDto, {
    status: HttpStatus.CREATED,
    description: 'Profile',
    message: 'Photo updated',
  })
  setAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<UserProfileDto> {
    return this.lifecycle.setAvatar(user.userId, file);
  }

  @Post('phone/send-otp')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Code sent by SMS')
  @ApiOperation({ summary: 'Send a code to verify the phone number on your profile' })
  @ApiEnvelopedResponse(PhoneVerificationSentDto, {
    status: HttpStatus.OK,
    description: 'Code sent',
    message: 'Code sent by SMS',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'PHONE_ALREADY_VERIFIED')
  sendPhoneVerification(@CurrentUser() user: AuthUser): Promise<PhoneVerificationSentDto> {
    return this.lifecycle.sendPhoneVerification(user.userId);
  }

  @Post('phone/verify')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Phone verified')
  @ApiOperation({ summary: 'Verify your phone number with the SMS code' })
  @ApiEnvelopedResponse(UserProfileDto, {
    status: HttpStatus.OK,
    description: 'Profile',
    message: 'Phone verified',
  })
  verifyPhone(@CurrentUser() user: AuthUser, @Body() dto: VerifyPhoneDto): Promise<UserProfileDto> {
    return this.lifecycle.verifyPhone(user.userId, dto.otp);
  }

  @Post('deletion')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Account deletion scheduled')
  @ApiOperation({
    summary: 'Request account deletion',
    description:
      'Signs out every device. The account is anonymised after the grace period (30 days by default); signing in again before then cancels the request.',
  })
  @ApiEnvelopedResponse(DeletionStatusDto, {
    status: HttpStatus.OK,
    description: 'Scheduled',
    message: 'Account deletion scheduled',
  })
  requestDeletion(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestDeletionDto,
  ): Promise<DeletionStatusDto> {
    return this.lifecycle.requestDeletion(user.userId, dto.reason);
  }

  @Post('exports')
  @ResponseMessage('Data export requested')
  @ApiOperation({
    summary: 'Request a copy of your data (JSON)',
    description: 'Built in the background; you get a notification when it is ready.',
  })
  @ApiEnvelopedResponse(DataExportDto, {
    status: HttpStatus.CREATED,
    description: 'Export request',
    message: 'Data export requested',
  })
  requestExport(@CurrentUser() user: AuthUser): Promise<DataExportDto> {
    return this.lifecycle.requestExport(user.userId);
  }

  @Get('exports')
  @ResponseMessage('Data exports')
  @ApiOperation({ summary: 'Your data export requests, with download links when ready' })
  @ApiEnvelopedResponse(DataExportDto, {
    status: HttpStatus.OK,
    description: 'Exports',
    message: 'Data exports',
    isArray: true,
  })
  listExports(@CurrentUser() user: AuthUser): Promise<DataExportDto[]> {
    return this.lifecycle.listExports(user.userId);
  }
}
