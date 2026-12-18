# Security review

Review of the Pawly API against the OWASP API Security Top 10 (2023), done December 2026.
Re-run the checklist at the end of this document before each major release.

## OWASP API Security Top 10

| Risk                                                     | Controls in Pawly                                                                                                                                                                                                                                                                                             | Verified by                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **API1 Broken object level authorization**               | Every pet, health record, routine and booking query is scoped to the caller's `workspaceId` (household). Records from another household return **404**, not 403, so ids cannot be probed. Vets read medical records only through an active `MedicalAccessGrant`. Sellers see only their own orders            | `pets.int-spec` (other household gets 404), `shop-and-payments.int-spec` (non-seller gets 404), consult chat stranger rejected |
| **API2 Broken authentication**                           | scrypt password hashes. Short-lived JWT access tokens (15 min) and rotating refresh tokens; presenting an already-rotated token (`REFRESH_TOKEN_REUSED`) revokes all of the user's sessions. Login limited to 10/min. OTPs are hashed, compared in constant time and attempt-limited. CAPTCHA on registration | `auth.service.spec`, `token-and-otp.spec`, `auth-and-roles.int-spec` (refresh reuse gets 401)                                  |
| **API3 Broken object property level authorization**      | Global `ValidationPipe` with `whitelist` + `forbidNonWhitelisted`: unknown fields are rejected (mass assignment). Responses are explicit DTOs, never raw Prisma rows, so hashes, tokens and internal flags are never serialised                                                                               | Validation tests (400 `VALIDATION_FAILED`)                                                                                     |
| **API4 Unrestricted resource consumption**               | Global rate limit per IP (`THROTTLE_LIMIT`/`THROTTLE_TTL_MS`) with stricter limits on auth and OTP. Pagination capped at 100. Upload size capped (`MAX_UPLOAD_MB`) and type allow-listed per purpose. Request body size limited                                                                               | `request-guards.spec`, k6 thresholds                                                                                           |
| **API5 Broken function level authorization**             | `RolesGuard` with role and permission metadata on every admin route. Admin roles are split (superadmin, ops, support, finance, content) with least privilege                                                                                                                                                  | `guards.spec`, `auth-and-roles.int-spec` role matrix                                                                           |
| **API6 Unrestricted access to sensitive business flows** | Booking slots are taken atomically (a unique slot row, so double booking is impossible). Checkout is idempotent on a client key. Stock is reserved and released on payment failure. Payments are confirmed only through server-side verification with the provider, never from the redirect alone             | `booking.int-spec` concurrency test, idempotent checkout test, sandbox forged-IPN test                                         |
| **API7 Server-side request forgery**                     | The API never fetches user-supplied URLs. Outbound calls go only to configured provider hosts (payments, SMS, couriers, push)                                                                                                                                                                                 | Code review                                                                                                                    |
| **API8 Security misconfiguration**                       | `helmet` security headers, CORS allow-list (`CORS_ORIGINS`), Swagger can be disabled (`SWAGGER_ENABLED`), uniform error envelope with no stack traces, configuration validated at boot (the app refuses to start on bad config), `/api/metrics` protected by a token compared in constant time                | ZAP baseline nightly, `environment.spec`                                                                                       |
| **API9 Improper inventory management**                   | Versioned routes (`/api/v1`), the OpenAPI spec is generated from code, and CI blocks undeclared breaking changes (oasdiff). Health and metrics endpoints are excluded from the public spec                                                                                                                    | CI `openapi` job                                                                                                               |
| **API10 Unsafe consumption of APIs**                     | Provider responses are validated before use. Payment status is mapped conservatively (anything unknown is not success). Webhooks are verified (constant-time token comparison) and handled idempotently. Every outbound call has a timeout (30 s providers, 10 s SMS)                                         | Sandbox suite, unit tests                                                                                                      |

## Staff two-step verification (KAN-173)

- Every admin route (`@RequirePermissions`) needs a session that passed two-step verification in the
  last 12 hours; otherwise `403 TWO_FACTOR_REQUIRED`. Consumer routes are unaffected, so staff can
  still use the apps.
- Authenticator apps (TOTP, RFC 6238, 6 digits, 30 s, ±1 step); a code is refused once its time step
  was used. Secrets are encrypted with `DATA_ENCRYPTION_KEY`; backup codes (10, one use each) are
  stored as SHA-256 hashes only. SMS codes are not offered for staff.
- Five wrong codes lock verification for 30 minutes. A super admin can reset someone's 2FA (lost
  phone), which also ends their sessions. Setup, success, failure, lock and reset are audit-logged.
