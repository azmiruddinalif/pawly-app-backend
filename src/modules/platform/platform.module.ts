import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessRequestsService } from './access-requests.service';
import { AdminUsersService } from './admin-users.service';
import { AnalyticsService } from './analytics.service';
import { AppConfigService } from './app-config.service';
import { ContentService } from './content.service';
import {
  PlatformAdminController,
  PublicPlatformController,
  SupportController,
} from './platform.controller';
import { StaffAccountsService } from './staff-accounts.service';
import { AccessRequestsController, StaffAdminController } from './staff.controller';
import { SuperAdminBootstrapService } from './super-admin-bootstrap.service';
import { SupportService } from './support.service';

/** Admin Panel back office, app config, website content, support desk and analytics (KAN-131, KAN-132). */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [
    PublicPlatformController,
    SupportController,
    PlatformAdminController,
    AccessRequestsController,
    StaffAdminController,
  ],
  providers: [
    AppConfigService,
    ContentService,
    SupportService,
    AdminUsersService,
    AnalyticsService,
    StaffAccountsService,
    AccessRequestsService,
    SuperAdminBootstrapService,
  ],
  exports: [AppConfigService, AnalyticsService],
})
export class PlatformModule {}
