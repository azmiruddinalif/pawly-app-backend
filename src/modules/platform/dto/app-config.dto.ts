import { ApiProperty } from '@nestjs/swagger';
import { ClientApp, DevicePlatform } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';

const SEMVER = /^\d+\.\d+\.\d+$/;

export class AppConfigQueryDto {
  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  @IsOptional()
  @IsEnum(DevicePlatform)
  platform?: DevicePlatform;

  /** Installed app version @example "1.4.2" */
  @IsOptional()
  @Matches(SEMVER)
  version?: string;

  /** Stable install id, used for percentage rollouts before login */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  installId?: string;
}

export class VersionStatusDto {
  minVersion!: string | null;
  latestVersion!: string | null;
  /** The installed version is below the minimum: block the app until updated */
  forceUpdate!: boolean;
  /** A newer version exists */
  updateAvailable!: boolean;
  storeUrl!: string | null;
}

export class MaintenanceDto {
  enabled!: boolean;
  message!: string | null;
}

export class AppConfigDto {
  maintenance!: MaintenanceDto;
  version!: VersionStatusDto;
  /** Evaluated feature flags @example {"shop": true, "senseChat": false} */
  flags!: Record<string, boolean>;
  /** @example "+8809612345678" */
  supportPhone!: string | null;
  supportEmail!: string | null;
  serverTime!: Date;
}

export class FeatureFlagInputDto {
  /** @example "shop.cod" */
  @Matches(/^[a-zA-Z][a-zA-Z0-9_.-]{1,99}$/)
  key!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsBoolean()
  enabled!: boolean;

  /** Empty = every app */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsEnum(ClientApp, { each: true })
  apps?: ClientApp[];

  /** Percentage of users/installs (stable hash) @example 100 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  rolloutPercent?: number;
}

export class FeatureFlagDto {
  id!: string;
  key!: string;
  description!: string | null;
  enabled!: boolean;
  @ApiProperty({ enum: ClientApp, isArray: true })
  apps!: ClientApp[];
  rolloutPercent!: number;
  updatedAt!: Date;
}

export class VersionPolicyInputDto {
  @IsEnum(ClientApp)
  app!: ClientApp;

  @IsEnum(DevicePlatform)
  platform!: DevicePlatform;

  /** Force update below this @example "1.2.0" */
  @Matches(SEMVER)
  minVersion!: string;

  /** @example "1.4.0" */
  @Matches(SEMVER)
  latestVersion!: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  storeUrl?: string;
}

export class VersionPolicyDto {
  id!: string;
  @ApiProperty({ enum: ClientApp })
  app!: ClientApp;
  @ApiProperty({ enum: DevicePlatform })
  platform!: DevicePlatform;
  minVersion!: string;
  latestVersion!: string;
  storeUrl!: string | null;
  updatedAt!: Date;
}

export class SettingValueDto {
  /** Partial values are merged with the defaults @example {"enabled": true, "message": "Back at 2am"} */
  @IsObject()
  value!: Record<string, unknown>;
}

export class MaintenanceInputDto {
  @IsBoolean()
  enabled!: boolean;

  /** @example "Pawly is getting an upgrade. Back in 30 minutes." */
  @IsOptional()
  @Trim()
  @IsString()
  @Length(0, 300)
  message?: string;
}
