import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { DependencyHealthIndicator } from './dependency.health';
import { HealthController } from './health.controller';
import { MetricsController } from './metrics.controller';
import { DatabaseMetrics, MetricsMiddleware, QueueMetrics } from './metrics';

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 5_000 })],
  controllers: [HealthController, MetricsController],
  providers: [DependencyHealthIndicator, QueueMetrics, DatabaseMetrics],
})
export class HealthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(MetricsMiddleware).forRoutes('*path');
  }
}
