import { Language } from '@prisma/client';
import { IsEnum, IsLatitude, IsLongitude, IsOptional, IsString, Length } from 'class-validator';
import { IsIanaTimezone } from '../../../common/time/validators';
import {
  CountryField,
  DisplayNameField,
  PhoneField,
  StateField,
  UsernameField,
} from './user-fields';

export class UpdateProfileDto {
  /** @example "bruno_parent" */
  @IsOptional()
  @UsernameField()
  username?: string;

  /** Changing the number marks it unverified until POST /users/me/phone/verify @example "+8801712345678" */
  @IsOptional()
  @PhoneField()
  phone?: string;

  /** @example "Alex" */
  @IsOptional()
  @DisplayNameField()
  displayName?: string;

  /** English or Bangla @example "BN" */
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  /** Needed for veterinary services @example "BD" */
  @IsOptional()
  @CountryField()
  country?: string;

  /** Needed for veterinary services @example "Dhaka" */
  @IsOptional()
  @StateField()
  state?: string;

  /** @example "Dhaka" */
  @IsOptional()
  @IsString()
  @Length(1, 100)
  city?: string;

  /** @example "Dhanmondi" */
  @IsOptional()
  @IsString()
  @Length(1, 100)
  area?: string;

  /** Used for "vets near me" @example 23.7465 */
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  /** @example 90.3760 */
  @IsOptional()
  @IsLongitude()
  longitude?: number;

  /** @example "Asia/Dhaka" */
  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;
}
