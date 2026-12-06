import { ClientApp, DevicePlatform, Language, NotificationType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';
import { LOCAL_TIME_PATTERN } from '../../../common/time/local-date';
import { PageMetaDto, PaginationQueryDto } from '../../../common/dto/pagination.dto';

export class ListNotificationsQueryDto extends PaginationQueryDto {
  /** Only unread notifications */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  unreadOnly?: boolean;
}

export class NotificationDto {
  id!: string;
  type!: NotificationType;
  /** @example "Time for Morning walk 🦮" */
  title!: string;
  /** @example "Bruno's Morning walk is scheduled for 08:00." */
  body!: string;
  /** @example "⏰" */
  emoji!: string | null;
  /** Deep-link context, e.g. { petId, routineId, scheduledFor } */
  data!: Record<string, unknown> | null;
  isRead!: boolean;
  readAt!: Date | null;
  createdAt!: Date;
}

export class NotificationPageDto {
  items!: NotificationDto[];
  meta!: PageMetaDto;
  unreadCount!: number;
}

export class UnreadCountDto {
  /** @example 3 */
  unreadCount!: number;
}

export class MarkedReadDto {
  /** @example 3 */
  updated!: number;
}

export class RegisterDeviceDto {
  /** Expo push token, e.g. ExponentPushToken[xxxxxxxx] */
  @IsString()
  @Length(10, 512)
  token!: string;

  @IsEnum(DevicePlatform)
  platform!: DevicePlatform;

  /** Which Pawly app registered the token @default CONSUMER */
  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;
}

export class NotificationSettingsDto {
  pushEnabled!: boolean;
  smsEnabled!: boolean;
  emailEnabled!: boolean;
  /** Local "HH:mm"; push is held until quiet hours end @example "22:00" */
  quietHoursStart!: string | null;
  /** @example "07:00" */
  quietHoursEnd!: string | null;
  /** Notification types the user turned off */
  mutedTypes!: NotificationType[];
  language!: Language;
  timezone!: string;
}

export class UpdateNotificationSettingsDto {
  @IsOptional()
  @IsBoolean()
  pushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  smsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  emailEnabled?: boolean;

  /** "HH:mm" or null to turn quiet hours off */
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @Matches(LOCAL_TIME_PATTERN, { message: 'quietHoursStart must be HH:mm' })
  quietHoursStart?: string | null;

  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @Matches(LOCAL_TIME_PATTERN, { message: 'quietHoursEnd must be HH:mm' })
  quietHoursEnd?: string | null;

  @IsOptional()
  @IsArray()
  @IsEnum(NotificationType, { each: true })
  mutedTypes?: NotificationType[];
}

export class UnregisterDeviceDto {
  @IsString()
  @Length(10, 512)
  token!: string;
}
