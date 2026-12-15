import { type NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import packageJson from '../package.json';
import { type App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { PrismaService } from '../src/database/prisma/prisma.service';
import { REDIS_CLIENT } from '../src/infrastructure/cache/redis.module';

const prismaStub = {
  $queryRaw: jest.fn(),
  $connect: jest.fn(),
  $disconnect: jest.fn(),
};

const redisStub = {
  status: 'ready',
  ping: jest.fn(),
  quit: jest.fn(),
};

describe('Application (e2e)', () => {
  let app: NestExpressApplication;
  let server: App;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaStub)
      .overrideProvider(REDIS_CLIENT)
      .useValue(redisStub)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApplication(app);
    await app.init();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    redisStub.status = 'ready';
    prismaStub.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    redisStub.ping.mockResolvedValue('PONG');
  });

  describe('GET /api/health/live', () => {
    it('returns the success envelope without touching dependencies', async () => {
      const response = await request(server).get('/api/health/live').expect(200);

      expect(response.body).toEqual({
        success: true,
        message: 'Service is alive',
        data: { status: 'ok', version: expect.any(String), commit: null },
      });
      expect(prismaStub.$queryRaw).not.toHaveBeenCalled();
      expect(response.headers['x-request-id']).toEqual(expect.any(String));
    });
  });

  describe('GET /api/health/ready', () => {
    it('reports ready when PostgreSQL and Redis respond', async () => {
      const response = await request(server).get('/api/health/ready').expect(200);

      expect(response.body).toMatchObject({
        success: true,
        message: 'Service is ready',
        data: { status: 'ok', info: { database: { status: 'up' }, redis: { status: 'up' } } },
      });
    });

    it('returns 503 with a per-dependency report when the database is down', async () => {
      prismaStub.$queryRaw.mockRejectedValue(new Error('Connection refused'));

      const response = await request(server).get('/api/health/ready').expect(503);

      expect(response.body).toMatchObject({
        success: false,
        statusCode: 503,
        error: 'SERVICE_UNAVAILABLE',
        data: {
          status: 'error',
          error: { database: { status: 'down', message: 'Connection refused' } },
          info: { redis: { status: 'up' } },
        },
      });
    });

    it('reports Redis as down without issuing commands on a broken connection', async () => {
      redisStub.status = 'reconnecting';

      const response = await request(server).get('/api/health/ready').expect(503);

      expect(redisStub.ping).not.toHaveBeenCalled();
      expect(response.body).toMatchObject({
        data: { error: { redis: { status: 'down', message: 'Connection status: reconnecting' } } },
      });
    });
  });

  describe('API conventions', () => {
    it('serves unknown routes with the standard error envelope', async () => {
      const response = await request(server).get('/api/v1/does-not-exist').expect(404);

      expect(response.body).toMatchObject({ success: false, statusCode: 404, error: 'NOT_FOUND' });
    });

    it('applies security headers', async () => {
      const response = await request(server).get('/api/health/live');

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-powered-by']).toBeUndefined();
    });

    it('propagates a well-formed client request id', async () => {
      const response = await request(server)
        .get('/api/health/live')
        .set('x-request-id', 'trace-abc-12345');

      expect(response.headers['x-request-id']).toBe('trace-abc-12345');
    });

    it('replaces a malformed client request id', async () => {
      const response = await request(server)
        .get('/api/health/live')
        .set('x-request-id', 'bad id {"injected":true}');

      expect(response.headers['x-request-id']).not.toContain('bad id');
    });
  });

  describe('Authentication', () => {
    it('rejects protected routes without an access token', async () => {
      const response = await request(server).get('/api/v1/pets').expect(401);

      expect(response.body).toEqual({
        success: false,
        statusCode: 401,
        error: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
    });

    it('rejects a forged access token', async () => {
      const response = await request(server)
        .get('/api/v1/users/me')
        .set('Authorization', 'Bearer not-a-real-token')
        .expect(401);

      expect(response.body).toMatchObject({ error: 'ACCESS_TOKEN_INVALID' });
    });
  });

  describe('OpenAPI document', () => {
    it('is served at /api/docs-json with the Pawly metadata', async () => {
      const response = await request(server).get('/api/docs-json').expect(200);
      const document = response.body as {
        info: { title: string; version: string };
        paths: Record<string, unknown>;
        components: { securitySchemes: Record<string, unknown> };
      };

      expect(document.info).toMatchObject({ title: 'Pawly API', version: packageJson.version });
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining(['/api/health/live', '/api/health/ready']),
      );
      expect(document.components.securitySchemes).toHaveProperty('bearer');
    });
  });
});
