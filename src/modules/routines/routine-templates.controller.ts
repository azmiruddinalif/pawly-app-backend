import { Body, Controller, Get, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { RoutineDto } from './dto/routine.dto';
import {
  ApplyRoutineTemplatesDto,
  RoutineTemplateDto,
  RoutineTemplateQueryDto,
} from './dto/routine-template.dto';
import { RoutineTemplatesService } from './routine-templates.service';

@ApiTags('Routines')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('routine-templates')
export class RoutineTemplatesController {
  constructor(private readonly templates: RoutineTemplatesService) {}

  @Get()
  @ResponseMessage('Routine templates retrieved')
  @ApiOperation({ summary: 'Suggested starter routines for a pet (by species and age)' })
  @ApiEnvelopedResponse(RoutineTemplateDto, {
    status: HttpStatus.OK,
    description: 'Templates',
    message: 'Routine templates retrieved',
    isArray: true,
  })
  suggest(
    @CurrentUser() user: AuthUser,
    @Query() query: RoutineTemplateQueryDto,
  ): Promise<RoutineTemplateDto[]> {
    return this.templates.suggest(user.workspaceId, user.userId, query.petId);
  }

  @Post('apply')
  @ResponseMessage('Routines created from templates')
  @ApiOperation({
    summary:
      'Create routines from templates (all suggestions when templateIds is omitted); already-added ones are skipped',
  })
  @ApiEnvelopedResponse(RoutineDto, {
    status: HttpStatus.CREATED,
    description: 'Created routines',
    message: 'Routines created from templates',
    isArray: true,
  })
  apply(
    @CurrentUser() user: AuthUser,
    @Body() dto: ApplyRoutineTemplatesDto,
  ): Promise<RoutineDto[]> {
    return this.templates.apply(user.workspaceId, user.userId, dto);
  }
}
