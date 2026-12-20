import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminBootstrapService } from './admin-bootstrap.service';
import { AdminUsersService } from './admin-users.service';
import { AnalyticsService } from './analytics.service';
import { AppConfigService } from './app-config.service';
import { ContentService } from './content.service';
import {
  PlatformAdminController,
  PublicPlatformController,
  SupportController,
} from './platform.controller';
import { SupportService } from './support.service';

/** Admin Panel back office, app config, website content, support desk and analytics (KAN-131, KAN-132). */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [PublicPlatformController, SupportController, PlatformAdminController],
  providers: [
    AppConfigService,
    ContentService,
    SupportService,
    AdminUsersService,
    AnalyticsService,
    AdminBootstrapService,
  ],
  exports: [AppConfigService, AnalyticsService],
})
export class PlatformModule {}
