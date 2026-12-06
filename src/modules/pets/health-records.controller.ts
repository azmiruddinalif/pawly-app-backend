import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { HealthRecordType } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import {
  CreateHealthRecordDto,
  HealthInfoDto,
  HealthRecordDto,
  SaveHealthInfoDto,
  UpdateHealthRecordDto,
} from './dto/health-record.dto';
import {
  AccessGrantDto,
  AccessLogDto,
  CreateAccessGrantDto,
  CreateWeightDto,
  PassportDto,
  TimelinePageDto,
  TimelineQueryDto,
  WeightHistoryDto,
} from './dto/health-v2.dto';
import { HealthRecordsService } from './health-records.service';
import { MedicalAccessService } from './medical-access.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Pet Health')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@ApiErrorResponse(HttpStatus.NOT_FOUND, 'PET_NOT_FOUND or HEALTH_RECORD_NOT_FOUND')
@Controller('pets/:petId')
export class HealthRecordsController {
  constructor(
    private readonly health: HealthRecordsService,
    private readonly access: MedicalAccessService,
  ) {}

  @Get('health-info')
  @ResponseMessage('Health info retrieved')
  @ApiOperation({
    summary: 'Get health info grouped by vaccines, injuries, diseases, allergies + note',
  })
  @ApiEnvelopedResponse(HealthInfoDto, {
    status: HttpStatus.OK,
    description: 'Health info',
    message: 'Health info retrieved',
  })
  getHealthInfo(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<HealthInfoDto> {
    return this.health.getHealthInfo(user.workspaceId, petId);
  }

  @Post('health-info')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Health info saved')
  @ApiOperation({
    summary: 'Save health info (screen 2)',
    description:
      'Adds the vaccines, injuries, diseases and allergies in one request and sets the note. All lists are optional. After saving, the app shows the "Add another pet" button.',
  })
  @ApiEnvelopedResponse(HealthInfoDto, {
    status: HttpStatus.OK,
    description: 'Full health info after saving',
    message: 'Health info saved',
  })
  saveHealthInfo(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Body() dto: SaveHealthInfoDto,
  ): Promise<HealthInfoDto> {
    return this.health.saveHealthInfo(user.workspaceId, user.userId, petId, dto);
  }

  @Get('health-records')
  @ResponseMessage('Health records retrieved')
  @ApiOperation({ summary: 'List health records, optionally by type' })
  @ApiQuery({ name: 'type', enum: HealthRecordType, required: false })
  @ApiEnvelopedResponse(HealthRecordDto, {
    status: HttpStatus.OK,
    description: 'Records',
    message: 'Health records retrieved',
    isArray: true,
  })
  list(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Query('type', new ParseEnumPipe(HealthRecordType, { optional: true })) type?: HealthRecordType,
  ): Promise<HealthRecordDto[]> {
    return this.health.list(user.workspaceId, petId, type);
  }

  @Post('health-records')
  @ResponseMessage('Health record added')
  @ApiOperation({ summary: 'Add one health record' })
  @ApiEnvelopedResponse(HealthRecordDto, {
    status: HttpStatus.CREATED,
    description: 'Created record',
    message: 'Health record added',
  })
  create(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Body() dto: CreateHealthRecordDto,
  ): Promise<HealthRecordDto> {
    return this.health.create(user.workspaceId, user.userId, petId, dto);
  }

  @Patch('health-records/:recordId')
  @ResponseMessage('Health record updated')
  @ApiOperation({ summary: 'Update a health record' })
  @ApiEnvelopedResponse(HealthRecordDto, {
    status: HttpStatus.OK,
    description: 'Updated record',
    message: 'Health record updated',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Param('recordId', UUID) recordId: string,
    @Body() dto: UpdateHealthRecordDto,
  ): Promise<HealthRecordDto> {
    return this.health.update(user.workspaceId, user.userId, petId, recordId, dto);
  }

  @Delete('health-records/:recordId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Health record deleted')
  @ApiOperation({ summary: 'Delete a health record' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Health record deleted',
  })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Param('recordId', UUID) recordId: string,
  ): Promise<void> {
    await this.health.remove(user.workspaceId, petId, recordId);
  }
  @Get('health-records/:recordId')
  @ResponseMessage('Health record retrieved')
  @ApiOperation({ summary: 'One health record with signed attachment URLs' })
  @ApiEnvelopedResponse(HealthRecordDto, {
    status: HttpStatus.OK,
    description: 'Record',
    message: 'Health record retrieved',
  })
  get(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Param('recordId', UUID) recordId: string,
  ): Promise<HealthRecordDto> {
    return this.health.get(user.workspaceId, petId, recordId);
  }

  @Get('health/timeline')
  @ResponseMessage('Health timeline retrieved')
  @ApiOperation({
    summary: 'Health timeline: records, weights, symptoms and consultations, newest first',
  })
  @ApiEnvelopedResponse(TimelinePageDto, {
    status: HttpStatus.OK,
    description: 'Timeline page',
    message: 'Health timeline retrieved',
  })
  timeline(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Query() query: TimelineQueryDto,
  ): Promise<TimelinePageDto> {
    return this.health.timeline(user.workspaceId, petId, query);
  }

  @Get('weights')
  @ResponseMessage('Weight history retrieved')
  @ApiOperation({ summary: 'Weight history (for the weight chart)' })
  @ApiEnvelopedResponse(WeightHistoryDto, {
    status: HttpStatus.OK,
    description: 'Weights',
    message: 'Weight history retrieved',
  })
  weights(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<WeightHistoryDto> {
    return this.health.weights(user.workspaceId, petId);
  }

  @Post('weights')
  @ResponseMessage('Weight added')
  @ApiOperation({ summary: 'Add a weight measurement (updates the pet profile weight)' })
  @ApiEnvelopedResponse(WeightHistoryDto, {
    status: HttpStatus.CREATED,
    description: 'Weights',
    message: 'Weight added',
  })
  addWeight(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Body() dto: CreateWeightDto,
  ): Promise<WeightHistoryDto> {
    return this.health.addWeight(user.workspaceId, petId, dto);
  }

  @Delete('weights/:entryId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Weight deleted')
  @ApiOperation({ summary: 'Delete a weight measurement' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Weight deleted',
  })
  async removeWeight(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Param('entryId', UUID) entryId: string,
  ): Promise<null> {
    await this.health.removeWeight(user.workspaceId, petId, entryId);
    return null;
  }

  @Get('passport')
  @ResponseMessage('Pet passport retrieved')
  @ApiOperation({
    summary: 'Digital pet passport: identity, vaccines, allergies, conditions, current medication',
  })
  @ApiEnvelopedResponse(PassportDto, {
    status: HttpStatus.OK,
    description: 'Passport',
    message: 'Pet passport retrieved',
  })
  passport(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<PassportDto> {
    return this.health.passport(user.workspaceId, user.userId, petId);
  }

  @Get('passport.pdf')
  @ApiOperation({
    summary: 'Download the pet passport as a PDF (to share with a vet or for travel)',
  })
  @ApiProduces('application/pdf')
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'PDF file',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  async passportPdf(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<StreamableFile> {
    const { fileName, content } = await this.health.passportPdf(
      user.workspaceId,
      user.userId,
      petId,
    );
    return new StreamableFile(content, {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
      length: content.length,
    });
  }

  @Get('access-grants')
  @ResponseMessage('Access grants retrieved')
  @ApiOperation({ summary: 'Vets and clinics that can see this pet’s medical records' })
  @ApiEnvelopedResponse(AccessGrantDto, {
    status: HttpStatus.OK,
    description: 'Grants',
    message: 'Access grants retrieved',
    isArray: true,
  })
  grants(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<AccessGrantDto[]> {
    return this.access.listGrants(user.workspaceId, petId);
  }

  @Post('access-grants')
  @ResponseMessage('Records shared')
  @ApiOperation({
    summary: 'Share medical records with a vet or clinic for a number of days (consent)',
  })
  @ApiEnvelopedResponse(AccessGrantDto, {
    status: HttpStatus.CREATED,
    description: 'Grant',
    message: 'Records shared',
  })
  grant(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Body() dto: CreateAccessGrantDto,
  ): Promise<AccessGrantDto> {
    return this.access.grant(user.workspaceId, user.userId, petId, dto);
  }

  @Delete('access-grants/:grantId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Access revoked')
  @ApiOperation({ summary: 'Stop sharing records with a vet or clinic' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Revoked',
    message: 'Access revoked',
  })
  async revokeGrant(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
    @Param('grantId', UUID) grantId: string,
  ): Promise<null> {
    await this.access.revoke(user.workspaceId, user.userId, petId, grantId);
    return null;
  }

  @Get('access-logs')
  @ResponseMessage('Access log retrieved')
  @ApiOperation({ summary: 'Who viewed this pet’s medical records, and when' })
  @ApiEnvelopedResponse(AccessLogDto, {
    status: HttpStatus.OK,
    description: 'Access log',
    message: 'Access log retrieved',
    isArray: true,
  })
  accessLogs(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<AccessLogDto[]> {
    return this.access.accessLogs(user.workspaceId, petId);
  }
}
