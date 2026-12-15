# Operations: monitoring, alerts, backups

## Signals

| Signal            | Source                                                                                   | Use                                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Liveness          | `GET /api/health/live` returns `{ status, version, commit }`                             | The process is up. Also shows which build is serving                                                                                                                                                                 |
| Readiness         | `GET /api/health/ready` (database + Redis)                                               | 503 when a dependency is down. This is the uptime target                                                                                                                                                             |
| Errors and traces | Sentry (`SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_PERCENT`, default 10%) | Unhandled exceptions with request context, plus performance traces                                                                                                                                                   |
| Metrics           | `GET /api/metrics` (Prometheus, `Authorization: Bearer $METRICS_TOKEN`)                  | `pawly_http_request_duration_seconds` (histogram by route/status), `pawly_http_errors_total`, `pawly_queue_jobs` (BullMQ by state), `pawly_db_connections` (by state), `pawly_db_ping_seconds`, Node process metrics |
| Logs              | pino JSON to stdout (Render → Logs, or any log drain)                                    | Request logs with request id. Secrets redacted                                                                                                                                                                       |
| Audit             | `audit_logs`, `medical_access_logs` tables                                               | Who did what. Who read which pet's medical data                                                                                                                                                                      |

## Dashboard

[monitoring/grafana-dashboard.json](../monitoring/grafana-dashboard.json) covers request rate, latency (p50/p95/p99,
slowest routes), 5xx error rate, queue depth, database connections and ping, and process memory. Import it
into Grafana with a Prometheus source scraping `/api/metrics` every 30 s. The alert rules in
[monitoring/alert-rules.yml](../monitoring/alert-rules.yml) fire within 5 minutes.

## Alerts

| Alert                              | Condition                                                                                                                    | Channel                                                                                      | Set up by                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| API down (within ~1 min)           | Render health check on `/api/health/live` fails for 60 s: Render restarts the instance and emails "service became unhealthy" | Render → workspace email (Notifications: _Only failure notifications_, on)                   | Included                                                          |
| API down                           | `uptime.yml` probe fails (live, ready, one API read)                                                                         | GitHub issue labelled `outage` (watchers get email/mobile). Closed automatically on recovery | Included                                                          |
| API down (paging)                  | External monitor on `/api/health/ready`, 1-minute interval, alert after 2 failures                                           | UptimeRobot or Better Stack → email/SMS/Slack                                                | Owner: create the free monitor                                    |
| Error spike                        | Sentry alert rule: more than 20 new events in 5 min, or any new issue in `payments`/`bookings`                               | Sentry → email/Slack                                                                         | Owner: set `SENTRY_DSN` and create the rule                       |
| Slow API, errors, queue, database  | Rules in `monitoring/alert-rules.yml` (each fires within 5 min)                                                              | Grafana Cloud / Alertmanager → email or Slack                                                | Owner: optional (needs `METRICS_TOKEN` and a scraper)             |
| Provider broken                    | Nightly sandbox suite fails                                                                                                  | GitHub issue `sandbox-failure`                                                               | Included                                                          |
| Performance or security regression | Nightly k6 thresholds, ZAP `FAIL` rules or npm audit fail                                                                    | GitHub issue `security-nightly`                                                              | Included                                                          |
| Backup failed                      | `backup.yml` fails                                                                                                           | GitHub Actions failure email to the owner                                                    | Included (needs `BACKUP_DATABASE_URL` and `STAGING_DATABASE_URL`) |

## Backups

**What is protected**

1. **Provider backups**. On Render Postgres paid plans these are daily snapshots plus point-in-time recovery. The free
   plan has **no backups** and expires, so use a paid instance (or Neon with its PITR window) for production.
2. **Logical dumps**. `backup.yml` runs `scripts/db-backup.sh` nightly (`pg_dump -Fc`) for production and staging. It restores
   every dump into a scratch PostGIS database to prove it works, then keeps it for 30 days as a
   private workflow artifact. For longer retention, copy the artifact to object storage.
3. **Uploaded files** live in object storage (`FILE_STORAGE`). Enable bucket versioning and lifecycle rules
   there, because database backups do not include file contents.

**Targets**: RPO 24 h with logical dumps (minutes with PITR) and RTO 1 h.

### Restore procedure

```bash
# 1. Download the dump: Actions → Database backup → run → Artifacts → db-backup-production (or -staging)
# 2. Restore into a NEW database first (never straight over production)
scripts/db-restore.sh production-20261213T220000Z.dump postgresql://user:pass@host:5432/pawly_restore
# 3. Check it: row counts on users, pets, bookings, orders; log in as a known account on a staging API pointed at it
# 4. Cut over: point the service's DATABASE_URL at the restored database and redeploy
# 5. Record the incident and the data window lost (backup time → incident time)
```

**Drill log**

| Date       | Where                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-13 | Fresh local Postgres 17.11 + PostGIS 3.5, migrated and seeded         | Passed: `db-backup.sh` then `db-restore.sh` into a new database in 2 s; row counts equal on all checked tables; PostGIS locations intact and queryable. Staging drill still to do once staging DB access is set up                                                                                                                                                                                                                                                     |
| 2026-12-16 | Staging (Neon `pawly_staging`, Postgres 18) → new PostGIS 18 database | Passed: backup and restore in 12 s; all 79 tables have identical row counts; PostGIS 3.6 works; an API pointed at the copy signed in a seed account and ran the vet distance search. Restoring a second time over the copy also worked. The drill found and fixed two restore bugs: `--clean` failed on PostGIS images (extensions are now created up front, not dropped), and Neon dumps carry `SET (pg_attver=...)`, which plain Postgres rejects (now filtered out) |

Pull requests that change the backup scripts rehearse backup and restore in CI (`backup.yml`). Run a restore drill once a quarter. The nightly verification proves the dumps are readable, but only a
drill proves the procedure and the RTO.

## Incident response

1. **Acknowledge**. Comment on the `outage` issue (or the Sentry alert) so others know someone owns it.
2. **Check the health of each dependency** with `curl $URL/api/health/ready`. It shows whether the database or Redis is down.
3. **Was it a deploy?** Compare the `commit` in `/api/health/live` with the last good one. If the incident
   started with a deploy, **roll back first, investigate later**: _Actions → CD → Run workflow →
   rollback_.
4. **Dependency outage**: Render status page, then database provider, then Redis provider. The API answers 503 on
   `/ready` until they recover. No action is needed beyond following the provider's incident.
5. **Payment provider issues**: payments stay `PENDING` until the provider callback arrives. The
   `payments.expire-pending` job (every 5 min) expires abandoned ones and releases slots and stock.
   Do not mark payments paid by hand without the provider's transaction id.
6. **Maintenance mode** (`PUT /api/v1/admin/maintenance`) returns 503 to app traffic while
   keeping health and admin routes up. Use it for risky data fixes.
7. **Afterwards**: write a short post-incident note (timeline, cause, fix, follow-ups) in the issue.

## Routine checks

| Frequency         | Check                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Daily (automatic) | Uptime, sandbox suite, k6, ZAP, npm audit, backup with restore verification                                     |
| Weekly            | Review Dependabot PRs; review the Sentry issues list                                                            |
| Monthly           | Review `medical_access_logs` for unusual access volume; rotate `METRICS_TOKEN` if shared                        |
| Quarterly         | Restore drill; review admin role assignments; rerun the [security checklist](SECURITY.md#pre-release-checklist) |
