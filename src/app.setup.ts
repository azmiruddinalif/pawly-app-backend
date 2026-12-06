import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { raw } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { type AppConfigService } from './config/environment';
import { setupSwagger } from './config/swagger.config';
import {
  LOCAL_FILES_ROUTE,
  UPLOADS_URL_PREFIX,
} from './infrastructure/storage/local-object.storage';

export const API_PREFIX = 'api';
export const DEFAULT_API_VERSION = '1';

function parseAllowedOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * HTTP-level configuration shared by the runtime entry point and the e2e test harness,
 * so tests exercise exactly the same prefix, versioning and security middleware.
 */
export function configureApplication(app: NestExpressApplication): void {
  const config = app.get<AppConfigService>(ConfigService);

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  const trustedProxyHops = config.get('TRUST_PROXY_HOPS', { infer: true });
  if (trustedProxyHops > 0) {
    app.set('trust proxy', trustedProxyHops);
  }

  app.use(helmet());
  app.enableCors({
    origin: parseAllowedOrigins(config.get('CORS_ORIGINS', { infer: true })),
    credentials: true,
  });

  // Uploaded pet photos. Names are random UUIDs; images may be embedded cross-origin.
  app.useStaticAssets(resolve(config.get('UPLOAD_DIR', { infer: true })), {
    prefix: `${UPLOADS_URL_PREFIX}/`,
    index: false,
    dotfiles: 'deny',
    fallthrough: true,
    setHeaders: (response: ServerResponse) => {
      response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      response.setHeader('Cache-Control', 'public, max-age=86400');
    },
  });

  // Local storage driver: presigned uploads arrive as raw bytes.
  app.use(
    `/${LOCAL_FILES_ROUTE}`,
    raw({ type: () => true, limit: `${config.get('MAX_UPLOAD_MB', { infer: true })}mb` }),
  );

  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: DEFAULT_API_VERSION });

  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    setupSwagger(app);
  }
}
