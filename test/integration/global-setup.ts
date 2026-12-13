/**
 * Starts PostgreSQL (with PostGIS) and Redis in throwaway containers, applies the migrations and
 * seeds demo data once per run. Suites read the connection details from ENV_FILE.
 *
 * Set INTEGRATION_DATABASE_URL and INTEGRATION_REDIS_URL to reuse running services instead
 * (the database must be empty or disposable: it is migrated and seeded).
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { PrismaClient } from '@prisma/client';
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { seed } from '../../prisma/seed/seed-data';
import { ENV_FILE, TEST_PASSWORD } from './support/constants';

declare global {
  var __INTEGRATION_CONTAINERS__:
    { postgres?: StartedPostgreSqlContainer; redis?: StartedRedisContainer } | undefined;
}

export default async function globalSetup(): Promise<void> {
  const started = Date.now();
  let databaseUrl = process.env.INTEGRATION_DATABASE_URL;
  let redisUrl = process.env.INTEGRATION_REDIS_URL;
  globalThis.__INTEGRATION_CONTAINERS__ = {};

  if (!databaseUrl) {
    const postgres = await new PostgreSqlContainer('postgis/postgis:17-3.5-alpine')
      .withDatabase('pawly_it')
      .withUsername('pawly')
      .withPassword('pawly')
      .start();
    globalThis.__INTEGRATION_CONTAINERS__.postgres = postgres;
    databaseUrl = `${postgres.getConnectionUri()}?schema=public&connection_limit=10`;
  }
  if (!redisUrl) {
    const redis = await new RedisContainer('redis:7-alpine').start();
    globalThis.__INTEGRATION_CONTAINERS__.redis = redis;
    redisUrl = `redis://${redis.getHost()}:${redis.getPort()}`;
  }

  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    await seed(prisma, TEST_PASSWORD);
  } finally {
    await prisma.$disconnect();
  }

  const redis = new URL(redisUrl);
  writeFileSync(
    ENV_FILE,
    JSON.stringify({
      DATABASE_URL: databaseUrl,
      REDIS_HOST: redis.hostname,
      REDIS_PORT: redis.port || '6379',
      ...(redis.password ? { REDIS_PASSWORD: decodeURIComponent(redis.password) } : {}),
    }),
  );
  console.log(`\nIntegration services ready in ${Date.now() - started} ms`);
}
