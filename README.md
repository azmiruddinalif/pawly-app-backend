# Pawly Backend

Multi-tenant pet care SaaS backend built with NestJS, TypeScript, PostgreSQL (Prisma) and Redis.

> **Status:** Stage 1 (foundation) is complete. Business modules (identity, workspaces, pets,
> routines, subscriptions, notifications, veterinary) are delivered in later stages and are
> **not** implemented yet. See [the delivery plan](#delivery-stages).

## Quick start (Docker)

```bash
cp .env.example .env        # then replace every "change-me" secret
docker compose up -d --build
curl http://localhost:3000/api/health/ready
```

- Swagger UI: <http://localhost:3000/api/docs>
- OpenAPI JSON: <http://localhost:3000/api/docs-json>

## Quick start (local Node, infrastructure in Docker)

```bash
npm install
npm run prisma:generate
docker compose up -d postgres redis
npm run start:dev
```

Requires Node.js 22+.

## Testing

| Command                         | What it runs                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm test` / `npm run test:cov` | Unit tests. The coverage gate requires 80% lines on critical services, guards and domain logic |
| `npm run test:e2e`              | HTTP shell tests (no database)                                                                 |
| `npm run test:integration`      | Full API against real Postgres/PostGIS + Redis (Testcontainers, needs Docker)                  |
| `npm run test:sandbox`          | Payment, SMS and courier sandboxes (skipped without credentials)                               |
| `npm run db:seed` / `db:reset`  | Demo accounts for every role plus demo data / wipe and reseed                                  |

**What to unit test:** business rules in services, guards and `domain/` functions, such as entitlements,
slot rules, ledger maths, token rotation and reminder timing. Use the doubles in `src/testing`.
Assert results and error **codes**, fix the clock for time-based logic, and add no network or database.
**What to integration test:** anything that crosses the database or HTTP boundary, such as permissions,
household isolation, concurrency (double booking, stock), payments callbacks and sockets.
New modules ship with both. Full guide: [docs/TESTING.md](docs/TESTING.md).

## Documentation

| Document                                     | Contents                                                       |
| -------------------------------------------- | -------------------------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Layering, module layout, cross-cutting concerns                |
| [docs/API.md](docs/API.md)                   | Response envelope, error codes, versioning, endpoints          |
| [docs/DATABASE.md](docs/DATABASE.md)         | Prisma setup, migrations, conventions                          |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)   | Scripts, quality gates, testing                                |
| [docs/DOCKER.md](docs/DOCKER.md)             | Images, compose services, commands                             |
| [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md)   | Every environment variable                                     |
| [docs/TESTING.md](docs/TESTING.md)           | Unit, integration, sandbox, load and security tests; seed data |
| [docs/CI_CD.md](docs/CI_CD.md)               | CI checks, deployments, rollback, required secrets             |
| [docs/SECURITY.md](docs/SECURITY.md)         | Security review: OWASP API Top 10, data protection, scanning   |
| [docs/OPERATIONS.md](docs/OPERATIONS.md)     | Monitoring, alerts, backups and restore, incident runbook      |

## Delivery stages

| Stage | Scope                                                                                                | Status                                                      |
| ----- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1     | Foundation: NestJS, Docker, PostgreSQL, Redis, Prisma, Swagger, logging, health                      | Done                                                        |
| 2     | Identity & workspaces: registration (email OTP + captcha), login, Google sign-in, profiles, location | Done (MVP)                                                  |
| 3     | Pet management & health records                                                                      | Done (MVP)                                                  |
| 4     | Routine engine & activity tracking                                                                   | Done (MVP)                                                  |
| 5     | Subscriptions, trials, entitlements                                                                  | Trial + plans + access guard done; billing/payments pending |
| 6     | Notifications                                                                                        | In-app + scheduler done; push delivery (FCM) pending        |
| 7     | Veterinary module                                                                                    | Planned                                                     |
| 8     | Dashboard, analytics, admin, production readiness                                                    | Dashboard + daily log done; rest planned                    |
