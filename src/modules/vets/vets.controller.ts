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
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PayeeType, UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { RequirePermissions, Roles } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { EarningsDto } from '../payments/dto/payment.dto';
import { PayoutsService } from '../payments/payouts.service';
import {
  InvoiceDto,
  SubscriberStatusDto,
  SubscriptionCheckoutDto,
  SubscriptionCheckoutResultDto,
} from '../subscriptions/dto/billing.dto';
import { SubscriptionBillingService } from '../subscriptions/subscription-billing.service';
import {
  AdminVetDto,
  AdminVetQueryDto,
  ApplyVetDto,
  AvailabilityRuleDto,
  ChamberInputDto,
  LeaveDto,
  LeaveInputDto,
  MyVetProfileDto,
  SetAvailabilityDto,
  SlotDto,
  SlotQueryDto,
  UpdateChamberDto,
  UpdateVetDto,
  VetChamberDto,
  VetDetailDto,
  VetReviewDecisionDto,
  VetSearchQueryDto,
  VetSearchResultDto,
} from './dto/vet.dto';
import { VetDirectoryService } from './vet-directory.service';
import { VetsService } from './vets.service';

const UUID = new ParseUUIDPipe();

@ApiTags('Vets · Find a vet')
@Controller('vets')
export class VetDirectoryController {
  constructor(private readonly directory: VetDirectoryService) {}

  @Public()
  @Get()
  @ResponseMessage('Vets retrieved')
  @ApiOperation({
    summary:
      'Find a vet: near a point (PostGIS radius), by species, speciality, language, mode, fee; sorted by distance, rating or fee',
  })
  @ApiEnvelopedResponse(VetSearchResultDto, {
    status: HttpStatus.OK,
    description: 'Vets',
    message: 'Vets retrieved',
  })
  search(@Query() query: VetSearchQueryDto): Promise<VetSearchResultDto> {
    return this.directory.search(query);
  }

  @Public()
  @Get(':vetId')
  @ResponseMessage('Vet retrieved')
  @ApiOperation({ summary: 'Vet profile with chambers, fees, rating and recent reviews' })
  @ApiEnvelopedResponse(VetDetailDto, {
    status: HttpStatus.OK,
    description: 'Vet',
    message: 'Vet retrieved',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'VET_NOT_FOUND')
  detail(@Param('vetId', UUID) vetId: string): Promise<VetDetailDto> {
    return this.directory.detail(vetId);
  }

  @Public()
  @Get(':vetId/slots')
  @ResponseMessage('Slots retrieved')
  @ApiOperation({ summary: 'Free time slots (chat or clinic visit) for the next days' })
  @ApiEnvelopedResponse(SlotDto, {
    status: HttpStatus.OK,
    description: 'Slots',
    message: 'Slots retrieved',
    isArray: true,
  })
  slots(@Param('vetId', UUID) vetId: string, @Query() query: SlotQueryDto): Promise<SlotDto[]> {
    return this.directory.slots(vetId, query);
  }
}

@ApiTags('Vets · My practice')
@ApiBearerAuth()
@Controller('vet-profile')
export class VetProfileController {
  constructor(
    private readonly vets: VetsService,
    private readonly payouts: PayoutsService,
    private readonly billing: SubscriptionBillingService,
  ) {}

  @Post()
  @ResponseMessage('Application submitted')
  @ApiOperation({
    summary: 'Apply as a vet (BVC registration, qualifications, documents); reviewed by Pawly',
  })
  @ApiEnvelopedResponse(MyVetProfileDto, {
    status: HttpStatus.CREATED,
    description: 'Profile',
    message: 'Application submitted',
  })
  @ApiErrorResponse(HttpStatus.CONFLICT, 'VET_PROFILE_EXISTS or REGISTRATION_IN_USE')
  apply(@CurrentUser() user: AuthUser, @Body() dto: ApplyVetDto): Promise<MyVetProfileDto> {
    return this.vets.apply(user.userId, dto);
  }

  @Get()
  @ResponseMessage('Vet profile retrieved')
  @ApiOperation({ summary: 'My vet profile with verification status and documents' })
  @ApiEnvelopedResponse(MyVetProfileDto, {
    status: HttpStatus.OK,
    description: 'Profile',
    message: 'Vet profile retrieved',
  })
  me(@CurrentUser() user: AuthUser): Promise<MyVetProfileDto> {
    return this.vets.myProfile(user.userId);
  }

