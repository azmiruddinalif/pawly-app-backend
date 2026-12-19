import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AccessTokenPayload, type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { AdminUsersService } from './admin-users.service';
import { AnalyticsService } from './analytics.service';
import { AppConfigService } from './app-config.service';
import { ContentService } from './content.service';
import {
  AdminUserDetailDto,
  AdminUserQueryDto,
  AnalyticsBatchDto,
  AuditLogDto,
  AuditQueryDto,
  MetricPointDto,
  MetricQueryDto,
  OverviewDto,
  RecomputeDto,
  SuspendUserDto,
  UpdatePermissionsDto,
  UpdateRolesDto,
  AdminUserListDto,
} from './dto/admin.dto';
import {
  AppConfigDto,
  AppConfigQueryDto,
  FeatureFlagDto,
  FeatureFlagInputDto,
  MaintenanceInputDto,
  SettingValueDto,
  VersionPolicyDto,
  VersionPolicyInputDto,
} from './dto/app-config.dto';
import {
  BannerDto,
  BannerInputDto,
  BannerQueryDto,
  BlogPostDto,
  BlogPostInputDto,
  BlogQueryDto,
  ContentBlockDto,
  ContentBlockInputDto,
  CreateLeadDto,
  FaqDto,
  FaqInputDto,
  HelpArticleDto,
  HelpArticleInputDto,
  HelpQueryDto,
  LanguageQueryDto,
  LeadDto,
  LeadQueryDto,
  UpdateBannerDto,
  UpdateBlogPostDto,
  UpdateFaqDto,
  UpdateHelpArticleDto,
  UpdateLeadDto,
} from './dto/content.dto';
import {
  AdminTicketDto,
  CreateTicketDto,
  TicketDetailDto,
  TicketDto,
  TicketMessageInputDto,
  TicketQueryDto,
  UpdateTicketDto,
} from './dto/support.dto';
import { SupportService } from './support.service';
import { TwoFactorService } from '../auth/two-factor/two-factor.service';

const UUID = new ParseUUIDPipe();
const FORM_LIMIT = { default: { limit: 5, ttl: 60_000 } };

/** Reads the caller from an optional bearer token on public routes. */
async function optionalUserId(
  jwt: JwtService,
  authorization: string | undefined,
): Promise<string | undefined> {
  if (!authorization?.toLowerCase().startsWith('bearer ')) return undefined;
  try {
    return (await jwt.verifyAsync<AccessTokenPayload>(authorization.slice(7))).sub;
  } catch {
    return undefined;
  }
}

// ─── Public: config, content, help, leads, analytics ─────────────────────────

