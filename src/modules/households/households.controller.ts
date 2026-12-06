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
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import {
  CreateInviteDto,
  HouseholdDetailDto,
  HouseholdSummaryDto,
  InviteDto,
  JoinHouseholdDto,
  RenameHouseholdDto,
} from './dto/household.dto';
import { HouseholdsService } from './households.service';

@ApiTags('Households')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('households')
export class HouseholdsController {
  constructor(private readonly households: HouseholdsService) {}

  @Get()
  @ResponseMessage('Households retrieved')
  @ApiOperation({
    summary: 'Households I belong to (use POST /auth/switch-household to change the active one)',
  })
  @ApiEnvelopedResponse(HouseholdSummaryDto, {
    status: HttpStatus.OK,
    description: 'Households',
    message: 'Households retrieved',
    isArray: true,
  })
  list(@CurrentUser() user: AuthUser): Promise<HouseholdSummaryDto[]> {
    return this.households.list(user.userId, user.workspaceId);
  }

  @Get('current')
  @ResponseMessage('Household retrieved')
  @ApiOperation({ summary: 'Active household with its members' })
  @ApiEnvelopedResponse(HouseholdDetailDto, {
    status: HttpStatus.OK,
    description: 'Household',
    message: 'Household retrieved',
  })
  current(@CurrentUser() user: AuthUser): Promise<HouseholdDetailDto> {
    return this.households.detail(user.userId, user.workspaceId);
  }

  @Patch('current')
  @ResponseMessage('Household renamed')
  @ApiOperation({ summary: 'Rename the active household (owner only)' })
  @ApiEnvelopedResponse(HouseholdDetailDto, {
    status: HttpStatus.OK,
    description: 'Household',
    message: 'Household renamed',
  })
  @ApiErrorResponse(HttpStatus.FORBIDDEN, 'Only the owner can do this')
  rename(
    @CurrentUser() user: AuthUser,
    @Body() dto: RenameHouseholdDto,
  ): Promise<HouseholdDetailDto> {
    return this.households.rename(user.userId, user.workspaceId, dto.name);
  }

  @Post('current/invites')
  @ResponseMessage('Invite sent')
  @ApiOperation({
    summary: 'Invite a family member by email, phone or username (owner only)',
    description:
      'Sends the code by in-app push (existing user), SMS (phone) or email. The code is only returned here. Free plan households are limited to 1 member (402 PLAN_LIMIT_REACHED).',
  })
  @ApiEnvelopedResponse(InviteDto, {
    status: HttpStatus.CREATED,
    description: 'Invite',
    message: 'Invite sent',
  })
  @ApiErrorResponse(HttpStatus.PAYMENT_REQUIRED, 'Plan member limit reached')
  @ApiErrorResponse(HttpStatus.CONFLICT, 'Already a member')
  invite(@CurrentUser() user: AuthUser, @Body() dto: CreateInviteDto): Promise<InviteDto> {
    return this.households.createInvite(user.userId, user.workspaceId, dto.contact);
  }

  @Get('current/invites')
  @ResponseMessage('Invites retrieved')
  @ApiOperation({ summary: 'Invites of the active household (owner only)' })
  @ApiEnvelopedResponse(InviteDto, {
    status: HttpStatus.OK,
    description: 'Invites',
    message: 'Invites retrieved',
    isArray: true,
  })
  invites(@CurrentUser() user: AuthUser): Promise<InviteDto[]> {
    return this.households.listInvites(user.userId, user.workspaceId);
  }

  @Delete('current/invites/:inviteId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Invite revoked')
  @ApiOperation({ summary: 'Revoke a pending invite (owner only)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Revoked',
    message: 'Invite revoked',
  })
  async revokeInvite(
    @CurrentUser() user: AuthUser,
    @Param('inviteId', new ParseUUIDPipe()) inviteId: string,
  ): Promise<null> {
    await this.households.revokeInvite(user.userId, user.workspaceId, inviteId);
    return null;
  }

  @Delete('current/members/:userId')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Member removed')
  @ApiOperation({ summary: 'Remove a member from the active household (owner only)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Member removed',
  })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param('userId', new ParseUUIDPipe()) memberUserId: string,
  ): Promise<null> {
    await this.households.removeMember(user.userId, user.workspaceId, memberUserId);
    return null;
  }

  @Post('join')
  @ResponseMessage('Joined household')
  @ApiOperation({
    summary: 'Join a household with an invite code',
    description: 'Then call POST /auth/switch-household to act in it.',
  })
  @ApiEnvelopedResponse(HouseholdSummaryDto, {
    status: HttpStatus.CREATED,
    description: 'Household',
    message: 'Joined household',
  })
  @ApiErrorResponse(HttpStatus.BAD_REQUEST, 'Invalid or expired code')
  join(@CurrentUser() user: AuthUser, @Body() dto: JoinHouseholdDto): Promise<HouseholdSummaryDto> {
    return this.households.join(user.userId, dto.code);
  }

  @Post(':householdId/leave')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Left household')
  @ApiOperation({ summary: 'Leave a household you were invited to (owners cannot leave)' })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Left',
    message: 'Left household',
  })
  async leave(
    @CurrentUser() user: AuthUser,
    @Param('householdId', new ParseUUIDPipe()) householdId: string,
  ): Promise<null> {
    await this.households.leave(user.userId, householdId);
    return null;
  }
}
