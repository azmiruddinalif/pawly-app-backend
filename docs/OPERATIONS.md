# Operations: monitoring, alerts, backups

## Signals

| Signal            | Source                                                                                   | Use                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Liveness          | `GET /api/health/live` returns `{ status, version, commit }`                             | The process is up. Also shows which build is serving                                                                                                     |
| Readiness         | `GET /api/health/ready` (database + Redis)                                               | 503 when a dependency is down. This is the uptime target                                                                                                 |
| Errors and traces | Sentry (`SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_PERCENT`, default 10%) | Unhandled exceptions with request context, plus performance traces                                                                                       |
| Metrics           | `GET /api/metrics` (Prometheus, `Authorization: Bearer $METRICS_TOKEN`)                  | `pawly_http_request_duration_seconds` (histogram by route/status), `pawly_http_errors_total`, `pawly_queue_jobs` (BullMQ by state), Node process metrics |
| Logs              | pino JSON to stdout (Render → Logs, or any log drain)                                    | Request logs with request id. Secrets redacted                                                                                                           |
| Audit             | `audit_logs`, `medical_access_logs` tables                                               | Who did what. Who read which pet's medical data                                                                                                          |

## Alerts

| Alert                              | Condition                                                                                      | Channel                                                                                      | Set up by                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| API down                           | `uptime.yml` probe fails (live, ready, one API read)                                           | GitHub issue labelled `outage` (watchers get email/mobile). Closed automatically on recovery | Included                                              |
| API down (paging)                  | External monitor on `/api/health/ready`, 1-minute interval, alert after 2 failures             | UptimeRobot or Better Stack → email/SMS/Slack                                                | Owner: create the free monitor                        |
| Error spike                        | Sentry alert rule: more than 20 new events in 5 min, or any new issue in `payments`/`bookings` | Sentry → email/Slack                                                                         | Owner: set `SENTRY_DSN` and create the rule           |
| Slow API                           | p95 of `pawly_http_request_duration_seconds` above 500 ms for 10 min                           | Grafana Cloud alert on the scraped metrics                                                   | Owner: optional (needs `METRICS_TOKEN` and a scraper) |
| Queue backlog                      | `pawly_queue_jobs{state="failed"}` rising, or `waiting` above 500 for 10 min                   | Grafana Cloud alert                                                                          | Optional                                              |
| Provider broken                    | Nightly sandbox suite fails                                                                    | GitHub issue `sandbox-failure`                                                               | Included                                              |
| Performance or security regression | Nightly k6 thresholds, ZAP `FAIL` rules or npm audit fail                                      | GitHub issue `security-nightly`                                                              | Included                                              |
| Backup failed                      | `backup.yml` fails                                                                             | GitHub Actions failure email to the owner                                                    | Included (needs `BACKUP_DATABASE_URL`)                |

## Backups

**What is protected**

1. **Provider backups**. On Render Postgres paid plans these are daily snapshots plus point-in-time recovery. The free
   plan has **no backups** and expires, so use a paid instance (or Neon with its PITR window) for production.
2. **Logical dumps**. `backup.yml` runs `scripts/db-backup.sh` nightly (`pg_dump -Fc`). It restores
   every dump into a scratch PostGIS database to prove it works, then keeps it for 30 days as a
   private workflow artifact. For longer retention, copy the artifact to object storage.
3. **Uploaded files** live in object storage (`FILE_STORAGE`). Enable bucket versioning and lifecycle rules
   there, because database backups do not include file contents.

**Targets**: RPO 24 h with logical dumps (minutes with PITR) and RTO 1 h.

### Restore procedure

```bash
# 1. Download the dump: Actions → Database backup → run → Artifacts → db-backup
# 2. Restore into a NEW database first (never straight over production)
DATABASE_URL=... scripts/db-restore.sh backup-20261213T220000Z.dump postgresql://user:pass@host:5432/pawly_restore
# 3. Check it: row counts on users, pets, bookings, orders; log in as a known account on a staging API pointed at it
# 4. Cut over: point the service's DATABASE_URL at the restored database and redeploy
# 5. Record the incident and the data window lost (backup time → incident time)
```

Run a restore drill once a quarter. The nightly verification proves the dumps are readable, but only a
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