@ApiTags('App config & content')
@Controller()
export class PublicPlatformController {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly content: ContentService,
    private readonly analytics: AnalyticsService,
    private readonly jwt: JwtService,
  ) {}

  @Public()
  @Get('app/config')
  @ResponseMessage('App config')
  @ApiOperation({
    summary:
      'Call on app start: maintenance mode, force/optional update, feature flags, support contacts',
    description: 'Send the bearer token when signed in so percentage rollouts follow the user.',
  })
  @ApiEnvelopedResponse(AppConfigDto, {
    status: HttpStatus.OK,
    description: 'Config',
    message: 'App config',
  })
  async config(
    @Query() query: AppConfigQueryDto,
    @Headers('authorization') authorization?: string,
  ): Promise<AppConfigDto> {
    return this.appConfig.config(query, await optionalUserId(this.jwt, authorization));
  }

  @Public()
  @Get('content/blocks/:key')
  @ResponseMessage('Content retrieved')
  @ApiOperation({ summary: 'Content block by key (falls back to English)' })
  @ApiEnvelopedResponse(ContentBlockDto, {
    status: HttpStatus.OK,
    description: 'Content',
    message: 'Content retrieved',
  })
  block(@Param('key') key: string, @Query() query: LanguageQueryDto): Promise<ContentBlockDto> {
    return this.content.block(key, query.lang);
  }

  @Public()
  @Get('content/faqs')
  @ResponseMessage('FAQ retrieved')
  @ApiEnvelopedResponse(FaqDto, {
    status: HttpStatus.OK,
    description: 'FAQ',
    message: 'FAQ retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Published FAQs' })
  faqs(@Query() query: LanguageQueryDto): Promise<FaqDto[]> {
    return this.content.faqs(query);
  }

  @Public()
  @Get('content/blog')
  @ResponseMessage('Posts retrieved')
  @ApiOperation({ summary: 'Published blog posts' })
  blog(@Query() query: BlogQueryDto) {
    return this.content.blog(query);
  }

  @Public()
  @Get('content/blog/:slug')
  @ResponseMessage('Post retrieved')
  @ApiEnvelopedResponse(BlogPostDto, {
    status: HttpStatus.OK,
    description: 'Post',
    message: 'Post retrieved',
  })
  @ApiOperation({ summary: 'Blog post by slug' })
  post(@Param('slug') slug: string): Promise<BlogPostDto> {
    return this.content.post(slug);
  }

  @Public()
  @Get('content/banners')
  @ResponseMessage('Banners retrieved')
  @ApiOperation({ summary: 'Active banners for an app placement (e.g. home.top)' })
  @ApiEnvelopedResponse(BannerDto, {
    status: HttpStatus.OK,
    description: 'Banners',
    message: 'Banners retrieved',
    isArray: true,
  })
  banners(@Query() query: BannerQueryDto): Promise<BannerDto[]> {
    return this.content.banners(query);
  }

  @Public()
  @Get('help/articles')
  @ResponseMessage('Help articles retrieved')
  @ApiOperation({ summary: 'Help center: browse by category or search' })
  @ApiEnvelopedResponse(HelpArticleDto, {
    status: HttpStatus.OK,
    description: 'Articles',
    message: 'Help articles retrieved',
    isArray: true,
  })
  help(@Query() query: HelpQueryDto): Promise<HelpArticleDto[]> {
    return this.content.help(query);
  }

  @Public()
  @Get('help/articles/:slug')
  @ResponseMessage('Help article retrieved')
  @ApiEnvelopedResponse(HelpArticleDto, {
    status: HttpStatus.OK,
    description: 'Article',
    message: 'Help article retrieved',
  })
  @ApiOperation({ summary: 'Help article by slug' })
  helpArticle(@Param('slug') slug: string): Promise<HelpArticleDto> {
    return this.content.helpArticle(slug);
  }

  @Public()
  @Post('leads')
  @Throttle(FORM_LIMIT)
  @ResponseMessage('Thanks! We will be in touch.')
  @ApiOperation({ summary: 'Website forms: waitlist, vet/clinic/seller interest, contact' })
  createLead(@Body() dto: CreateLeadDto, @Ip() ip: string): Promise<{ received: true }> {
    return this.content.createLead(dto, ip);
  }

  @Public()
  @Post('analytics/events')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ResponseMessage('Events accepted')
  @ApiOperation({ summary: 'Batch up to 50 product events (send the bearer token when signed in)' })
  async events(
    @Body() dto: AnalyticsBatchDto,
    @Headers('authorization') authorization?: string,
  ): Promise<{ accepted: number }> {
    return this.analytics.ingest(dto, (await optionalUserId(this.jwt, authorization)) ?? null);
  }
}

// ─── Support (signed-in users) ───────────────────────────────────────────────

