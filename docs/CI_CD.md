# CI/CD

## Pipeline at a glance

```
PR ──► CI (ci.yml) ──► review + "CI passed" ──► squash merge to main
                                                  │
main ──► CI ──► CD (cd.yml): image → ghcr.io ──► Render auto-deploys pawly-api once checks pass
                                                  └► Render reports the deploy ──► smoke test
release vX.Y.Z (published by hand) ──► CD: versioned image ──► release commit live ──► smoke test
manual ──► CD or Render dashboard: roll back to the previous deploy, then smoke test
```

## CI (`.github/workflows/ci.yml`)

Runs on every pull request and every push to `main`. Typical duration is 6 to 9 minutes, with jobs in parallel.

| Job                           | Checks                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint, format, types, build    | ESLint, Prettier, `tsc --noEmit`, `nest build`, `prisma validate`                                                                                                                                                                                        |
| Unit tests + coverage         | `npm run test:cov`. The 80% gate on critical modules fails the build. Posts a coverage comment on the PR                                                                                                                                                 |
| E2E + integration             | `test:e2e` and `test:integration` (Postgres/PostGIS + Redis in Docker)                                                                                                                                                                                   |
| OpenAPI breaking changes (PR) | Exports the spec from the base and head branches. `oasdiff breaking --fail-on ERR` blocks removed endpoints, fields or narrowed types. `scripts/check-openapi.mjs` keeps Swagger complete: every operation needs a summary and a documented 2xx response |
| Secret scan                   | gitleaks over the history in the push or PR                                                                                                                                                                                                              |
| Conventional commits (PR)     | commitlint on the PR title (the squash commit message) and the PR commits                                                                                                                                                                                |
| **CI passed**                 | Aggregate job. This is the single required status check                                                                                                                                                                                                  |

Superseded PR runs are cancelled. Main-branch runs always finish.

### Intentional API breaks

When the OpenAPI job flags a break that is intended (for example, a field removed after the mobile apps
stopped using it), the reviewer confirms it in the PR and the change ships under a new API
version or with a `!` commit (`feat(api)!: ...`). Never weaken the check.

## CD (`.github/workflows/cd.yml`)

**Environments today**: one Render service, `pawly-api` (https://pawly-api-1242.onrender.com), is the live
environment; there is no separate staging service yet (a second database needs a paid Render plan).
When one is added, point the `PRODUCTION_URL` variable at it and give it a deploy hook.

- **Merge to main**: Render deploys `main` automatically, but only after the commit's checks pass
  (`autoDeployTrigger: checksPass` in `render.yaml`). The CD workflow builds and pushes
  `ghcr.io/<owner>/pawly-app-backend:sha-<sha>` and `:main`. When Render reports the deploy as live (a
  GitHub deployment status), the workflow runs `scripts/smoke-test.mjs`. No CD job waits for Render: a
  waiting job is itself a check on the commit, and Render would wait for it in turn. The smoke test
  waits until `/api/health/live` reports the new commit, then checks readiness, the OpenAPI spec, public
  reads, auth enforcement and, if configured, a real login.
- **Release**: publish a GitHub release (`vX.Y.Z`) from a commit on `main`. Publishing is the manual
  approval (only maintainers can). The image is tagged `X.Y.Z` and `X.Y`; if the `RENDER_DEPLOY_HOOK`
  secret is set, the workflow deploys that exact commit, otherwise it confirms auto-deploy already put it
  live. Then it runs the smoke test. Required reviewers on the `production` environment add a second
  gate once the repository is public or on a paid plan.
- **Rollback** (measured: 73 seconds from click to the previous version serving traffic):
  _Render → pawly-api → Events → previous deploy → Rollback_, or _Actions → CD → Run workflow_ with
  `action: rollback` (needs `RENDER_API_KEY`). Both reuse the previous build, so nothing is rebuilt.
  Rolling back turns Render Auto-Deploy off; turn it back on (_Settings → Auto-Deploy → After CI
  checks pass_) once the fix is merged. `action: deploy` with a `ref` redeploys a specific commit.
- **Database migrations** run in the container before the app starts (`prisma migrate deploy`).
  Migrations must be backward compatible with the previous release so that rollback stays safe:
  expand first, then contract in a later release.

## One-time setup (repository owner)

These need the owner's credentials, so they are not automated:

1. **Environments** (_Settings → Environments_):
   - `production` (used by every CD job): optional variables `PRODUCTION_URL` (defaults to the
     pawly-api URL) and `SMOKE_USERNAME` (for example `demo_parent`); optional secrets `SMOKE_PASSWORD`
     (adds a real login to the smoke test), `RENDER_DEPLOY_HOOK` (_Render → service → Settings → Deploy
     hook_) and `BACKUP_DATABASE_URL` (read-only role, for `backup.yml`). Required reviewers once available.
   - `sandbox`: provider sandbox credentials (see [TESTING.md](TESTING.md#provider-sandbox-tests)).
2. **Repository secrets/variables** for manual deploy and rollback: secret `RENDER_API_KEY`
   (_Render → Account settings → API keys_), variable `RENDER_SERVICE_ID` (`srv-...`). The nightly
   load test needs no secret: it seeds its own throwaway stack.
3. **Branch protection** on `main`: require a pull request with 1 approval, require the status
   check **CI passed**, require branches to be up to date, and allow squash merging only.
4. **Render**: sync the Blueprint once so `autoDeployTrigger: checksPass` applies.

## Scheduled workflows

| Workflow       | When (Asia/Dhaka) | Purpose                                         |
| -------------- | ----------------- | ----------------------------------------------- |
| `uptime.yml`   | every 10 min      | Health probe. Opens or closes an `outage` issue |
| `sandbox.yml`  | 02:30             | Provider sandbox tests                          |
| `security.yml` | 03:00             | k6 load test, OWASP ZAP, npm audit              |
| `backup.yml`   | 04:00             | `pg_dump` plus a verified restore, kept 30 days |
| Dependabot     | Mondays           | npm, Actions and Docker base image updates      |
