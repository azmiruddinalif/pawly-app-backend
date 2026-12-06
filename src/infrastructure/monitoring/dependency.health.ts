import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthIndicatorResult } from '@nestjs/terminus';
import type Redis from 'ioredis';
import { PrismaService } from '../../database/prisma/prisma.service';
import { REDIS_CLIENT } from '../cache/redis.module';

@Injectable()
export class DependencyHealthIndicator {
  constructor(
    private readonly healthIndicator: HealthIndicatorService,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async checkDatabase(key = 'database'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicator.check(key);
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return indicator.up();
    } catch (error) {
      return indicator.down({ message: this.describe(error) });
    }
  }

  async checkRedis(key = 'redis'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicator.check(key);

    // ioredis queues commands while disconnected, so a PING against a dead connection would
    // hang until the probe times out. Report the connection state directly instead.
    if (this.redis.status !== 'ready') {
      return indicator.down({ message: `Connection status: ${this.redis.status}` });
    }

    try {
      await this.redis.ping();
      return indicator.up();
    } catch (error) {
      return indicator.down({ message: this.describe(error) });
    }
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown failure';
  }
}