@ApiTags('Support')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @Throttle(FORM_LIMIT)
  @ResponseMessage('Ticket created')
  @ApiEnvelopedResponse(TicketDetailDto, {
    status: HttpStatus.CREATED,
    description: 'Ticket',
    message: 'Ticket created',
  })
  @ApiOperation({ summary: 'Open a support ticket' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTicketDto): Promise<TicketDetailDto> {
    return this.support.create(user.userId, dto);
  }

  @Get()
  @ResponseMessage('Tickets retrieved')
  @ApiEnvelopedResponse(TicketDto, {
    status: HttpStatus.OK,
    description: 'Tickets',
    message: 'Tickets retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Your support tickets' })
  list(@CurrentUser() user: AuthUser): Promise<TicketDto[]> {
    return this.support.list(user.userId);
  }

  @Get(':ticketId')
  @ResponseMessage('Ticket retrieved')
  @ApiEnvelopedResponse(TicketDetailDto, {
    status: HttpStatus.OK,
    description: 'Ticket',
    message: 'Ticket retrieved',
  })
  @ApiOperation({ summary: 'Support ticket with its messages' })
  get(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', UUID) id: string,
  ): Promise<TicketDetailDto> {
    return this.support.detail(user.userId, id);
  }

  @Post(':ticketId/messages')
  @ResponseMessage('Message sent')
  @ApiEnvelopedResponse(TicketDetailDto, {
    status: HttpStatus.CREATED,
    description: 'Ticket',
    message: 'Message sent',
  })
  @ApiOperation({ summary: 'Reply to a support ticket' })
  reply(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', UUID) id: string,
    @Body() dto: TicketMessageInputDto,
  ): Promise<TicketDetailDto> {
    return this.support.reply(user.userId, id, dto);
  }

  @Post(':ticketId/close')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Ticket closed')
  @ApiEnvelopedResponse(TicketDetailDto, {
    status: HttpStatus.OK,
    description: 'Ticket',
    message: 'Ticket closed',
  })
  @ApiOperation({ summary: 'Close a support ticket' })
  close(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', UUID) id: string,
  ): Promise<TicketDetailDto> {
    return this.support.close(user.userId, id);
  }
}

// ─── Admin ───────────────────────────────────────────────────────────────────

