# Development

## Prerequisites

- Node.js 22+ and npm
- Docker (for PostgreSQL and Redis)

## Setup

```bash
npm install
cp .env.example .env          # set secrets; adjust *_HOST_PORT if 5432/6379 are taken
npm run prisma:generate
docker compose up -d postgres redis
npm run start:dev
```

When running the API on the host, `DATABASE_URL` and `REDIS_PORT` must point at the host ports
published by Compose (`POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`).

## Scripts

| Script                            | Purpose                                                                  |
| --------------------------------- | ------------------------------------------------------------------------ |
| `npm run start:dev`               | Watch mode                                                               |
| `npm run build`                   | Compile to `dist/`                                                       |
| `npm run start:prod`              | Run compiled output                                                      |
| `npm run lint` / `lint:fix`       | ESLint (type-aware rules)                                                |
| `npm run format` / `format:check` | Prettier                                                                 |
| `npm run typecheck`               | `tsc --noEmit` over sources and tests                                    |
| `npm test`                        | Unit tests (`src/**/*.spec.ts`)                                          |
| `npm run test:e2e`                | End-to-end tests (`test/*.e2e-spec.ts`)                                  |
| `npm run test:cov`                | Unit tests with coverage and per-module thresholds                       |
| `npm run test:integration`        | Integration tests against real Postgres/PostGIS + Redis (Testcontainers) |
| `npm run test:sandbox`            | Payment, SMS and courier provider sandboxes (needs credentials)          |
| `npm run db:seed` / `db:reset`    | Seed demo accounts and data (idempotent) / wipe and reseed               |
| `npm run openapi:export`          | Write `openapi.json` from the compiled app                               |
| `npm run openapi:check`           | Export and fail if any endpoint lacks a Swagger summary or 2xx response  |
| `npm run smoke`                   | Post-deploy smoke test against `BASE_URL`                                |

## Quality gates

Every stage must pass, in order:

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:e2e && npm run build
```

## Testing approach

See [TESTING.md](TESTING.md) for the test pyramid, the guidelines for writing tests, seed data and
the load and security tests.

## Conventions

- TypeScript strict mode; `any` is a lint error.
- Business errors throw `AppException(status, ERROR_CODE, message, details?)`.
- Set a success message per endpoint with `@ResponseMessage('...')`.
- Document every endpoint with Swagger, using `ApiEnvelopedResponse` and `ApiErrorResponse` from
  `src/common/swagger/api-responses.ts`.
