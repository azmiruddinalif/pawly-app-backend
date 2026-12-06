import { Language } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsUUID,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsIanaTimezone } from '../../../common/time/validators';
import {
  CountryField,
  DisplayNameField,
  EmailTransform,
  PasswordField,
  PhoneField,
  StateField,
  UsernameField,
} from '../../users/dto/user-fields';

export class EmailDto {
  /** @example "owner@example.com" */
  @EmailTransform
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class VerifyOtpDto extends EmailDto {
  /** 6-digit code sent by email @example "482913" */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit code' })
  otp!: string;
}

export class RegisterDto {
  /** Token returned by `POST /auth/register/verify-otp` (proves the email was verified) */
  @IsString()
  @IsNotEmpty()
  registrationToken!: string;

  /** @example "bruno_parent" */
  @UsernameField()
  username!: string;

  /** International format with country code @example "+8801712345678" */
  @PhoneField()
  phone!: string;

  /** At least 8 characters with a letter and a number @example "S3cret-pass" */
  @PasswordField()
  password!: string;

  /** @example "S3cret-pass" */
  @IsString()
  confirmPassword!: string;

  /** Token from the captcha widget. Optional only when the server runs with CAPTCHA_PROVIDER=none */
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  captchaToken?: string;

  /** Optional now; required later to use veterinary services @example "BD" */
  @IsOptional()
  @CountryField()
  country?: string;

  /** Optional now; required later to use veterinary services @example "Dhaka" */
  @IsOptional()
  @StateField()
  state?: string;

  /** @example "Alex" */
  @IsOptional()
  @DisplayNameField()
  displayName?: string;

  /** Device timezone; defaults to UTC @example "Asia/Dhaka" */
  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  /** App language @example "EN" */
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  /** Friend's referral code @example "BRUNO7K2" */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  referralCode?: string;
}

export class LoginDto {
  /** Email, username or phone number @example "owner@example.com" */
  @IsString()
  @Length(3, 254)
  identifier!: string;

  /** @example "S3cret-pass" */
  @IsString()
  @Length(1, 128)
  password!: string;
}

export class GoogleSignInDto {
  /** ID token from Google Sign-In on the client */
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  idToken!: string;

  /** Used only when this creates a new account @example "Asia/Dhaka" */
  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  /** Used only when this creates a new account @example "BD" */
  @IsOptional()
  @CountryField()
  country?: string;

  /** Used only when this creates a new account @example "Dhaka" */
  @IsOptional()
  @StateField()
  state?: string;
}

export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  refreshToken!: string;
}

export class ResetPasswordDto extends VerifyOtpDto {
  /** @example "N3w-secret-pass" */
  @PasswordField()
  newPassword!: string;

  /** @example "N3w-secret-pass" */
  @IsString()
  confirmPassword!: string;
}

export class PhoneDto {
  /** Bangladeshi numbers may be typed locally (01712345678) @example "+8801712345678" */
  @PhoneField()
  phone!: string;
}

export class PhoneSignInDto extends PhoneDto {
  /** 6-digit code sent by SMS @example "482913" */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit code' })
  otp!: string;

  /** Used only when this creates a new account @example "Asia/Dhaka" */
  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  /** Used only when this creates a new account @example "BN" */
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  /** Friend's referral code, used only when this creates a new account @example "BRUNO7K2" */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  referralCode?: string;
}

export class AppleSignInDto {
  /** identityToken from Sign in with Apple */
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  identityToken!: string;

  /** Apple only returns the name on the first sign-in; pass it through @example "Alex" */
  @IsOptional()
  @DisplayNameField()
  displayName?: string;

  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  @IsOptional()
  @CountryField()
  country?: string;

  @IsOptional()
  @StateField()
  state?: string;
}

export class SwitchHouseholdDto {
  /** A household you are a member of (see GET /households) */
  @IsUUID()
  workspaceId!: string;
}
