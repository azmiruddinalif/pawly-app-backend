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
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { RequiresFeature } from '../subscriptions/requires-subscription.decorator';
import { ActivityLogsService } from './activity-logs.service';
import {
  ActivityEntryDto,
  ActivityTypeDto,
  CreateActivityLogDto,
  JournalPageDto,
  JournalQueryDto,
  SyncActivityLogsDto,
  SyncResultDto,
  TodaySummaryDto,
  UpdateActivityLogDto,
  WeeklyPatternsDto,
} from './dto/activity-log.dto';

const UUID = new ParseUUIDPipe();

@ApiTags('Daily logs & journal')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller()
export class ActivityLogsController {
  constructor(private readonly logs: ActivityLogsService) {}

  @Public()
  @Get('activity-types')
  @ResponseMessage('Activity types retrieved')
  @ApiOperation({ summary: 'One-tap log types with emoji, Bangla label and default unit' })
  @ApiEnvelopedResponse(ActivityTypeDto, {
    status: HttpStatus.OK,
    description: 'Types',
    message: 'Activity types retrieved',
    isArray: true,
  })
  types(): ActivityTypeDto[] {
    return this.logs.listTypes();
  }

  @Post('pets/:petId/logs')
  @ResponseMessage('Logged')
  @ApiOperation({
    summary:
      'Quick log (meal, water, toilet, litter, sleep, play, walk, weight, medicine, grooming, water change…)',
    description:
      'Send `idempotencyKey` from offline clients: retries return the original log. A WEIGHT log also updates the pet weight history. With routineId + routineScheduledFor the routine occurrence is marked done too.',
  })
  @ApiEnvelopedResponse(ActivityEntryDto, {
    status: HttpStatus.CREATED,
    description: 'Log',
    message: 'Logged',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'Validation failed or invalid times')
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'Pet not found')
  create(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Body() dto: CreateActivityLogDto,
  ): Promise<ActivityEntryDto> {
    return this.logs.create(user.workspaceId, user.userId, petId, dto);
  }

  @Post('logs/sync')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logs synced')
  @ApiOperation({
    summary:
      'Upload the offline queue (up to 100 logs); each item reports created, duplicate or failed',
  })
  @ApiEnvelopedResponse(SyncResultDto, {
    status: HttpStatus.OK,
    description: 'Per-item results',
    message: 'Logs synced',
  })
  sync(@CurrentUser() user: AuthUser, @Body() dto: SyncActivityLogsDto): Promise<SyncResultDto> {
    return this.logs.sync(user.workspaceId, user.userId, dto.logs);
  }

  @Get('logs/today')
  @ResponseMessage('Today summary retrieved')
  @ApiOperation({
    summary:
      'Today card for every pet: meals, water, walk/sleep minutes, toilet breaks, routine progress',
  })
  @ApiEnvelopedResponse(TodaySummaryDto, {
    status: HttpStatus.OK,
    description: 'Today',
    message: 'Today summary retrieved',
  })
  today(@CurrentUser() user: AuthUser): Promise<TodaySummaryDto> {
    return this.logs.today(user.workspaceId, user.userId);
  }

  @Get('journal')
  @ResponseMessage('Journal retrieved')
  @ApiOperation({
    summary:
      'Journal timeline (quick logs + routine check-offs), newest first; page with `before=nextBefore`',
  })
  @ApiEnvelopedResponse(JournalPageDto, {
    status: HttpStatus.OK,
    description: 'Journal page',
    message: 'Journal retrieved',
  })
  journal(@CurrentUser() user: AuthUser, @Query() query: JournalQueryDto): Promise<JournalPageDto> {
    return this.logs.journal(user.workspaceId, query);
  }

  @Get('pets/:petId/patterns/weekly')
  @RequiresFeature('weeklyPatterns')
  @ResponseMessage('Weekly patterns retrieved')
  @ApiOperation({
    summary: 'Pet Plus: this week vs last week, usual meal/walk times and plain-language insights',
  })
  @ApiEnvelopedResponse(WeeklyPatternsDto, {
    status: HttpStatus.OK,
    description: 'Patterns',
    message: 'Weekly patterns retrieved',
  })
  patterns(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<WeeklyPatternsDto> {
    return this.logs.weeklyPatterns(user.workspaceId, user.userId, petId);
  }

  @Get('logs/:logId')
  @ResponseMessage('Log retrieved')
  @ApiOperation({ summary: 'One log' })
  @ApiEnvelopedResponse(ActivityEntryDto, {
    status: HttpStatus.OK,
    description: 'Log',
    message: 'Log retrieved',
  })
  get(
    @CurrentUser() user: AuthUser,
    @Param('logId', UUID) logId: string,
  ): Promise<ActivityEntryDto> {
    return this.logs.get(user.workspaceId, logId);
  }

  @Patch('logs/:logId')
  @ResponseMessage('Log updated')
  @ApiOperation({ summary: 'Edit a log (time, amount, note, photos)' })
  @ApiEnvelopedResponse(ActivityEntryDto, {
    status: HttpStatus.OK,
    description: 'Log',
    message: 'Log updated',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('logId', UUID) logId: string,
    @Body() dto: UpdateActivityLogDto,
  ): Promise<ActivityEntryDto> {
    return this.logs.update(user.workspaceId, user.userId, logId, dto);
  }

  @Delete('logs/:logId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Log deleted')
  @ApiOperation({ summary: 'Delete a log' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Log deleted',
  })
  async remove(@CurrentUser() user: AuthUser, @Param('logId', UUID) logId: string): Promise<null> {
    await this.logs.remove(user.workspaceId, logId);
    return null;
  }
}
