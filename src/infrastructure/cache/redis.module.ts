import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { type AppConfigService } from '../../config/environment';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

function createRedisClient(config: AppConfigService): Redis {
  const logger = new Logger('Redis');
  const client = new Redis({
    host: config.get('REDIS_HOST', { infer: true }),
    port: config.get('REDIS_PORT', { infer: true }),
    password: config.get('REDIS_PASSWORD', { infer: true }) || undefined,
    db: config.get('REDIS_DB', { infer: true }),
    connectionName: 'pawly-app-backend',
  });

  client.on('error', (error: Error) => logger.error(`Redis connection error: ${error.message}`));
  return client;
}

@Global()
@Module({
  providers: [{ provide: REDIS_CLIENT, inject: [ConfigService], useFactory: createRedisClient }],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status !== 'end') {
      await this.redis.quit();
    }
  }
}
