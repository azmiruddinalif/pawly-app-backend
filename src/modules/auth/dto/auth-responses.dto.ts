import { UserProfileDto } from '../../users/dto/user-profile.dto';

export class OtpSentDto {
  /** @example "owner@example.com" */
  email!: string;
  /** Seconds until the code expires @example 600 */
  expiresInSeconds!: number;
  /** Seconds before another code can be requested @example 60 */
  resendAvailableInSeconds!: number;
}

export class RegistrationTokenDto {
  /** Pass to `POST /auth/register` */
  registrationToken!: string;
  /** @example 1800 */
  expiresInSeconds!: number;
}

export class AuthTokensDto {
  /** Short-lived JWT; send as `Authorization: Bearer <token>` */
  accessToken!: string;
  /** Opaque token for `POST /auth/refresh`; rotated on every use */
  refreshToken!: string;
  /** @example "Bearer" */
  tokenType!: string;
  /** Access token lifetime in seconds @example 900 */
  expiresIn!: number;
}

export class AuthResultDto extends AuthTokensDto {
  user!: UserProfileDto;
  /** True when this request created the account (e.g. first Google sign-in) */
  isNewUser!: boolean;
}

export class PhoneOtpSentDto {
  /** @example "+8801712345678" */
  phone!: string;
  /** True when the number already has an account (the app can show "Welcome back") */
  isRegistered!: boolean;
  /** @example 600 */
  expiresInSeconds!: number;
  /** @example 60 */
  resendAvailableInSeconds!: number;
}

export class SessionDto {
  id!: string;
  /** @example "Pixel 8" */
  deviceName!: string | null;
  userAgent!: string | null;
  ipAddress!: string | null;
  createdAt!: Date;
  expiresAt!: Date;
  /** The session that made this request */
  isCurrent!: boolean;
}
