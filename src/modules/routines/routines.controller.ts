import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { CreateRoutineLogDto, RoutineLogDto, UpdateRoutineLogDto } from './dto/routine-log.dto';
import { CreateRoutineDto, RoutineDto, RoutineTypeDto, UpdateRoutineDto } from './dto/routine.dto';
import { RoutineLogsService } from './routine-logs.service';
import { RoutinesService } from './routines.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Routines')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('routines')
export class RoutinesController {
  constructor(private readonly routines: RoutinesService) {}

  @Get('types')
  @ResponseMessage('Routine types retrieved')
  @ApiOperation({
    summary: 'Routine types with label and default emoji (for the Add Routine picker)',
  })
  @ApiEnvelopedResponse(RoutineTypeDto, {
    status: HttpStatus.OK,
    description: 'Types',
    message: 'Routine types retrieved',
    isArray: true,
  })
  listTypes(): RoutineTypeDto[] {
    return this.routines.listTypes();
  }

  @Post()
  @ResponseMessage('Routine created')
  @ApiOperation({
    summary: 'Add a routine',
    description:
      'Times are local wall-clock times in the routine timezone (defaults to the user timezone). Reminders are sent `reminderMinutesBefore` each time, and a missed alert after the grace period.',
  })
  @ApiEnvelopedResponse(RoutineDto, {
    status: HttpStatus.CREATED,
    description: 'Created',
    message: 'Routine created',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'PET_NOT_FOUND')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateRoutineDto): Promise<RoutineDto> {
    return this.routines.create(user.workspaceId, user.userId, dto);
  }

  @Get()
  @ResponseMessage('Routines retrieved')
  @ApiOperation({ summary: 'List routines' })
  @ApiQuery({ name: 'petId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'includeInactive', required: false, type: Boolean })
  @ApiEnvelopedResponse(RoutineDto, {
    status: HttpStatus.OK,
    description: 'Routines',
    message: 'Routines retrieved',
    isArray: true,
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query('petId', new ParseUUIDPipe({ optional: true })) petId?: string,
    @Query('includeInactive', new ParseBoolPipe({ optional: true })) includeInactive?: boolean,
  ): Promise<RoutineDto[]> {
    return this.routines.list(user.workspaceId, { petId, includeInactive });
  }

  @Get(':routineId')
  @ResponseMessage('Routine retrieved')
  @ApiOperation({ summary: 'Get a routine' })
  @ApiEnvelopedResponse(RoutineDto, {
    status: HttpStatus.OK,
    description: 'Routine',
    message: 'Routine retrieved',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_NOT_FOUND')
  get(
    @CurrentUser() user: AuthUser,
    @Param('routineId', UUID) routineId: string,
  ): Promise<RoutineDto> {
    return this.routines.get(user.workspaceId, routineId);
  }

  @Patch(':routineId')
  @ResponseMessage('Routine updated')
  @ApiOperation({ summary: 'Update, pause or resume a routine' })
  @ApiEnvelopedResponse(RoutineDto, {
    status: HttpStatus.OK,
    description: 'Updated',
    message: 'Routine updated',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_NOT_FOUND')
  update(
    @CurrentUser() user: AuthUser,
    @Param('routineId', UUID) routineId: string,
    @Body() dto: UpdateRoutineDto,
  ): Promise<RoutineDto> {
    return this.routines.update(user.workspaceId, routineId, dto);
  }

  @Delete(':routineId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Routine deleted')
  @ApiOperation({ summary: 'Delete a routine (its past logs remain in the history)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Routine deleted',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_NOT_FOUND')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('routineId', UUID) routineId: string,
  ): Promise<void> {
    await this.routines.remove(user.workspaceId, routineId);
  }
}

@ApiTags('Routines')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('routine-logs')
export class RoutineLogsController {
  constructor(private readonly logs: RoutineLogsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Routine logged')
  @ApiOperation({
    summary: 'Mark a routine occurrence as done or skipped',
    description:
      'Use the `routineId` and `scheduledFor` of an entry from the dashboard or activity log. Logging the same occurrence again updates it.',
  })
  @ApiEnvelopedResponse(RoutineLogDto, {
    status: HttpStatus.OK,
    description: 'Log',
    message: 'Routine logged',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'NOT_A_SCHEDULED_OCCURRENCE or OCCURRENCE_TOO_FAR_AHEAD',
  )
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_NOT_FOUND')
  log(@CurrentUser() user: AuthUser, @Body() dto: CreateRoutineLogDto): Promise<RoutineLogDto> {
    return this.logs.log(user.workspaceId, user.userId, dto);
  }

  @Patch(':logId')
  @ResponseMessage('Log updated')
  @ApiOperation({ summary: 'Change the status or note of a log' })
  @ApiEnvelopedResponse(RoutineLogDto, {
    status: HttpStatus.OK,
    description: 'Log',
    message: 'Log updated',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_LOG_NOT_FOUND')
  update(
    @CurrentUser() user: AuthUser,
    @Param('logId', UUID) logId: string,
    @Body() dto: UpdateRoutineLogDto,
  ): Promise<RoutineLogDto> {
    return this.logs.update(user.workspaceId, logId, dto);
  }

  @Delete(':logId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Log removed')
  @ApiOperation({ summary: 'Undo a log (the occurrence becomes pending/missed again)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Log removed',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ROUTINE_LOG_NOT_FOUND')
  async remove(@CurrentUser() user: AuthUser, @Param('logId', UUID) logId: string): Promise<void> {
    await this.logs.remove(user.workspaceId, logId);
  }
}
