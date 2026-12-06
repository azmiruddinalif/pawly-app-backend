import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { RequiresFeature } from '../subscriptions/requires-subscription.decorator';
import {
  AskSenseDto,
  SenseForecastDto,
  SenseHistoryQueryDto,
  SenseInsightsDto,
  SenseMessageDto,
  SenseReplyDto,
} from './dto/sense.dto';
import { SenseService } from './sense.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Sense')
@Controller()
export class SenseController {
  constructor(private readonly sense: SenseService) {}

  @Get('pets/:petId/sense/forecast')
  @RequiresFeature('sense')
  @ResponseMessage('Sense forecast retrieved')
  @ApiOperation({
    summary:
      'Pet Plus: the week ahead — due vaccines/medicines, routine load, weight trend, insights, seasonal tips',
    description: 'Rule-based and explainable. Not a diagnosis.',
  })
  @ApiEnvelopedResponse(SenseForecastDto, {
    status: HttpStatus.OK,
    description: 'Forecast',
    message: 'Sense forecast retrieved',
  })
  forecast(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<SenseForecastDto> {
    return this.sense.forecast(user.workspaceId, user.userId, petId);
  }

  @Get('pets/:petId/sense/insights')
  @RequiresFeature('sense')
  @ResponseMessage('Sense insights retrieved')
  @ApiOperation({
    summary: 'Pet Plus: unusual changes vs the pet’s own 14-day baseline (INFO / WATCH / VET)',
  })
  @ApiEnvelopedResponse(SenseInsightsDto, {
    status: HttpStatus.OK,
    description: 'Insights',
    message: 'Sense insights retrieved',
  })
  insights(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<SenseInsightsDto> {
    return this.sense.insights(user.workspaceId, user.userId, petId);
  }

  @Post('sense/chat')
  @RequiresFeature('senseChat')
  @ResponseMessage('Sense replied')
  @ApiOperation({
    summary: 'Pet Plus: Ask Sense',
    description:
      'Safety first: emergencies (poisoning, seizures, breathing trouble, injuries, bloat, urinary blockage, heatstroke) get an urgent "see a vet now" reply; medicine doses are never given. Up to 50 questions a day.',
  })
  @ApiEnvelopedResponse(SenseReplyDto, {
    status: HttpStatus.CREATED,
    description: 'Reply',
    message: 'Sense replied',
  })
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'SENSE_DAILY_LIMIT')
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskSenseDto): Promise<SenseReplyDto> {
    return this.sense.ask(user.workspaceId, user.userId, dto.message, dto.petId);
  }

  @Get('sense/chat')
  @RequiresFeature('senseChat')
  @ResponseMessage('Sense history retrieved')
  @ApiOperation({ summary: 'Ask Sense history, oldest first' })
  @ApiEnvelopedResponse(SenseMessageDto, {
    status: HttpStatus.OK,
    description: 'Messages',
    message: 'Sense history retrieved',
    isArray: true,
  })
  history(
    @CurrentUser() user: AuthUser,
    @Query() query: SenseHistoryQueryDto,
  ): Promise<SenseMessageDto[]> {
    return this.sense.history(user.userId, query);
  }

  @Delete('sense/chat')
  @RequiresFeature('senseChat')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Sense history cleared')
  @ApiOperation({ summary: 'Delete my Ask Sense history' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Cleared',
    message: 'Sense history cleared',
  })
  async clear(@CurrentUser() user: AuthUser): Promise<null> {
    await this.sense.clearHistory(user.userId);
    return null;
  }
}
