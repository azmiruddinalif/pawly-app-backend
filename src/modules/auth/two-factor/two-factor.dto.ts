import { IsOptional, IsString, Matches, ValidateIf } from 'class-validator';

export class TwoFactorStatusDto {
  /** An authenticator app is set up */
  enabled!: boolean;
  /** Staff accounts must use two-step verification for admin tools */
  required!: boolean;
  /** This session passed two-step verification within the last 12 hours */
  verified!: boolean;
  /** Unused backup codes */
  backupCodesLeft!: number;
  /** Set while too many wrong codes lock verification */
  lockedUntil!: Date | null;
  /** A sign-in code can be emailed instead (`POST /auth/2fa/email`): the account has an email */
  emailCodeAvailable!: boolean;
}

export class TwoFactorEmailSentDto {
  /** Where the code went @example "ops@pawly.app" */
  email!: string;
  /** The code stops working after this many seconds @example 600 */
  expiresInSeconds!: number;
  /** Another code can be asked for after this many seconds @example 60 */
  resendAvailableInSeconds!: number;
}

export class TwoFactorSetupDto {
  /** Base32 secret to type into the app when the QR code can't be scanned @example "JBSWY3DPEHPK3PXP" */
  secret!: string;
  /** Link to show as a QR code @example "otpauth://totp/Pawly%20Admin:ops%40pawly.app?secret=…" */
  otpauthUrl!: string;
}

export class TwoFactorCodeDto {
  /** 6-digit code from the authenticator app @example "492039" */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be the 6-digit code from your authenticator app' })
  code!: string;
}

export class TwoFactorVerifyDto {
  /** 6-digit code from the authenticator app (or send backupCode) @example "492039" */
  @ValidateIf(
    (dto: TwoFactorVerifyDto) => dto.backupCode === undefined && dto.emailCode === undefined,
  )
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be the 6-digit code from your authenticator app' })
  code?: string;

  /** One of the one-time backup codes @example "ABCD-2345" */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/, { message: 'backupCode looks like ABCD-2345' })
  backupCode?: string;

  /** 6-digit code from the sign-in email (`POST /auth/2fa/email`) @example "381920" */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'emailCode must be the 6-digit code from the email' })
  emailCode?: string;
}

export class TwoFactorVerifiedDto {
  /** New access token for this session; keep the current refresh token */
  accessToken!: string;
  /** @example "Bearer" */
  tokenType!: string;
  /** Access token lifetime in seconds @example 900 */
  expiresIn!: number;
  /** Unused backup codes after this sign-in */
  backupCodesLeft!: number;
}

export class TwoFactorEnabledDto extends TwoFactorVerifiedDto {
  /** Ten one-time codes, shown once: ask the admin to save them @example ["ABCD-2345"] */
  backupCodes!: string[];
}

export class TwoFactorBackupCodesDto {
  /** Ten new one-time codes; the old ones stop working @example ["ABCD-2345"] */
  backupCodes!: string[];
}
