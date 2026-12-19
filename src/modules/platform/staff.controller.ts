import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { AccessRequestsService } from './access-requests.service';
import { AdminUserDetailDto } from './dto/admin.dto';
import {
  AccessRequestDto,
  AccessRequestListDto,
  AccessRequestQueryDto,
  ApproveAccessRequestDto,
  CreateAccessRequestDto,
  CreateStaffUserDto,
  RejectAccessRequestDto,
  SuperAdminListDto,
} from './dto/staff.dto';
import { StaffAccountsService } from './staff-accounts.service';

const UUID = new ParseUUIDPipe();
export const ACCESS_REQUEST_ACCEPTED =
  'If this can be approved, a Super admin will get back to you by email.';

// ─── Public ──────────────────────────────────────────────────────────────────

@ApiTags('Admin access requests')
@Controller('access-requests')
export class AccessRequestsController {
  constructor(private readonly requests: AccessRequestsService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @ResponseMessage(ACCESS_REQUEST_ACCEPTED)
  @ApiOperation({
    summary: 'Ask for admin panel access (from the sign-in page)',
    description:
      'Always answers 202 with the same message, whether or not anything was stored, so it cannot be used to find accounts. Super admins get an email at most once a day per pending request. SUPER_ADMIN cannot be requested.',
  })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Received',
    message: ACCESS_REQUEST_ACCEPTED,
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR or CAPTCHA_FAILED')
  @ApiErrorResponse(HttpStatus.TOO_MANY_REQUESTS, 'Too many requests from this IP address')
  async create(
    @Body() dto: CreateAccessRequestDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<void> {
    await this.requests.create(dto, { ip, userAgent });
  }
}

// ─── Super admin ─────────────────────────────────────────────────────────────

@ApiTags('Admin · Staff')
@ApiBearerAuth()
@UseInterceptors(AuditedInterceptor)
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@ApiErrorResponse(
  HttpStatus.FORBIDDEN,
  'SUPER_ADMIN_ONLY (not a Super admin), FORBIDDEN (missing permission) or TWO_FACTOR_REQUIRED',
)
@Controller('admin')
export class StaffAdminController {
  constructor(
    private readonly staff: StaffAccountsService,
    private readonly requests: AccessRequestsService,
  ) {}

  @Post('users')
  @RequirePermissions('users:write')
  @ResponseMessage('Staff account created')
  @ApiOperation({
    summary: 'Create a staff account (super admin only)',
    description:
      'A verified account with roles [PET_PARENT, role], a household and a trial, like sign-up. The Super admin passes the first password to the person; it is never logged.',
  })
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.CREATED,
    description: 'The new account (same as GET /admin/users/:userId)',
    message: 'Staff account created',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR')
  @ApiErrorResponse(
    HttpStatus.CONFLICT,
    'EMAIL_TAKEN (give the existing account a role instead) or SUPER_ADMIN_LIMIT (Pawly allows at most 3 Super admins)',
  )
  createStaff(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateStaffUserDto,
  ): Promise<AdminUserDetailDto> {
    return this.staff.create(actor, dto);
  }

  @Get('super-admins')
  @RequirePermissions('users:read')
  @ResponseMessage('Super admins retrieved')
  @ApiOperation({
    summary: 'List Super admins and free slots (super admin only)',
    description: 'The default Super admin (SUPER_ADMIN_EMAIL) comes first and has isDefault: true.',
  })
  @ApiEnvelopedResponse(SuperAdminListDto, {
    status: HttpStatus.OK,
    description: 'Super admins, the limit (3) and how many can still be added',
    message: 'Super admins retrieved',
  })
  listSuperAdmins(@CurrentUser() actor: AuthUser): Promise<SuperAdminListDto> {
    return this.staff.listSuperAdmins(actor);
  }

  @Get('access-requests')
  @RequirePermissions('users:read')
  @ResponseMessage('Access requests retrieved')
  @ApiOperation({
    summary: 'Access requests (super admin only; pending by default)',
  })
  @ApiEnvelopedResponse(AccessRequestListDto, {
    status: HttpStatus.OK,
    description: 'Newest first, with total before paging',
    message: 'Access requests retrieved',
  })
  listAccessRequests(
    @CurrentUser() actor: AuthUser,
    @Query() query: AccessRequestQueryDto,
  ): Promise<AccessRequestListDto> {
    return this.requests.list(actor, query);
  }

  @Post('access-requests/:id/approve')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Access request approved')
  @ApiOperation({
    summary: 'Approve an access request (super admin only)',
    description:
      'An existing account gets the role (and is signed out everywhere). Otherwise a verified account without a password is created and the person gets a set-password link (valid 72 hours) by email. Either way they get an approval email with the sign-in link. A password is never emailed.',
  })
  @ApiEnvelopedResponse(AccessRequestDto, {
    status: HttpStatus.OK,
    description: 'The approved request',
    message: 'Access request approved',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ACCESS_REQUEST_NOT_FOUND')
  @ApiErrorResponse(
    HttpStatus.CONFLICT,
    'REQUEST_NOT_PENDING (already approved or rejected), SUPER_ADMIN_LIMIT or ACCOUNT_DELETED',
  )
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: ApproveAccessRequestDto,
  ): Promise<AccessRequestDto> {
    return this.requests.approve(actor, id, dto);
  }

  @Post('access-requests/:id/reject')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Access request rejected')
  @ApiOperation({
    summary: 'Reject an access request (super admin only; emails the person politely)',
  })
  @ApiEnvelopedResponse(AccessRequestDto, {
    status: HttpStatus.OK,
    description: 'The rejected request',
    message: 'Access request rejected',
  })
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'ACCESS_REQUEST_NOT_FOUND')
  @ApiErrorResponse(HttpStatus.CONFLICT, 'REQUEST_NOT_PENDING (already approved or rejected)')
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: RejectAccessRequestDto,
  ): Promise<AccessRequestDto> {
    return this.requests.reject(actor, id, dto);
  }
}