  @Patch()
  @ResponseMessage('Vet profile updated')
  @ApiOperation({
    summary: 'Update profile, fees, booking toggle; changing credentials re-submits for review',
  })
  @ApiEnvelopedResponse(MyVetProfileDto, {
    status: HttpStatus.OK,
    description: 'Profile',
    message: 'Vet profile updated',
  })
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateVetDto): Promise<MyVetProfileDto> {
    return this.vets.update(user.userId, dto);
  }

  @Get('chambers')
  @ResponseMessage('Chambers retrieved')
  @ApiEnvelopedResponse(VetChamberDto, {
    status: HttpStatus.OK,
    description: 'Chambers',
    message: 'Chambers retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List your chambers' })
  chambers(@CurrentUser() user: AuthUser): Promise<VetChamberDto[]> {
    return this.vets.listChambers(user.userId);
  }

  @Post('chambers')
  @ResponseMessage('Chamber added')
  @ApiOperation({ summary: 'Add a chamber (address + map pin)' })
  @ApiEnvelopedResponse(VetChamberDto, {
    status: HttpStatus.CREATED,
    description: 'Chamber',
    message: 'Chamber added',
  })
  addChamber(@CurrentUser() user: AuthUser, @Body() dto: ChamberInputDto): Promise<VetChamberDto> {
    return this.vets.createChamber(user.userId, dto);
  }

  @Patch('chambers/:chamberId')
  @ResponseMessage('Chamber updated')
  @ApiEnvelopedResponse(VetChamberDto, {
    status: HttpStatus.OK,
    description: 'Chamber',
    message: 'Chamber updated',
  })
  @ApiOperation({ summary: 'Update one of your chambers' })
  updateChamber(
    @CurrentUser() user: AuthUser,
    @Param('chamberId', UUID) chamberId: string,
    @Body() dto: UpdateChamberDto,
  ): Promise<VetChamberDto> {
    return this.vets.updateChamber(user.userId, chamberId, dto);
  }

