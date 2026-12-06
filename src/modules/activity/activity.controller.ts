import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { ActivityService } from './activity.service';
import {
  ActivityCalendarDto,
  ActivityLogDto,
  CalendarQueryDto,
  DashboardDto,
  DayQueryDto,
} from './dto/activity.dto';

@ApiTags('Dashboard')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller()
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get('dashboard')
  @ResponseMessage('Dashboard retrieved')
  @ApiOperation({
    summary: 'Home page',
    description:
      'Everything the home screen needs for one date (default today): pets, trial status, the day\'s routines with status, a summary and the unread notification count. `hasRoutines: false` means highlight the "Add routine" button.',
  })
  @ApiEnvelopedResponse(DashboardDto, {
    status: HttpStatus.OK,
    description: 'Dashboard',
    message: 'Dashboard retrieved',
  })
  dashboard(@CurrentUser() user: AuthUser, @Query() query: DayQueryDto): Promise<DashboardDto> {
    return this.activity.dashboard(user.workspaceId, user.userId, query);
  }

  @Get('activity-log')
  @ResponseMessage('Activity log retrieved')
  @ApiOperation({
    summary: 'Daily log drawer',
    description:
      'Time-ordered log of one day (default today) with an emoji per entry: ✅ done, ⏭️ skipped, 😿 missed, ⏰ due now, 🕒 upcoming.',
  })
  @ApiEnvelopedResponse(ActivityLogDto, {
    status: HttpStatus.OK,
    description: 'Activity log',
    message: 'Activity log retrieved',
  })
  dailyLog(@CurrentUser() user: AuthUser, @Query() query: DayQueryDto): Promise<ActivityLogDto> {
    return this.activity.dailyLog(user.workspaceId, user.userId, query);
  }

  @Get('activity-log/calendar')
  @ResponseMessage('Activity calendar retrieved')
  @ApiOperation({
    summary: 'Per-day summary for a date strip or calendar',
    description:
      'Counts and a day emoji (🌟 all done, 😿 missed, 👍 progress, 🕒 nothing yet) for up to 62 days.',
  })
  @ApiEnvelopedResponse(ActivityCalendarDto, {
    status: HttpStatus.OK,
    description: 'Calendar',
    message: 'Activity calendar retrieved',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'INVALID_DATE_RANGE')
  calendar(
    @CurrentUser() user: AuthUser,
    @Query() query: CalendarQueryDto,
  ): Promise<ActivityCalendarDto> {
    return this.activity.calendar(user.workspaceId, user.userId, query);
  }
}
