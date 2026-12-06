import * as Sentry from '@sentry/nestjs';

// Loaded before anything else (see main.ts) so Sentry can instrument HTTP, Express and Prisma.
// Does nothing unless SENTRY_DSN is set.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    release: process.env.APP_VERSION,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_PERCENT ?? 10) / 100,
  });
}
