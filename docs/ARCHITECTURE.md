# Architecture

Pawly is a **modular monolith**. Each business domain lives in its own NestJS module with an
explicit public surface so high-load domains (routines, notifications) can be extracted later
without rewriting callers.

## Layers

| Layer | Responsibility | Location |
|---|---|---|
| Presentation | Controllers, request DTOs, guards, Swagger metadata | `src/modules/<domain>/` (controllers, `dto/`) |
| Application | Use cases, workflows, transaction boundaries | `src/modules/<domain>/` (services) |
| Domain | Business rules, invariants, domain events | `src/modules/<domain>/domain/` where a domain needs it |
| Infrastructure | Prisma, Redis, queues, external providers | `src/database/`, `src/infrastructure/` |

Business logic depends on abstractions (injection tokens / interfaces) for external providers
such as email, payments and storage, so a provider can be replaced without touching use cases.
Simple persistence goes through `PrismaService` directly; repositories are introduced only where a
domain has non-trivial persistence rules.

## Source layout (current)

```
src/
├── main.ts                     Process entry point
├── app.module.ts               Root module: config, logging, throttling, global pipes/filters
├── app.setup.ts                HTTP setup shared by main.ts and e2e tests
├── common/
│   ├── auth/                   JwtAuthGuard (global), @Public, @CurrentUser
│   ├── database/               Prisma error helpers
│   ├── dto/                    Pagination, shared validation helpers
│   ├── security/               scrypt password hashing
│   ├── time/                   Local-date/timezone helpers and validators
│   ├── decorators/             @ResponseMessage
│   ├── exceptions/             AppException (stable error codes)
│   ├── filters/                GlobalExceptionFilter
│   ├── http/                   Response envelope types
│   ├── interceptors/           ResponseEnvelopeInterceptor
│   ├── pipes/                  Validation pipe factory
│   └── swagger/                Envelope/error response decorators
├── config/                     Env validation, logger and Swagger configuration
├── database/                   DatabaseModule, PrismaService
├── infrastructure/
│   ├── cache/                  RedisModule (REDIS_CLIENT token)
│   ├── captcha/                Turnstile / reCAPTCHA / hCaptcha verification
│   ├── identity/               Google ID token verification
│   ├── mail/                   MAIL_SENDER: log or SMTP
│   ├── monitoring/             Health checks (liveness/readiness)
│   ├── push/                   PUSH_SENDER (log placeholder until FCM)
│   └── storage/                FILE_STORAGE: local disk, served at /uploads
└── modules/
    ├── auth/                   Sign-up (OTP), login, Google, tokens, password reset
    ├── users/                  Profile, location, password
    ├── subscriptions/          Plans, free trial, ActiveSubscriptionGuard
    ├── onboarding/             Onboarding content
    ├── pets/                   Pets, categories, photos, health records
    ├── routines/               Routines, logs, occurrence engine, ScheduleService
    ├── notifications/          In-app notifications, devices, alert scheduler
    └── activity/               Dashboard, daily log, calendar
prisma/                         schema.prisma and migrations
test/                           End-to-end tests
```

Prisma artifacts live in the conventional root `prisma/` directory rather than under `src/`,
because the Prisma CLI, the Docker `migrate` service and tooling all resolve it there by default
and it is not application source code.

## Cross-cutting concerns

- **Configuration:** `ConfigModule` validates the environment at startup with class-validator
  (`src/config/environment.ts`). The process refuses to start on an invalid configuration.
  Consumers use `ConfigService<EnvironmentVariables, true>` for typed access.
- **Logging:** Pino through `nestjs-pino`. JSON logs in production, pretty output in development.
  Every request gets an `x-request-id` (a client-supplied ID is accepted only if it matches
  `[\w-]{8,128}`). Credentials, tokens and OTPs are redacted.
- **Validation:** global `ValidationPipe` with `whitelist` + `forbidNonWhitelisted`; errors are
  returned as `VALIDATION_FAILED` with per-field messages.
- **Errors:** `GlobalExceptionFilter` produces the standard error envelope. Unknown errors are
  logged with stack traces and returned as a generic 500 without internal details.
- **Responses:** `ResponseEnvelopeInterceptor` wraps every successful response as
  `{ success, message, data }`.
- **Security:** Helmet headers, allow-list CORS, global rate limiting (`@nestjs/throttler`),
  configurable proxy trust for correct client IPs.
- **Shutdown:** shutdown hooks are enabled; Terminus reports `shutting_down` for 5 seconds on
  SIGTERM so load balancers drain traffic, then Prisma and Redis connections are closed.
