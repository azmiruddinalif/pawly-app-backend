import { type NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { type AddressInfo } from 'node:net';
import request from 'supertest';
import { type App } from 'supertest/types';
import { AppModule } from '../../../src/app.module';
import { configureApplication } from '../../../src/app.setup';
import { TokenService } from '../../../src/modules/auth/token.service';

export interface TestContext {
  app: NestExpressApplication;
  server: App;
  /** Base URL of the listening server, for Socket.IO clients. */
  url: string;
  /** Direct database access for arranging state and checking results. */
  prisma: PrismaClient;
  /** Access token for a seeded account (by username), cached per suite. */
  token(username: string): Promise<string>;
  /** Supertest agent with the account's bearer token. */
  as(username: string): Promise<AuthedAgent>;
}

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
export type AuthedAgent = Record<Method, (path: string) => request.Test>;

/** Boots the full AppModule against the integration containers (real Postgres and Redis). */
export async function createTestContext(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApplication(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const server = app.getHttpServer() as App;
  const prisma = new PrismaClient();
  const tokens = new Map<string, string>();

  const token = async (username: string): Promise<string> => {
    const cached = tokens.get(username);
    if (cached) return cached;
    // Real TokenService (same session row and JWT as /auth/login) so suites stay under the login
    // rate limit; the login route itself is covered in auth-and-roles.int-spec.ts. Sessions count
    // as two-step verified so admin routes work; two-factor.int-spec.ts covers the real flow.
    const user = await prisma.user.findUniqueOrThrow({ where: { username } });
    const { accessToken } = await app
      .get(TokenService)
      .issue(
        user.id,
        { ipAddress: '127.0.0.1', userAgent: 'integration-tests' },
        undefined,
        new Date(),
      );
    tokens.set(username, accessToken);
    return accessToken;
  };

  const as = async (username: string): Promise<AuthedAgent> => {
    const bearer = `Bearer ${await token(username)}`;
    const agent = request(server);
    const wrap =
      (method: Method) =>
      (path: string): request.Test =>
        agent[method](path).set('Authorization', bearer);
    return {
      get: wrap('get'),
      post: wrap('post'),
      patch: wrap('patch'),
      put: wrap('put'),
      delete: wrap('delete'),
    };
  };

  return { app, server, url: `http://127.0.0.1:${port}`, prisma, token, as };
}

export async function closeTestContext(context: TestContext | undefined): Promise<void> {
  if (!context) return;
  await context.prisma.$disconnect();
  await context.app.close();
}

/** Unwraps the `{ success, message, data }` envelope. */
export function data<T = Record<string, unknown>>(response: request.Response): T {
  return (response.body as { data: T }).data;
}
