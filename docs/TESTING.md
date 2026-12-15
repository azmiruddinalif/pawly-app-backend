# Testing

| Layer              | Command                         | Where                            | Runs in CI                                  |
| ------------------ | ------------------------------- | -------------------------------- | ------------------------------------------- |
| Unit               | `npm test` / `npm run test:cov` | `src/**/*.spec.ts`               | Every PR (`unit` job), coverage gate        |
| E2E (HTTP shell)   | `npm run test:e2e`              | `test/*.e2e-spec.ts`             | Every PR (`integration` job)                |
| Integration        | `npm run test:integration`      | `test/integration/*.int-spec.ts` | Every PR (`integration` job)                |
| Provider sandboxes | `npm run test:sandbox`          | `test/sandbox/*.sandbox-spec.ts` | Nightly (`sandbox.yml`)                     |
| Load               | `k6 run load/k6/<scenario>.js`  | `load/k6/`                       | Nightly against staging (`security.yml`)    |
| Security scan      | OWASP ZAP                       | `security/zap-rules.tsv`         | Nightly baseline; active API scan on demand |

## Unit tests

Unit tests exercise one service, guard or pure domain function with its collaborators replaced.
Shared doubles live in [src/testing](../src/testing) (not shipped in the build):

```ts
import { mockPrisma, mockConfig, httpContext } from '../../testing';

const prisma = mockPrisma(); // prisma.pet.findFirst is a jest.fn(), created on first use
prisma.pet.findFirst.mockResolvedValue(pet);
const service = new PetsService(prisma as never, subscriptions as never);
```

- `mockPrisma()` creates `jest.fn()` model methods on demand; `$transaction(fn)` runs `fn` with the mock.
- `mockConfig({...})`, `mockRedis()`, `mockSms()`, `mockMail()`, `mockPush()`, `mockGateway()` cover
  the infrastructure ports. `httpContext({ user, metadata, headers })` builds guard contexts.

### Coverage gate

`npm run test:cov` fails when lines or statements drop below **80%** in the critical modules:
domain logic (`src/modules/*/domain`), auth and request guards, and the auth, token, OTP, pets,
health records, routines, notification scheduler, bookings, ledger and subscriptions services.
The PR gets a coverage comment from CI. When you add a critical service, add it to
`coverageThreshold` in `package.json`.

### Guidelines

- Test behaviour through the public method, not private helpers. Assert results and the calls
  that matter (what was written, which error code was thrown), not every call.
- Assert error **codes**: `rejects.toMatchObject({ response: { error: 'SLOT_UNAVAILABLE' } })`.
- One reason to fail per test; name tests as sentences (`it('refuses a pet from another household')`).
- Use fixed dates (`jest.useFakeTimers().setSystemTime(...)`) for anything time-dependent:
  routines, reminders, slot generation, trials.
- No network or real database in unit tests; that belongs in integration tests.

## Integration tests

