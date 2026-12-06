import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import {
  ListNotificationsQueryDto,
  MarkedReadDto,
  NotificationDto,
  NotificationPageDto,
  NotificationSettingsDto,
  RegisterDeviceDto,
  UpdateNotificationSettingsDto,
  UnreadCountDto,
  UnregisterDeviceDto,
} from './dto/notification.dto';
import { NotificationsService } from './notifications.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Notifications')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ResponseMessage('Notifications retrieved')
  @ApiOperation({
    summary: 'List notifications (newest first)',
    description:
      'Inbox of reminders ⏰, missed routines 😿, vaccines 💉, appointments 🩺, bookings, orders, payments, Sense insights and more.',
  })
  @ApiEnvelopedResponse(NotificationPageDto, {
    status: HttpStatus.OK,
    description: 'Page of notifications',
    message: 'Notifications retrieved',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListNotificationsQueryDto,
  ): Promise<NotificationPageDto> {
    return this.notifications.list(user.userId, query);
  }

  @Get('unread-count')
  @ResponseMessage('Unread count retrieved')
  @ApiOperation({ summary: 'Unread notification count (for the bell badge)' })
  @ApiEnvelopedResponse(UnreadCountDto, {
    status: HttpStatus.OK,
    description: 'Count',
    message: 'Unread count retrieved',
  })
  async unreadCount(@CurrentUser() user: AuthUser): Promise<UnreadCountDto> {
    return { unreadCount: await this.notifications.unreadCount(user.userId) };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('All notifications marked as read')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ApiEnvelopedResponse(MarkedReadDto, {
    status: HttpStatus.OK,
    description: 'Number updated',
    message: 'All notifications marked as read',
  })
  markAllRead(@CurrentUser() user: AuthUser): Promise<MarkedReadDto> {
    return this.notifications.markAllRead(user.userId);
  }

  @Patch(':notificationId/read')
  @ResponseMessage('Notification marked as read')
  @ApiOperation({ summary: 'Mark one notification as read' })
  @ApiEnvelopedResponse(NotificationDto, {
    status: HttpStatus.OK,
    description: 'Notification',
    message: 'Notification marked as read',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'NOTIFICATION_NOT_FOUND')
  markRead(
    @CurrentUser() user: AuthUser,
    @Param('notificationId', UUID) notificationId: string,
  ): Promise<NotificationDto> {
    return this.notifications.markRead(user.userId, notificationId);
  }

  @Delete(':notificationId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Notification deleted')
  @ApiOperation({ summary: 'Delete a notification' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Notification deleted',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'NOTIFICATION_NOT_FOUND')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('notificationId', UUID) notificationId: string,
  ): Promise<void> {
    await this.notifications.remove(user.userId, notificationId);
  }

  @Get('settings')
  @ResponseMessage('Notification settings')
  @ApiOperation({ summary: 'Notification settings: channels, quiet hours, muted types' })
  @ApiEnvelopedResponse(NotificationSettingsDto, {
    status: HttpStatus.OK,
    description: 'Settings',
    message: 'Notification settings',
  })
  getSettings(@CurrentUser() user: AuthUser): Promise<NotificationSettingsDto> {
    return this.notifications.getSettings(user.userId);
  }

  @Patch('settings')
  @ResponseMessage('Notification settings updated')
  @ApiOperation({
    summary: 'Update notification settings',
    description:
      'Quiet hours hold back push notifications until they end (appointment, booking and payment messages still arrive). Language and timezone are changed on PATCH /users/me.',
  })
  @ApiEnvelopedResponse(NotificationSettingsDto, {
    status: HttpStatus.OK,
    description: 'Settings',
    message: 'Notification settings updated',
  })
  updateSettings(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNotificationSettingsDto,
  ): Promise<NotificationSettingsDto> {
    return this.notifications.updateSettings(user.userId, dto);
  }

  @Post('devices')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Device registered')
  @ApiOperation({ summary: 'Register this device for push notifications' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Registered',
    message: 'Device registered',
  })
  async registerDevice(
    @CurrentUser() user: AuthUser,
    @Body() dto: RegisterDeviceDto,
  ): Promise<void> {
    await this.notifications.registerDevice(user.userId, dto);
  }

  @Post('devices/unregister')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Device unregistered')
  @ApiOperation({ summary: 'Stop push notifications to this device (call on sign-out)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Unregistered',
    message: 'Device unregistered',
  })
  async unregisterDevice(
    @CurrentUser() user: AuthUser,
    @Body() dto: UnregisterDeviceDto,
  ): Promise<void> {
    await this.notifications.unregisterDevice(user.userId, dto.token);
  }
}
