import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClinicRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { BookingDto, BookingQueryDto } from '../bookings/dto/booking.dto';
import { BookingsService } from '../bookings/bookings.service';
import {
  InvoiceDto,
  SubscriberStatusDto,
  SubscriptionCheckoutDto,
  SubscriptionCheckoutResultDto,
} from '../subscriptions/dto/billing.dto';
import { SubscriptionBillingService } from '../subscriptions/subscription-billing.service';
import { ChamberInputDto, UpdateChamberDto, VetChamberDto } from '../vets/dto/vet.dto';
import { ClinicsService } from './clinics.service';
import {
  AddClinicMemberDto,
  AdminClinicQueryDto,
  ApplyClinicDto,
  ClinicDetailDto,
  ClinicDto,
  ClinicMemberDto,
  ClinicReviewDecisionDto,
  UpdateClinicDto,
  UpdateClinicMemberDto,
} from './dto/clinic.dto';

const UUID = new ParseUUIDPipe();
const ADMIN = [ClinicRole.CLINIC_ADMIN];

@ApiTags('Clinics')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('clinics')
export class ClinicsController {
  constructor(
    private readonly clinics: ClinicsService,
    private readonly bookingsService: BookingsService,
    private readonly billing: SubscriptionBillingService,
  ) {}

