import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { type Params } from 'nestjs-pino';
import { type AppConfigService, NodeEnvironment } from './environment';

export const REQUEST_ID_HEADER = 'x-request-id';

// Client-supplied request IDs are accepted for cross-service tracing, but only in a
// constrained format so they cannot be used to inject content into log lines.
const ACCEPTED_REQUEST_ID = /^[\w-]{8,128}$/;

const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.confirmPassword',
  '*.currentPassword',
  '*.newPassword',
  '*.otp',
  '*.code',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.captchaToken',
];

function resolveRequestId(request: IncomingMessage, response: ServerResponse): string {
  const incoming = request.headers[REQUEST_ID_HEADER];
  const requestId =
    typeof incoming === 'string' && ACCEPTED_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  response.setHeader(REQUEST_ID_HEADER, requestId);
  return requestId;
}

export function createLoggerParams(config: AppConfigService): Params {
  const usePrettyOutput = config.get('NODE_ENV', { infer: true }) === NodeEnvironment.Development;

  return {
    pinoHttp: {
      level: config.get('LOG_LEVEL', { infer: true }),
      genReqId: resolveRequestId,
      redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
      autoLogging: {
        ignore: (request) => request.url?.startsWith('/api/health') ?? false,
      },
      transport: usePrettyOutput
        ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:standard' } }
        : undefined,
    },
  };
}