@ApiTags('Admin · Platform')
@ApiBearerAuth()
@UseInterceptors(AuditedInterceptor)
@Controller('admin')
export class PlatformAdminController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly appConfig: AppConfigService,
    private readonly content: ContentService,
    private readonly support: SupportService,
    private readonly analytics: AnalyticsService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  // Users

  @Get('users')
  @RequirePermissions('users:read')
  @ResponseMessage('Users retrieved')
  @ApiOperation({ summary: 'Search users by name, username, email or phone' })
  @ApiEnvelopedResponse(AdminUserListDto, {
    status: HttpStatus.OK,
    description: 'Users',
    message: 'Users retrieved',
  })
  listUsers(@Query() query: AdminUserQueryDto): Promise<AdminUserListDto> {
    return this.users.list(query);
  }

  @Get('users/:userId')
  @RequirePermissions('users:read')
  @ResponseMessage('User retrieved')
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.OK,
    description: 'User',
    message: 'User retrieved',
  })
  @ApiOperation({ summary: 'User details' })
  getUser(@Param('userId', UUID) id: string): Promise<AdminUserDetailDto> {
    return this.users.get(id);
  }

  @Put('users/:userId/roles')
  @RequirePermissions('users:write')
  @ResponseMessage('Roles updated')
  @ApiOperation({
    summary: 'Set roles (staff roles: super admin only; signs the user out everywhere)',
  })
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.OK,
    description: 'User',
    message: 'Roles updated',
  })
  @ApiErrorResponse(
    HttpStatus.FORBIDDEN,
    "SUPER_ADMIN_ONLY (staff roles) or PROTECTED_SUPER_ADMIN (removing the default Super admin's role)",
  )
  @ApiErrorResponse(
    HttpStatus.CONFLICT,
    'SUPER_ADMIN_LIMIT: Pawly allows at most 3 Super admins. Remove one first.',
  )
  setRoles(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
    @Body() dto: UpdateRolesDto,
  ): Promise<AdminUserDetailDto> {
    return this.users.setRoles(actor, id, dto.roles);
  }

  @Put('users/:userId/permissions')
  @RequirePermissions('users:write')
  @ResponseMessage('Permissions updated')
  @ApiOperation({
    summary: 'Tick what a staff member may do (super admin only; signs the user out everywhere)',
    description:
      'Replaces the role defaults for this person. Sending exactly the role defaults clears the custom ticks (permissions becomes null). Changing their roles also clears them.',
  })
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.OK,
    description: 'User with the new permissions',
    message: 'Permissions updated',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR (unknown or no permissions), SUPER_ADMIN_HAS_ALL (the target is a Super admin) or NOT_STAFF (the target has no staff role)',
  )
  @ApiErrorResponse(
    HttpStatus.FORBIDDEN,
    'SUPER_ADMIN_ONLY, PROTECTED_SUPER_ADMIN (the default Super admin) or TWO_FACTOR_REQUIRED',
  )
  @ApiErrorResponse(HttpStatus.NOT_FOUND, 'USER_NOT_FOUND')
  setPermissions(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
    @Body() dto: UpdatePermissionsDto,
  ): Promise<AdminUserDetailDto> {
    return this.users.setPermissions(actor, id, dto.permissions);
  }

  @Post('users/:userId/suspend')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('User suspended')
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.OK,
    description: 'User',
    message: 'User suspended',
  })
  @ApiOperation({ summary: 'Suspend a user' })
  @ApiErrorResponse(
    HttpStatus.FORBIDDEN,
    'SUPER_ADMIN_ONLY (suspending a Super admin) or PROTECTED_SUPER_ADMIN (the default Super admin)',
  )
  suspend(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
    @Body() dto: SuspendUserDto,
  ): Promise<AdminUserDetailDto> {
    return this.users.suspend(actor, id, dto.reason);
  }

  @Post('users/:userId/unsuspend')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('User reinstated')
  @ApiEnvelopedResponse(AdminUserDetailDto, {
    status: HttpStatus.OK,
    description: 'User',
    message: 'User reinstated',
  })
  @ApiOperation({ summary: 'Lift a suspension' })
  unsuspend(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
  ): Promise<AdminUserDetailDto> {
    return this.users.unsuspend(actor, id);
  }

  @Post('users/:userId/sessions/revoke')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Sessions revoked')
  @ApiOperation({ summary: 'Sign a user out of every device' })
  revokeSessions(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
  ): Promise<{ revoked: number }> {
    return this.users.revokeSessions(actor, id);
  }

  @Post('users/:userId/two-factor/reset')
  @RequirePermissions('users:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step verification reset')
  @ApiOperation({
    summary: 'Reset two-step verification (super admin only; signs the user out everywhere)',
    description:
      'For a lost phone: the person sets up an authenticator app again at their next sign-in.',
  })
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Reset',
    message: 'Two-step verification reset',
  })
  @ApiErrorResponse(
    HttpStatus.FORBIDDEN,
    'SUPER_ADMIN_ONLY or PROTECTED_SUPER_ADMIN (only the default Super admin can reset their own)',
  )
  async resetTwoFactor(
    @CurrentUser() actor: AuthUser,
    @Param('userId', UUID) id: string,
  ): Promise<void> {
    await this.twoFactor.reset(actor, id);
  }

  @Get('audit-logs')
  @RequirePermissions('audit:read')
  @ResponseMessage('Audit logs retrieved')
  @ApiEnvelopedResponse(AuditLogDto, {
    status: HttpStatus.OK,
    description: 'Audit logs',
    message: 'Audit logs retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Search the audit log' })
  auditLogs(@Query() query: AuditQueryDto): Promise<AuditLogDto[]> {
    return this.users.auditLogs(query);
  }

  // App config

  @Get('settings')
  @RequirePermissions('settings:write')
  @ResponseMessage('Settings retrieved')
  @ApiOperation({
    summary:
      'All platform settings (commission, delivery fees, booking rules, payouts, SMS caps, maintenance …)',
  })
  settings(): Promise<Record<string, unknown>> {
    return this.appConfig.allSettings();
  }

  @Patch('settings/:key')
  @RequirePermissions('settings:write')
  @ResponseMessage('Setting updated')
  @ApiOperation({ summary: 'Update fields of one setting group (merged, type-checked, audited)' })
  setSetting(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() dto: SettingValueDto,
  ): Promise<Record<string, unknown>> {
    return this.appConfig.setSetting(user.userId, key, dto.value);
  }

  @Put('maintenance')
  @RequirePermissions('settings:write')
  @ResponseMessage('Maintenance mode updated')
  @ApiOperation({
    summary: 'Turn maintenance mode on/off (apps get 503 MAINTENANCE; admins keep access)',
  })
  maintenance(
    @CurrentUser() user: AuthUser,
    @Body() dto: MaintenanceInputDto,
  ): Promise<Record<string, unknown>> {
    return this.appConfig.setSetting(user.userId, 'maintenance', {
      enabled: dto.enabled,
      message: dto.message || null,
    });
  }

  @Get('feature-flags')
  @RequirePermissions('settings:write')
  @ResponseMessage('Feature flags retrieved')
  @ApiEnvelopedResponse(FeatureFlagDto, {
    status: HttpStatus.OK,
    description: 'Flags',
    message: 'Feature flags retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List feature flags' })
  flags(): Promise<FeatureFlagDto[]> {
    return this.appConfig.listFlags();
  }

  @Put('feature-flags')
  @RequirePermissions('settings:write')
  @ResponseMessage('Feature flag saved')
  @ApiEnvelopedResponse(FeatureFlagDto, {
    status: HttpStatus.OK,
    description: 'Flag',
    message: 'Feature flag saved',
  })
  @ApiOperation({ summary: 'Create or update a feature flag' })
  upsertFlag(
    @CurrentUser() user: AuthUser,
    @Body() dto: FeatureFlagInputDto,
  ): Promise<FeatureFlagDto> {
    return this.appConfig.upsertFlag(user.userId, dto);
  }

  @Delete('feature-flags/:key')
  @RequirePermissions('settings:write')
  @ResponseMessage('Feature flag deleted')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Feature flag deleted',
  })
  @ApiOperation({ summary: 'Delete a feature flag' })
  async deleteFlag(@CurrentUser() user: AuthUser, @Param('key') key: string): Promise<null> {
    await this.appConfig.deleteFlag(user.userId, key);
    return null;
  }

  @Get('app-versions')
  @RequirePermissions('settings:write')
  @ResponseMessage('Version policies retrieved')
  @ApiEnvelopedResponse(VersionPolicyDto, {
    status: HttpStatus.OK,
    description: 'Policies',
    message: 'Version policies retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'App version policies' })
  versions(): Promise<VersionPolicyDto[]> {
    return this.appConfig.listVersions();
  }

  @Put('app-versions')
  @RequirePermissions('settings:write')
  @ResponseMessage('Version policy saved')
  @ApiOperation({ summary: 'Minimum (force update) and latest version per app and platform' })
  @ApiEnvelopedResponse(VersionPolicyDto, {
    status: HttpStatus.OK,
    description: 'Policy',
    message: 'Version policy saved',
  })
  upsertVersion(
    @CurrentUser() user: AuthUser,
    @Body() dto: VersionPolicyInputDto,
  ): Promise<VersionPolicyDto> {
    return this.appConfig.upsertVersion(user.userId, dto);
  }

  // Content

  @Get('content/blocks')
  @RequirePermissions('content:write')
  @ResponseMessage('Content retrieved')
  @ApiEnvelopedResponse(ContentBlockDto, {
    status: HttpStatus.OK,
    description: 'Blocks',
    message: 'Content retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List content blocks' })
  blocks(): Promise<ContentBlockDto[]> {
    return this.content.blocks();
  }

  @Put('content/blocks/:key')
  @RequirePermissions('content:write')
  @ResponseMessage('Content saved')
  @ApiEnvelopedResponse(ContentBlockDto, {
    status: HttpStatus.OK,
    description: 'Block',
    message: 'Content saved',
  })
  @ApiOperation({ summary: 'Create or update a content block' })
  putBlock(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() dto: ContentBlockInputDto,
  ): Promise<ContentBlockDto> {
    return this.content.putBlock(user.userId, key, dto);
  }

  @Get('content/faqs')
  @RequirePermissions('content:write')
  @ResponseMessage('FAQ retrieved')
  @ApiEnvelopedResponse(FaqDto, {
    status: HttpStatus.OK,
    description: 'FAQ',
    message: 'FAQ retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List FAQs, including drafts' })
  adminFaqs(@Query() query: LanguageQueryDto): Promise<FaqDto[]> {
    return this.content.faqs(query, true);
  }

  @Post('content/faqs')
  @RequirePermissions('content:write')
  @ResponseMessage('FAQ created')
  @ApiEnvelopedResponse(FaqDto, {
    status: HttpStatus.CREATED,
    description: 'FAQ',
    message: 'FAQ created',
  })
  @ApiOperation({ summary: 'Create an FAQ' })
  createFaq(@Body() dto: FaqInputDto): Promise<FaqDto> {
    return this.content.createFaq(dto);
  }

  @Patch('content/faqs/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('FAQ updated')
  @ApiEnvelopedResponse(FaqDto, {
    status: HttpStatus.OK,
    description: 'FAQ',
    message: 'FAQ updated',
  })
  @ApiOperation({ summary: 'Update an FAQ' })
  updateFaq(@Param('id', UUID) id: string, @Body() dto: UpdateFaqDto): Promise<FaqDto> {
    return this.content.updateFaq(id, dto);
  }

  @Delete('content/faqs/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('FAQ deleted')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'FAQ deleted',
  })
  @ApiOperation({ summary: 'Delete an FAQ' })
  async deleteFaq(@Param('id', UUID) id: string): Promise<null> {
    await this.content.deleteFaq(id);
    return null;
  }

  @Get('content/blog')
  @RequirePermissions('content:write')
  @ResponseMessage('Posts retrieved')
  @ApiOperation({ summary: 'List blog posts, including drafts' })
  adminBlog(@Query() query: BlogQueryDto) {
    return this.content.blog(query, true);
  }

  @Post('content/blog')
  @RequirePermissions('content:write')
  @ResponseMessage('Post created')
  @ApiEnvelopedResponse(BlogPostDto, {
    status: HttpStatus.CREATED,
    description: 'Post',
    message: 'Post created',
  })
  @ApiOperation({ summary: 'Create a blog post' })
  createPost(@CurrentUser() user: AuthUser, @Body() dto: BlogPostInputDto): Promise<BlogPostDto> {
    return this.content.createPost(user.userId, dto);
  }

  @Patch('content/blog/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Post updated')
  @ApiEnvelopedResponse(BlogPostDto, {
    status: HttpStatus.OK,
    description: 'Post',
    message: 'Post updated',
  })
  @ApiOperation({ summary: 'Update a blog post' })
  updatePost(
    @CurrentUser() user: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: UpdateBlogPostDto,
  ): Promise<BlogPostDto> {
    return this.content.updatePost(user.userId, id, dto);
  }

  @Delete('content/blog/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Post archived')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Archived',
    message: 'Post archived',
  })
  @ApiOperation({ summary: 'Delete a blog post' })
  async deletePost(@Param('id', UUID) id: string): Promise<null> {
    await this.content.deletePost(id);
    return null;
  }

  @Get('content/banners')
  @RequirePermissions('content:write')
  @ResponseMessage('Banners retrieved')
  @ApiEnvelopedResponse(BannerDto, {
    status: HttpStatus.OK,
    description: 'Banners',
    message: 'Banners retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List banners' })
  adminBanners(@Query() query: BannerQueryDto): Promise<BannerDto[]> {
    return this.content.banners(query, true);
  }

  @Post('content/banners')
  @RequirePermissions('content:write')
  @ResponseMessage('Banner created')
  @ApiEnvelopedResponse(BannerDto, {
    status: HttpStatus.CREATED,
    description: 'Banner',
    message: 'Banner created',
  })
  @ApiOperation({ summary: 'Create a banner' })
  createBanner(@CurrentUser() user: AuthUser, @Body() dto: BannerInputDto): Promise<BannerDto> {
    return this.content.createBanner(user.userId, dto);
  }

  @Patch('content/banners/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Banner updated')
  @ApiEnvelopedResponse(BannerDto, {
    status: HttpStatus.OK,
    description: 'Banner',
    message: 'Banner updated',
  })
  @ApiOperation({ summary: 'Update a banner' })
  updateBanner(
    @CurrentUser() user: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: UpdateBannerDto,
  ): Promise<BannerDto> {
    return this.content.updateBanner(user.userId, id, dto);
  }

  @Delete('content/banners/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Banner deleted')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Banner deleted',
  })
  @ApiOperation({ summary: 'Delete a banner' })
  async deleteBanner(@Param('id', UUID) id: string): Promise<null> {
    await this.content.deleteBanner(id);
    return null;
  }

  @Get('help/articles')
  @RequirePermissions('content:write')
  @ResponseMessage('Help articles retrieved')
  @ApiEnvelopedResponse(HelpArticleDto, {
    status: HttpStatus.OK,
    description: 'Articles',
    message: 'Help articles retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List help articles, including drafts' })
  adminHelp(@Query() query: HelpQueryDto): Promise<HelpArticleDto[]> {
    return this.content.help(query, true);
  }

  @Post('help/articles')
  @RequirePermissions('content:write')
  @ResponseMessage('Article created')
  @ApiEnvelopedResponse(HelpArticleDto, {
    status: HttpStatus.CREATED,
    description: 'Article',
    message: 'Article created',
  })
  @ApiOperation({ summary: 'Create a help article' })
  createHelp(@Body() dto: HelpArticleInputDto): Promise<HelpArticleDto> {
    return this.content.createHelp(dto);
  }

  @Patch('help/articles/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Article updated')
  @ApiEnvelopedResponse(HelpArticleDto, {
    status: HttpStatus.OK,
    description: 'Article',
    message: 'Article updated',
  })
  @ApiOperation({ summary: 'Update a help article' })
  updateHelp(
    @Param('id', UUID) id: string,
    @Body() dto: UpdateHelpArticleDto,
  ): Promise<HelpArticleDto> {
    return this.content.updateHelp(id, dto);
  }

  @Delete('help/articles/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Article archived')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Archived',
    message: 'Article archived',
  })
  @ApiOperation({ summary: 'Delete a help article' })
  async deleteHelp(@Param('id', UUID) id: string): Promise<null> {
    await this.content.deleteHelp(id);
    return null;
  }

  @Get('leads')
  @RequirePermissions('content:write')
  @ResponseMessage('Leads retrieved')
  @ApiOperation({ summary: 'List website leads' })
  leads(@Query() query: LeadQueryDto): Promise<{ items: LeadDto[]; total: number }> {
    return this.content.leads(query);
  }

  @Patch('leads/:id')
  @RequirePermissions('content:write')
  @ResponseMessage('Lead updated')
  @ApiEnvelopedResponse(LeadDto, {
    status: HttpStatus.OK,
    description: 'Lead',
    message: 'Lead updated',
  })
  @ApiOperation({ summary: "Update a lead's status" })
  updateLead(@Param('id', UUID) id: string, @Body() dto: UpdateLeadDto): Promise<LeadDto> {
    return this.content.updateLead(id, dto.status);
  }

  // Support

  @Get('support/tickets')
  @RequirePermissions('support:handle')
  @ResponseMessage('Tickets retrieved')
  @ApiOperation({ summary: 'Support queue: urgent first, then longest waiting' })
  tickets(
    @CurrentUser() user: AuthUser,
    @Query() query: TicketQueryDto,
  ): Promise<{ items: AdminTicketDto[]; total: number }> {
    return this.support.adminList(user.userId, query);
  }

  @Get('support/tickets/:ticketId')
  @RequirePermissions('support:handle')
  @ResponseMessage('Ticket retrieved')
  @ApiEnvelopedResponse(AdminTicketDto, {
    status: HttpStatus.OK,
    description: 'Ticket',
    message: 'Ticket retrieved',
  })
  @ApiOperation({ summary: 'Support ticket with its messages' })
  ticket(@Param('ticketId', UUID) id: string): Promise<AdminTicketDto> {
    return this.support.adminGet(id);
  }

  @Post('support/tickets/:ticketId/messages')
  @RequirePermissions('support:handle')
  @ResponseMessage('Reply sent')
  @ApiOperation({ summary: 'Reply (push + email to the customer; ticket goes to PENDING)' })
  @ApiEnvelopedResponse(AdminTicketDto, {
    status: HttpStatus.CREATED,
    description: 'Ticket',
    message: 'Reply sent',
  })
  staffReply(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', UUID) id: string,
    @Body() dto: TicketMessageInputDto,
  ): Promise<AdminTicketDto> {
    return this.support.staffReply(user.userId, id, dto);
  }

  @Patch('support/tickets/:ticketId')
  @RequirePermissions('support:handle')
  @ResponseMessage('Ticket updated')
  @ApiEnvelopedResponse(AdminTicketDto, {
    status: HttpStatus.OK,
    description: 'Ticket',
    message: 'Ticket updated',
  })
  @ApiOperation({ summary: 'Assign, prioritise or change the status of a ticket' })
  updateTicket(
    @CurrentUser() user: AuthUser,
    @Param('ticketId', UUID) id: string,
    @Body() dto: UpdateTicketDto,
  ): Promise<AdminTicketDto> {
    return this.support.update(user.userId, id, dto);
  }

  // Analytics

  @Get('analytics/overview')
  @RequirePermissions('analytics:read')
  @ResponseMessage('Overview')
  @ApiOperation({ summary: 'Live KPIs for the admin dashboard' })
  @ApiEnvelopedResponse(OverviewDto, {
    status: HttpStatus.OK,
    description: 'KPIs',
    message: 'Overview',
  })
  overview(): Promise<OverviewDto> {
    return this.analytics.overview();
  }

  @Get('analytics/metrics')
  @RequirePermissions('analytics:read')
  @ResponseMessage('Metric series')
  @ApiOperation({
    summary:
      'Daily series for one metric (new_users, active_users, revenue_minor, orders_placed, events …)',
  })
  @ApiEnvelopedResponse(MetricPointDto, {
    status: HttpStatus.OK,
    description: 'Series',
    message: 'Metric series',
    isArray: true,
  })
  series(@Query() query: MetricQueryDto): Promise<MetricPointDto[]> {
    return this.analytics.series(query);
  }

  @Get('analytics/metric-names')
  @RequirePermissions('analytics:read')
  @ResponseMessage('Metric names')
  @ApiOperation({ summary: 'Names of the recorded analytics metrics' })
  metricNames(): Promise<string[]> {
    return this.analytics.metricNames();
  }

  @Post('analytics/recompute')
  @RequirePermissions('analytics:read')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Metrics recomputed')
  @ApiOperation({ summary: 'Recompute daily analytics metrics for a date' })
  async recompute(@Body() dto: RecomputeDto): Promise<{ metrics: number }> {
    return { metrics: await this.analytics.aggregate(dto.date) };
  }
}
