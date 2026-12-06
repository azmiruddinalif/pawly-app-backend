import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { RolesGuard } from './common/auth/roles.guard';
import { CommonModule } from './common/common.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { HttpThrottlerGuard } from './common/guards/http-throttler.guard';
import { MaintenanceGuard } from './common/guards/maintenance.guard';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';
import { createValidationPipe } from './common/pipes/validation.pipe';
import { type AppConfigService, validateEnvironment } from './config/environment';
import { createLoggerParams } from './config/logger.config';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './infrastructure/cache/redis.module';
import { MessagingModule } from './infrastructure/messaging/messaging.module';
import { HealthModule } from './infrastructure/monitoring/health.module';
import { QueueModule } from './infrastructure/queue/queue.module';
import { StorageModule } from './infrastructure/storage/storage.module';
import { FilesModule } from './modules/files/files.module';
import { HouseholdsModule } from './modules/households/households.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { ActivityModule } from './modules/activity/activity.module';
import { AuthModule } from './modules/auth/auth.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { ConsultationsModule } from './modules/consultations/consultations.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { ClinicsModule } from './modules/clinics/clinics.module';
import { ShopModule } from './modules/shop/shop.module';
import { PlatformModule } from './modules/platform/platform.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PetsModule } from './modules/pets/pets.module';
import { RoutinesModule } from './modules/routines/routines.module';
import { SenseModule } from './modules/sense/sense.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { UsersModule } from './modules/users/users.module';
import { VetsModule } from './modules/vets/vets.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnvironment }),
    LoggerModule.forRootAsync({ inject: [ConfigService], useFactory: createLoggerParams }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: AppConfigService) => ({
        throttlers: [
          {
            ttl: config.get('THROTTLE_TTL_MS', { infer: true }),
            limit: config.get('THROTTLE_LIMIT', { infer: true }),
          },
        ],
      }),
    }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: AppConfigService) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { expiresIn: config.get('JWT_ACCESS_TTL_SECONDS', { infer: true }) },
      }),
    }),
    DatabaseModule,
    RedisModule,
    CommonModule,
    QueueModule,
    StorageModule,
    MessagingModule,
    HealthModule,
    FilesModule,
    PaymentsModule,
    SubscriptionsModule,
    PromotionsModule,
    AuthModule,
    HouseholdsModule,
    UsersModule,
    OnboardingModule,
    PetsModule,
    RoutinesModule,
    NotificationsModule,
    ActivityModule,
    SenseModule,
    VetsModule,
    BookingsModule,
    ConsultationsModule,
    ReviewsModule,
    ClinicsModule,
    ShopModule,
    PlatformModule,
  ],
  providers: [
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    // Order matters: rate limiting runs before authentication.
    { provide: APP_GUARD, useClass: HttpThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Runs after authentication so admins can still use the app during maintenance.
    { provide: APP_GUARD, useClass: MaintenanceGuard },
  ],
})
export class AppModule {}
