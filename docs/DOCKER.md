# Docker

Compose project name: `pawly-app-backend`.

## Services

| Service | Container | Image | Purpose |
|---|---|---|---|
| `app` | `pawly-app-backend` | built (`production` target) | NestJS API, runs as non-root `node` user |
| `migrate` | `pawly-app-backend-migrate` | built (`build` target) | One-shot `prisma migrate deploy` before the API starts |
| `postgres` | `pawly-app-backend-postgres` | `pawly-postgres:17`, built from [`docker/postgres/Dockerfile`](../docker/postgres/Dockerfile) | PostgreSQL 17 + PostGIS, volume `postgres-data` |
| `redis` | `pawly-app-backend-redis` | `pawly-redis:7`, built from [`docker/redis/Dockerfile`](../docker/redis/Dockerfile) | Cache/queues, AOF persistence, `noeviction`, volume `redis-data`, password required |

### Database and Redis images

- `docker/postgres/`: based on `postgis/postgis:17-3.5-alpine`. Scripts in `initdb/` run once on an
  empty volume (enables PostGIS). The health check (`pg_isready`) is in the Dockerfile.
- `docker/redis/`: based on `redis:7-alpine`. Settings live in `redis.conf` (append-only file,
  `maxmemory-policy noeviction` as BullMQ requires). `entrypoint.sh` refuses to start without
  `REDIS_PASSWORD`. The health check (authenticated `PING`) is in the Dockerfile.

Rebuild after changing them: `docker compose build postgres redis && docker compose up -d postgres redis`.
Data volumes are kept across rebuilds.

Startup order: `postgres` and `redis` healthy, then `migrate` completes successfully, then `app` starts.
All services share the internal `backend` network. PostgreSQL and Redis are published only on
`127.0.0.1` for local tooling.

Health checks: `pg_isready` (Postgres), authenticated `PING` (Redis), `/api/health/ready` (app).

## Dockerfile stages

| Stage | Use |
|---|---|
| `deps` | `npm ci` with dev dependencies |
| `development` | Watch mode, used by `docker-compose.dev.yml` |
| `build` | Prisma client generation and `nest build`; also runs migrations |
| `production-deps` | Runtime dependencies only |
| `production` | Minimal runtime image: `dist/`, runtime `node_modules`, generated Prisma client |

## Commands

```bash
docker compose up -d --build          # build and start (production image)
docker compose up -d postgres redis   # infrastructure only, API on the host
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build   # dev image, source mounted
docker compose ps                     # status and health
docker compose logs -f app            # follow API logs
docker compose restart app
docker compose down                   # stop and remove containers (volumes kept)
docker compose down -v                # also delete database and Redis data
```

npm shortcuts: `npm run docker:up`, `docker:dev`, `docker:down`, `docker:logs`.

## Shutdown behaviour

`app` runs with `init: true` and a 30 s grace period. On SIGTERM the API reports
`shutting_down` on readiness for 5 seconds so traffic drains, then closes HTTP, Prisma and
Redis connections.

## Secrets

Compose reads credentials from `.env` and fails fast if `POSTGRES_USER`, `POSTGRES_PASSWORD`,
`POSTGRES_DB` or `REDIS_PASSWORD` are missing. Nothing is hardcoded in the images, and `.env`
is excluded from the build context.