[test/integration](../test/integration) boots the full `AppModule` (same middleware, guards, pipes
and envelope as production) against real **Postgres 17 + PostGIS** and **Redis 7** started by
[Testcontainers](https://testcontainers.com). The global setup applies the migrations and the demo
seed once per run; suites share that database.

Requires Docker. To use existing servers instead of containers:

```bash
INTEGRATION_DATABASE_URL=postgresql://... INTEGRATION_REDIS_URL=redis://... npm run test:integration
```

Covered flows: login (username, email, phone), token refresh rotation and reuse detection, admin
role matrix, pet CRUD and household isolation, PostGIS vet search, booking with sandbox payment,
concurrent double-booking (exactly one wins), cancellation, consult chat over Socket.IO, cart, stock
reservation, checkout, payment success and failure, idempotent checkout.

Guidelines:

- Get tokens with `ctx.token('demo_parent')` / `ctx.as('demo_parent')`. They are issued directly
  and do not count against the login rate limit. Test login itself in `auth-and-roles`.
- Seeded data is shared: create what you mutate (`createParent()`, `uniqueKey()` in
  `support/factories.ts`) or restore it, and never depend on test order across files.
- Assert the envelope: `{ success: false, error: 'CODE' }` for failures, `data` for successes.

## Seed data and sandboxes

`npm run db:seed` creates (idempotently) demo accounts for every role, all `@pawly.test`:
`demo_parent`, `demo_parent2`, `demo_vet`, `demo_vet2`, `demo_clinic`, `demo_seller`,
`demo_superadmin`, `demo_ops`, `demo_support`, `demo_finance`, `demo_content`. It also creates pets,
two approved vets with availability and active subscriptions, a clinic, a seller with products and
stock, and an address. The local password is in `prisma/seed/index.ts`.

- **Reset local**: `npm run db:reset` drops everything, reapplies migrations and reseeds.
- **Reset staging** (one command): Actions → **Reset staging** → Run workflow, type
  `pawly_staging` to confirm, or `gh workflow run staging-reset.yml -f confirm=pawly_staging`.
  It drops all staging data, reapplies migrations, reseeds and checks that only seed accounts
  remain. Staging is the Neon database `pawly_staging` (secrets `STAGING_DATABASE_URL`, direct
  URL, and `SEED_PASSWORD` in the GitHub environment `staging`; the password is also in the team
  password manager). Locally, `npm run staging:reset` does the same, reading both values from a
  git-ignored `.env.staging` file.
  [scripts/staging-reset.mjs](../scripts/staging-reset.mjs) refuses Render hosts (production) and
  any database not named `pawly_staging`. Pull requests that touch it run a rehearsal against a
  throwaway database: reset, change data, reset again, check the changes are gone.
- **Payment sandbox in staging**: set `PAYMENT_MOCK_ENABLED=true` to use the MOCK provider
  (`/api/v1/payments/callback/mock/:id?outcome=success|fail|cancel`), or real sandbox
  credentials for SSLCommerz/bKash/Nagad (see [ENVIRONMENT.md](ENVIRONMENT.md)).

## Provider sandbox tests

`npm run test:sandbox` calls the real provider sandboxes through the app's own gateway and courier
code. A provider runs only when its credentials are set **and** point at a sandbox URL. Otherwise it
is reported as skipped. Production keys are never exercised.

| Provider                  | Variables                                                                                           | What is checked                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| SSLCommerz                | `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_SANDBOX=true`                       | Hosted checkout session; forged IPN rejected; unpaid status; refund error handling          |
| bKash                     | `BKASH_BASE_URL` (sandbox), `BKASH_APP_KEY`, `BKASH_APP_SECRET`, `BKASH_USERNAME`, `BKASH_PASSWORD` | Token grant, create payment, status not succeeded, cancel/failure callbacks, refund refusal |
| Nagad                     | `NAGAD_BASE_URL` (sandbox), `NAGAD_MERCHANT_ID`, keys                                               | Signed checkout initialisation; unpaid order not succeeded                                  |
| SMS                       | `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER_ID`, `SANDBOX_SMS_TO`                                    | OTP message accepted (sends one real SMS to the test phone)                                 |
| Pathao                    | `PATHAO_BASE_URL` (sandbox), client id/secret, username/password, `PATHAO_STORE_ID`                 | Create shipment, tracking URL                                                               |
| Couriers (no credentials) | none                                                                                                | Webhook payloads for delivered and cancelled map to shipment states                         |

The nightly workflow reads these from the `sandbox` GitHub environment and opens an issue labelled
`sandbox-failure` when a provider breaks.

## Load tests (k6)

Scenarios in [load/k6](../load/k6) use the seeded accounts. Each logs in once in `setup()`, because
login is rate-limited separately. The release gate is **p95 < 500 ms and < 1% errors** for every
scenario. Booking and checkout writes may take up to 800 ms at p95.

| Script        | Flow                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `today.js`    | Dashboard, today summary, activity log, unread count (read-heavy home screen)                          |
| `booking.js`  | PostGIS vet search for the pet's species, slots, book, read, cancel. Slot contention (409) is expected |
| `checkout.js` | Catalog, cart, quote, checkout with stock reservation, failed mock payment (releases stock)            |
| `chat.js`     | Bookings and consultation history. Sends messages when `CONSULTATION_ID` is an open chat               |

```bash
# Target must allow the volume: run it with THROTTLE_LIMIT raised (e.g. 1000000) and PAYMENT_MOCK_ENABLED=true.
docker run --rm -v "$PWD/load/k6:/scripts" -e BASE_URL=http://host.docker.internal:3000 \
  -e LOAD_PASSWORD=... -e STAGES="30s:10,2m:50,30s:0" grafana/k6 run /scripts/booking.js
```

Baseline on a developer machine (local API + Postgres in Docker, 15 VUs): p95 was 8 ms for Today,
48 ms for booking (create 72 ms), 33 ms for checkout and 4 ms for chat reads, with 0% errors.
The nightly `security.yml` job runs every scenario at target load against a throwaway staging
stack it builds in the runner: this commit's build, PostGIS and Redis, seeded with a password
generated for that run. It never load-tests the live Render service, which real users share and
which refuses the MOCK payment provider. The step summary shows p95, failed requests and checks per
scenario; the JSON summaries and the API log are kept as the `k6-results` artifact. The same job
runs on pull requests that change `load/`, `security/` or the workflow.

## Security scans

- **OWASP ZAP**: nightly passive baseline scan of the API and Swagger on the same throwaway stack. Run the active API scan
  (`zap_mode: api`) from _Actions → Load and security → Run workflow_. Rule overrides with reasons
  live in [security/zap-rules.tsv](../security/zap-rules.tsv); `FAIL` rules break the build.
- **Dependencies**: Dependabot weekly PRs, plus `npm audit --omit=dev --audit-level=high` nightly.
- **Secrets**: gitleaks on every PR and push.

See [SECURITY.md](SECURITY.md) for the security review.
