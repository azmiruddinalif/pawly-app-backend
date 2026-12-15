/**
 * Writes the OpenAPI document to a file without connecting to PostgreSQL or Redis
 * (`preview` mode builds the module graph without instantiating providers). Used by CI to
 * diff the API against main with oasdiff.
 *
 *   npm run build && npx ts-node --transpile-only scripts/export-openapi.ts openapi.json
 *
 * Reads the compiled app in dist/ (built with the Swagger CLI plugin, so DTO schemas match the
 * live /api/docs-json). Set OPENAPI_SOURCE=src to read the TypeScript sources instead.
 */
import 'reflect-metadata';
import { VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { writeFileSync } from 'node:fs';

process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??= 'postgresql://openapi:openapi@localhost:5432/openapi';
process.env.JWT_ACCESS_SECRET ??= 'openapi-export-secret-that-is-long-enough';
process.env.DATA_ENCRYPTION_KEY ??= 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.SWAGGER_ENABLED = 'true';

async function main(): Promise<void> {
  const output = process.argv[2] ?? 'openapi.json';
  // Imported after the env defaults so configuration validation passes.
  const root = process.env.OPENAPI_SOURCE === 'src' ? '../src' : '../dist';
  const { AppModule } = (await import(`${root}/app.module`)) as typeof import('../src/app.module');
  const { API_PREFIX, DEFAULT_API_VERSION } = (await import(
    `${root}/app.setup`
  )) as typeof import('../src/app.setup');
  const { ErrorResponseDto } = (await import(
    `${root}/common/swagger/api-responses`
  )) as typeof import('../src/common/swagger/api-responses');
  const { apiVersion } = (await import(
    `${root}/config/swagger.config`
  )) as typeof import('../src/config/swagger.config');

  const app = await NestFactory.create(AppModule, {
    preview: true,
    logger: false,
    abortOnError: false,
  });
  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: DEFAULT_API_VERSION });
  const config = new DocumentBuilder()
    .setTitle('Pawly API')
    .setVersion(apiVersion())
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  const document = SwaggerModule.createDocument(app, config, { extraModels: [ErrorResponseDto] });
  writeFileSync(output, JSON.stringify(document, null, 2));
  const operations = Object.values(document.paths).reduce(
    (count, path) => count + Object.keys(path).length,
    0,
  );
  console.log(
    `Wrote ${output}: ${Object.keys(document.paths).length} paths, ${operations} operations`,
  );
  await app.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
