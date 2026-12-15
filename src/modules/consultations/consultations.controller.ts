import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { HealthRecordDto } from '../pets/dto/health-record.dto';
import { ConsultationsService } from './consultations.service';
import {
  ConsultationDto,
  ConsultMessageDto,
  CreatePrescriptionDto,
  EndConsultationDto,
  MessageQueryDto,
  PrescriptionDto,
  SendMessageDto,
} from './dto/consultation.dto';

const UUID = new ParseUUIDPipe();

@ApiTags('Consultations')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller()
export class ConsultationsController {
  constructor(private readonly consultations: ConsultationsService) {}

  @Get('bookings/:bookingId/consultation')
  @ResponseMessage('Consultation retrieved')
  @ApiOperation({ summary: 'Consultation for a paid booking (parent, household member or vet)' })
  @ApiEnvelopedResponse(ConsultationDto, {
    status: HttpStatus.OK,
    description: 'Consultation',
    message: 'Consultation retrieved',
  })
  byBooking(
    @CurrentUser() user: AuthUser,
    @Param('bookingId', UUID) bookingId: string,
  ): Promise<ConsultationDto> {
    return this.consultations.getByBooking(user.userId, bookingId);
  }

  @Get('consultations/:consultationId')
  @ResponseMessage('Consultation retrieved')
  @ApiEnvelopedResponse(ConsultationDto, {
    status: HttpStatus.OK,
    description: 'Consultation',
    message: 'Consultation retrieved',
  })
  @ApiOperation({ summary: 'Consultation details' })
  get(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
  ): Promise<ConsultationDto> {
    return this.consultations.get(user.userId, id);
  }

  @Post('consultations/:consultationId/join')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Joined')
  @ApiOperation({
    summary:
      'Enter the consult room (parent → WAITING, vet is notified). Socket `join` does the same.',
  })
  @ApiEnvelopedResponse(ConsultationDto, {
    status: HttpStatus.OK,
    description: 'Consultation',
    message: 'Joined',
  })
  join(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
  ): Promise<ConsultationDto> {
    return this.consultations.join(user.userId, id);
  }

  @Get('consultations/:consultationId/messages')
  @ResponseMessage('Messages retrieved')
  @ApiOperation({ summary: 'Chat history, oldest first (use `before` to page back)' })
  @ApiEnvelopedResponse(ConsultMessageDto, {
    status: HttpStatus.OK,
    description: 'Messages',
    message: 'Messages retrieved',
    isArray: true,
  })
  messages(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
    @Query() query: MessageQueryDto,
  ): Promise<ConsultMessageDto[]> {
    return this.consultations.messages(user.userId, id, query);
  }

  @Post('consultations/:consultationId/messages')
  @ResponseMessage('Message sent')
  @ApiOperation({
    summary:
      'Send a message (REST fallback for the socket `message` event). Idempotent on clientMessageId.',
  })
  @ApiEnvelopedResponse(ConsultMessageDto, {
    status: HttpStatus.CREATED,
    description: 'Message',
    message: 'Message sent',
  })
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'CHAT_CLOSED')
  send(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
    @Body() dto: SendMessageDto,
  ): Promise<ConsultMessageDto> {
    return this.consultations.send(user.userId, id, dto);
  }

  @Post('consultations/:consultationId/read')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Marked as read')
  @ApiOperation({ summary: 'Mark consultation messages as read' })
  async read(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
  ): Promise<{ marked: number }> {
    return { marked: await this.consultations.markRead(user.userId, id) };
  }

  @Post('consultations/:consultationId/start')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Consultation started')
  @ApiOperation({ summary: 'Vet starts the consult (LIVE; booking IN_PROGRESS)' })
  @ApiEnvelopedResponse(ConsultationDto, {
    status: HttpStatus.OK,
    description: 'Consultation',
    message: 'Consultation started',
  })
  start(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
  ): Promise<ConsultationDto> {
    return this.consultations.start(user.userId, id);
  }

  @Post('consultations/:consultationId/end')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Consultation ended')
  @ApiOperation({
    summary:
      'Vet ends the consult with a summary; saves a VISIT record and schedules the follow-up reminder',
  })
  @ApiEnvelopedResponse(ConsultationDto, {
    status: HttpStatus.OK,
    description: 'Consultation',
    message: 'Consultation ended',
  })
  end(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
    @Body() dto: EndConsultationDto,
  ): Promise<ConsultationDto> {
    return this.consultations.end(user.userId, id, dto);
  }

  @Post('consultations/:consultationId/prescriptions')
  @ResponseMessage('Prescription issued')
  @ApiOperation({
    summary:
      'Vet issues a prescription; a PDF is generated and medications are added to the health record',
  })
  @ApiEnvelopedResponse(PrescriptionDto, {
    status: HttpStatus.CREATED,
    description: 'Prescription',
    message: 'Prescription issued',
  })
  prescribe(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
    @Body() dto: CreatePrescriptionDto,
  ): Promise<PrescriptionDto> {
    return this.consultations.prescribe(user.userId, id, dto);
  }

  @Get('consultations/:consultationId/pet-records')
  @ResponseMessage('Health records retrieved')
  @ApiOperation({
    summary:
      "Vet views the pet's health records (requires the parent's consent grant; access is logged)",
  })
  @ApiEnvelopedResponse(HealthRecordDto, {
    status: HttpStatus.OK,
    description: 'Health records',
    message: 'Health records retrieved',
    isArray: true,
  })
  petRecords(
    @CurrentUser() user: AuthUser,
    @Param('consultationId', UUID) id: string,
  ): Promise<HealthRecordDto[]> {
    return this.consultations.petRecords(user.userId, id);
  }

  @Get('pets/:petId/prescriptions')
  @ResponseMessage('Prescriptions retrieved')
  @ApiEnvelopedResponse(PrescriptionDto, {
    status: HttpStatus.OK,
    description: 'Prescriptions',
    message: 'Prescriptions retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: "A pet's prescriptions" })
  petPrescriptions(
    @CurrentUser() user: AuthUser,
    @Param('petId', UUID) petId: string,
  ): Promise<PrescriptionDto[]> {
    return this.consultations.prescriptionsForPet(user.userId, user.workspaceId, petId);
  }
}