  @Post()
  @ResponseMessage('Clinic application submitted')
  @ApiOperation({
    summary: 'Register a clinic (you become its admin); Pawly verifies the trade licence',
  })
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.CREATED,
    description: 'Clinic',
    message: 'Clinic application submitted',
  })
  apply(@CurrentUser() user: AuthUser, @Body() dto: ApplyClinicDto): Promise<ClinicDetailDto> {
    return this.clinics.apply(user.userId, dto);
  }

  @Get('mine')
  @ResponseMessage('Clinics retrieved')
  @ApiOperation({ summary: 'Clinics you belong to, with your role' })
  @ApiEnvelopedResponse(ClinicDto, {
    status: HttpStatus.OK,
    description: 'Clinics',
    message: 'Clinics retrieved',
    isArray: true,
  })
  mine(@CurrentUser() user: AuthUser): Promise<ClinicDto[]> {
    return this.clinics.mine(user.userId);
  }

  @Get(':clinicId')
  @ResponseMessage('Clinic retrieved')
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.OK,
    description: 'Clinic',
    message: 'Clinic retrieved',
  })
  @ApiOperation({ summary: 'Clinic details' })
  get(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
  ): Promise<ClinicDetailDto> {
    return this.clinics.detail(user.userId, id);
  }

  @Patch(':clinicId')
  @ResponseMessage('Clinic updated')
  @ApiOperation({
    summary: 'Update details (clinic admin). Changing the trade licence re-submits for review.',
  })
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.OK,
    description: 'Clinic',
    message: 'Clinic updated',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Body() dto: UpdateClinicDto,
  ): Promise<ClinicDetailDto> {
    return this.clinics.update(user.userId, id, dto);
  }

  // Members

  @Get(':clinicId/members')
  @ResponseMessage('Members retrieved')
  @ApiEnvelopedResponse(ClinicMemberDto, {
    status: HttpStatus.OK,
    description: 'Members',
    message: 'Members retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List clinic members' })
  async members(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
  ): Promise<ClinicMemberDto[]> {
    await this.clinics.requireRole(user.userId, id);
    return this.clinics.members(id);
  }

  @Post(':clinicId/members')
  @ResponseMessage('Member added')
  @ApiOperation({
    summary: 'Add a vet, receptionist or admin by phone/email (seat limits from the clinic plan)',
  })
  @ApiEnvelopedResponse(ClinicMemberDto, {
    status: HttpStatus.CREATED,
    description: 'Members',
    message: 'Member added',
    isArray: true,
  })
  addMember(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Body() dto: AddClinicMemberDto,
  ): Promise<ClinicMemberDto[]> {
    return this.clinics.addMember(user.userId, id, dto);
  }

  @Patch(':clinicId/members/:userId')
  @ResponseMessage('Member updated')
  @ApiEnvelopedResponse(ClinicMemberDto, {
    status: HttpStatus.OK,
    description: 'Members',
    message: 'Member updated',
    isArray: true,
  })
  @ApiOperation({ summary: "Change a member's role" })
  updateMember(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Param('userId', UUID) memberId: string,
    @Body() dto: UpdateClinicMemberDto,
  ): Promise<ClinicMemberDto[]> {
    return this.clinics.updateMember(user.userId, id, memberId, dto.role);
  }

  @Delete(':clinicId/members/:userId')
  @ResponseMessage('Member removed')
  @ApiOperation({ summary: 'Remove a member (admin) or leave the clinic (yourself)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Member removed',
  })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Param('userId', UUID) memberId: string,
  ): Promise<null> {
    await this.clinics.removeMember(user.userId, id, memberId);
    return null;
  }

  // Chambers

  @Post(':clinicId/chambers')
  @ResponseMessage('Location added')
  @ApiOperation({
    summary: 'Add a clinic location; member vets can then set CLINIC_VISIT availability there',
  })
  @ApiEnvelopedResponse(VetChamberDto, {
    status: HttpStatus.CREATED,
    description: 'Location',
    message: 'Location added',
  })
  createChamber(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Body() dto: ChamberInputDto,
  ): Promise<VetChamberDto> {
    return this.clinics.createChamber(user.userId, id, dto);
  }

  @Patch(':clinicId/chambers/:chamberId')
  @ResponseMessage('Location updated')
  @ApiEnvelopedResponse(VetChamberDto, {
    status: HttpStatus.OK,
    description: 'Location',
    message: 'Location updated',
  })
  @ApiOperation({ summary: 'Update a clinic chamber' })
  updateChamber(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Param('chamberId', UUID) chamberId: string,
    @Body() dto: UpdateChamberDto,
  ): Promise<VetChamberDto> {
    return this.clinics.updateChamber(user.userId, id, chamberId, dto);
  }

  @Delete(':clinicId/chambers/:chamberId')
  @ResponseMessage('Location removed')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Location removed',
  })
  @ApiOperation({ summary: 'Remove a clinic chamber' })
  async removeChamber(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Param('chamberId', UUID) chamberId: string,
  ): Promise<null> {
    await this.clinics.removeChamber(user.userId, id, chamberId);
    return null;
  }

  // Calendar, money, plan

  @Get(':clinicId/bookings')
  @ResponseMessage('Bookings retrieved')
  @ApiOperation({ summary: 'Clinic calendar: bookings at clinic locations (any member)' })
  @ApiEnvelopedResponse(BookingDto, {
    status: HttpStatus.OK,
    description: 'Bookings',
    message: 'Bookings retrieved',
    isArray: true,
  })
  async bookings(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Query() query: BookingQueryDto,
  ): Promise<BookingDto[]> {
    await this.clinics.requireRole(user.userId, id);
    return this.bookingsService.listForClinic(id, query);
  }

  @Get(':clinicId/subscription')
  @ResponseMessage('Clinic plan retrieved')
  @ApiEnvelopedResponse(SubscriberStatusDto, {
    status: HttpStatus.OK,
    description: 'Plan',
    message: 'Clinic plan retrieved',
  })
  @ApiOperation({ summary: "The clinic's subscription" })
  async subscription(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
  ): Promise<SubscriberStatusDto> {
    await this.clinics.requireRole(user.userId, id);
    return this.billing.status({ clinicId: id });
  }

  @Post(':clinicId/subscription/checkout')
  @ResponseMessage('Checkout started')
  @ApiOperation({ summary: 'Pay for a clinic plan (GET /subscriptions/plans?audience=CLINIC)' })
  @ApiEnvelopedResponse(SubscriptionCheckoutResultDto, {
    status: HttpStatus.CREATED,
    description: 'Checkout',
    message: 'Checkout started',
  })
  async checkout(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Body() dto: SubscriptionCheckoutDto,
  ): Promise<SubscriptionCheckoutResultDto> {
    await this.clinics.requireRole(user.userId, id, ADMIN);
    await this.clinics.requireApproved(id);
    return this.billing.checkout({ clinicId: id }, user.userId, dto);
  }

  @Post(':clinicId/subscription/cancel')
  @ResponseMessage('Plan will end at the period end')
  @ApiEnvelopedResponse(SubscriberStatusDto, {
    status: HttpStatus.CREATED,
    description: 'Plan',
    message: 'Plan will end at the period end',
  })
  @ApiOperation({ summary: "Cancel the clinic's subscription" })
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
  ): Promise<SubscriberStatusDto> {
    await this.clinics.requireRole(user.userId, id, ADMIN);
    return this.billing.cancel({ clinicId: id }, user.userId);
  }

  @Get(':clinicId/subscription/invoices')
  @ResponseMessage('Invoices retrieved')
  @ApiEnvelopedResponse(InvoiceDto, {
    status: HttpStatus.OK,
    description: 'Invoices',
    message: 'Invoices retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: "The clinic's subscription invoices" })
  async invoices(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
  ): Promise<InvoiceDto[]> {
    await this.clinics.requireRole(user.userId, id, ADMIN);
    return this.billing.invoices({ clinicId: id });
  }
}

@ApiTags('Admin · Clinics')
@ApiBearerAuth()
@UseInterceptors(AuditedInterceptor)
@Controller('admin/clinics')
export class ClinicsAdminController {
  constructor(private readonly clinics: ClinicsService) {}

  @Get()
  @RequirePermissions('clinics:read')
  @ResponseMessage('Clinics retrieved')
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.OK,
    description: 'Clinics',
    message: 'Clinics retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List clinics' })
  list(@Query() query: AdminClinicQueryDto): Promise<ClinicDetailDto[]> {
    return this.clinics.adminList(query);
  }

  @Get(':clinicId')
  @RequirePermissions('clinics:read')
  @ResponseMessage('Clinic retrieved')
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.OK,
    description: 'Clinic',
    message: 'Clinic retrieved',
  })
  @ApiOperation({ summary: 'Clinic details' })
  get(@Param('clinicId', UUID) id: string): Promise<ClinicDetailDto> {
    return this.clinics.adminGet(id);
  }

  @Post(':clinicId/review')
  @RequirePermissions('clinics:review')
  @ResponseMessage('Decision saved')
  @ApiOperation({ summary: 'Approve (starts the 14-day clinic trial), reject or suspend' })
  @ApiEnvelopedResponse(ClinicDetailDto, {
    status: HttpStatus.CREATED,
    description: 'Clinic',
    message: 'Decision saved',
  })
  review(
    @CurrentUser() user: AuthUser,
    @Param('clinicId', UUID) id: string,
    @Body() dto: ClinicReviewDecisionDto,
  ): Promise<ClinicDetailDto> {
    return this.clinics.review(user.userId, id, dto);
  }
}