- Flow: `POST /auth/login` → `GET /auth/2fa` → first time `POST /auth/2fa/setup` and
  `/enable`, afterwards `POST /auth/2fa/verify` (code or backup code). Both return a new access
  token for the same session; the refresh token is unchanged and refreshing keeps the verification.

## Data protection

- **Medical records**: every read of a pet's medical data by a vet or clinic is written to
  `medical_access_logs` (actor, pet, grant, action, time). Owners can list and revoke grants.
  Administrative actions go to `audit_logs`, with sensitive keys redacted.
- **Encryption**: TLS in transit (Render terminates HTTPS; HSTS via helmet). Sensitive fields are
  encrypted at rest with AES-256-GCM (`DATA_ENCRYPTION_KEY`), on top of provider disk encryption.
- **Logs**: pino redacts authorization headers, cookies, passwords, tokens and OTP codes.
  Health probes are not logged.
- **Secrets**: only in environment variables and secret stores, never in git. gitleaks runs on every PR.
  `.env.example` is not tracked.

## Secret rotation

Rotate a secret when someone with access leaves, when it may have leaked, and after any security
incident. Generate random values with
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and paste them
straight into the dashboard; never into chat, tickets or git.

| Secret                                      | Where                                         | Effect of rotating                                                                 |
| ------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| Database password (`DATABASE_URL`)          | Render → pawly-db → New default credential    | Update `DATABASE_URL` on pawly-api and `BACKUP_DATABASE_URL` in GitHub, then delete the old credential |
| Staging database password                   | Neon → Roles → Reset password                 | Update the staging `DATABASE_URL` and the GitHub `STAGING_DATABASE_URL`            |
| `JWT_ACCESS_SECRET`                         | Render env vars                               | Access tokens expire at once; apps renew them with their refresh token (refresh tokens are stored hashed, not signed, so they stay valid) |
| `DATA_ENCRYPTION_KEY`                       | Render env vars                               | Needs the two-step procedure below, or encrypted seller data becomes unreadable   |
| `METRICS_TOKEN`, `SMS_WEBHOOK_TOKEN`, `DELIVERY_WEBHOOK_TOKEN` | Render env vars and the caller (Grafana, SMS gateway, courier) | Update both sides together                                   |
| Provider keys (bKash, Nagad, SSLCommerz, SMS, Pathao, Steadfast, S3, SMTP, Expo, Sentry, CAPTCHA) | The provider's merchant or developer panel, then Render env vars | Regenerate in the panel, update Render, revoke the old key |
| GitHub tokens, SSH and deploy keys          | GitHub → Settings                             | Revoke unused ones; re-create what CI or Render needs                              |

### Rotating `DATA_ENCRYPTION_KEY`

Sellers' NID, trade licence and payout account numbers are encrypted with this key.

1. On pawly-api set `DATA_ENCRYPTION_KEY_PREVIOUS` to the current key and `DATA_ENCRYPTION_KEY` to
   a new one, and deploy. The API now writes with the new key and still reads values under the old one.
2. Take a backup (Actions → Database backup → Run workflow).
3. From a machine that can reach the database, with the same three variables set:
   `npm run data-key:rotate -- --dry-run`, then `npm run data-key:rotate`. It is safe to re-run.
4. When it reports `re-encrypted: 0` on a second run, remove `DATA_ENCRYPTION_KEY_PREVIOUS` and deploy.

## Dependency and vulnerability scanning

| Control                                                      | Where                                    |
| ------------------------------------------------------------ | ---------------------------------------- |
| Dependabot (npm, GitHub Actions, Docker base images), weekly | `.github/dependabot.yml`                 |
| `npm audit --omit=dev --audit-level=high`, nightly           | `security.yml`                           |
| Secret scanning (gitleaks) on every PR and push              | `ci.yml`                                 |
| OWASP ZAP baseline nightly; active API scan on demand        | `security.yml`, `security/zap-rules.tsv` |

Fix critical and high findings within 7 days and medium findings within 30. A rule set to `IGNORE` in
`zap-rules.tsv` must carry a reason.

## Pre-release checklist

- [ ] No `FAIL` findings in the latest ZAP run; every `WARN` reviewed.
- [ ] `npm audit --omit=dev` shows no high or critical issues (or each has a documented exception).
- [ ] New endpoints declare roles or `@Public()` deliberately and scope queries to the caller's household.
- [ ] New request DTOs validate every field; new response DTOs expose no internal fields.
- [ ] New outbound integrations use configured hosts only, with timeouts, and treat unknown states as failure.
- [ ] New sensitive data is encrypted or redacted from logs; medical data reads are access-logged.
- [ ] Production secrets rotated if anyone with access left the team.