  @Delete('chambers/:chamberId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Chamber removed')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Chamber removed',
  })
  @ApiOperation({ summary: 'Remove one of your chambers' })
  async removeChamber(
    @CurrentUser() user: AuthUser,
    @Param('chamberId', UUID) chamberId: string,
  ): Promise<null> {
    await this.vets.removeChamber(user.userId, chamberId);
    return null;
  }

  @Get('availability')
  @ResponseMessage('Availability retrieved')
  @ApiEnvelopedResponse(AvailabilityRuleDto, {
    status: HttpStatus.OK,
    description: 'Rules',
    message: 'Availability retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Your weekly availability rules' })
  availability(@CurrentUser() user: AuthUser): Promise<AvailabilityRuleDto[]> {
    return this.vets.getAvailability(user.userId);
  }

  @Put('availability')
  @ResponseMessage('Availability saved')
  @ApiOperation({
    summary: 'Replace weekly availability (chat and/or chamber visits, slot length)',
  })
  @ApiEnvelopedResponse(AvailabilityRuleDto, {
    status: HttpStatus.OK,
    description: 'Rules',
    message: 'Availability saved',
    isArray: true,
  })
  setAvailability(
    @CurrentUser() user: AuthUser,
    @Body() dto: SetAvailabilityDto,
  ): Promise<AvailabilityRuleDto[]> {
    return this.vets.setAvailability(user.userId, dto);
  }

  @Get('leaves')
  @ResponseMessage('Leaves retrieved')
  @ApiEnvelopedResponse(LeaveDto, {
    status: HttpStatus.OK,
    description: 'Leaves',
    message: 'Leaves retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List your leave days' })
  leaves(@CurrentUser() user: AuthUser): Promise<LeaveDto[]> {
    return this.vets.listLeaves(user.userId);
  }

  @Post('leaves')
  @ResponseMessage('Leave added')
  @ApiOperation({ summary: 'Block days off (no slots are offered)' })
  @ApiEnvelopedResponse(LeaveDto, {
    status: HttpStatus.CREATED,
    description: 'Leaves',
    message: 'Leave added',
    isArray: true,
  })
  addLeave(@CurrentUser() user: AuthUser, @Body() dto: LeaveInputDto): Promise<LeaveDto[]> {
    return this.vets.addLeave(user.userId, dto);
  }

  @Delete('leaves/:leaveId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Leave removed')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Leave removed',
  })
  @ApiOperation({ summary: 'Remove a leave day' })
  async removeLeave(
    @CurrentUser() user: AuthUser,
    @Param('leaveId', UUID) leaveId: string,
  ): Promise<null> {
    await this.vets.removeLeave(user.userId, leaveId);
    return null;
  }

  @Get('earnings')
  @Roles(UserRole.VET)
  @ResponseMessage('Earnings retrieved')
  @ApiOperation({ summary: 'Earned balance (after commission), queued and paid payouts' })
  @ApiEnvelopedResponse(EarningsDto, {
    status: HttpStatus.OK,
    description: 'Earnings',
    message: 'Earnings retrieved',
  })
  async earnings(@CurrentUser() user: AuthUser): Promise<EarningsDto> {
    const vet = await this.vets.requireOwnProfile(user.userId);
    return this.payouts.earnings(PayeeType.VET, vet.id);
  }

  @Get('subscription')
  @ResponseMessage('Vet plan retrieved')
  @ApiOperation({ summary: 'Independent Vet plan status (30-day trial after approval)' })
  @ApiEnvelopedResponse(SubscriberStatusDto, {
    status: HttpStatus.OK,
    description: 'Plan',
    message: 'Vet plan retrieved',
  })
  async subscription(@CurrentUser() user: AuthUser): Promise<SubscriberStatusDto> {
    const vet = await this.vets.requireOwnProfile(user.userId);
    return this.billing.status({ vetProfileId: vet.id });
  }

  @Post('subscription/checkout')
  @Roles(UserRole.VET)
  @ResponseMessage('Checkout started')
  @ApiOperation({ summary: 'Pay for the Independent Vet plan' })
  @ApiEnvelopedResponse(SubscriptionCheckoutResultDto, {
    status: HttpStatus.CREATED,
    description: 'Checkout',
    message: 'Checkout started',
  })
  async checkout(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubscriptionCheckoutDto,
  ): Promise<SubscriptionCheckoutResultDto> {
    const vet = await this.vets.requireApprovedVet(user.userId);
    return this.billing.checkout({ vetProfileId: vet.id }, user.userId, dto);
  }

  @Get('subscription/invoices')
  @ResponseMessage('Invoices retrieved')
  @ApiEnvelopedResponse(InvoiceDto, {
    status: HttpStatus.OK,
    description: 'Invoices',
    message: 'Invoices retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Your subscription invoices' })
  async invoices(@CurrentUser() user: AuthUser): Promise<InvoiceDto[]> {
    const vet = await this.vets.requireOwnProfile(user.userId);
    return this.billing.invoices({ vetProfileId: vet.id });
  }
}

@ApiTags('Admin · Vets')
@UseInterceptors(AuditedInterceptor)
@Controller('admin/vets')
export class VetsAdminController {
  constructor(private readonly vets: VetsService) {}

  @Get()
  @RequirePermissions('vets:read')
  @ResponseMessage('Vet applications retrieved')
  @ApiOperation({
    summary: 'Vet applications and profiles (filter by status, search name/BVC/phone)',
  })
  @ApiEnvelopedResponse(AdminVetDto, {
    status: HttpStatus.OK,
    description: 'Vets',
    message: 'Vet applications retrieved',
    isArray: true,
  })
  list(@Query() query: AdminVetQueryDto): Promise<AdminVetDto[]> {
    return this.vets.adminList(query);
  }

  @Get(':vetId')
  @RequirePermissions('vets:read')
  @ResponseMessage('Vet retrieved')
  @ApiOperation({ summary: 'Application with signed document links and history' })
  @ApiEnvelopedResponse(AdminVetDto, {
    status: HttpStatus.OK,
    description: 'Vet',
    message: 'Vet retrieved',
  })
  get(@Param('vetId', UUID) vetId: string): Promise<AdminVetDto> {
    return this.vets.adminGet(vetId);
  }

  @Post(':vetId/review')
  @RequirePermissions('vets:review')
  @ResponseMessage('Decision saved')
  @ApiOperation({
    summary: 'Approve, reject, suspend or move to review (reason required to reject/suspend)',
  })
  @ApiEnvelopedResponse(AdminVetDto, {
    status: HttpStatus.CREATED,
    description: 'Vet',
    message: 'Decision saved',
  })
  review(
    @CurrentUser() user: AuthUser,
    @Param('vetId', UUID) vetId: string,
    @Body() dto: VetReviewDecisionDto,
  ): Promise<AdminVetDto> {
    return this.vets.review(vetId, dto, user.userId);
  }
}
