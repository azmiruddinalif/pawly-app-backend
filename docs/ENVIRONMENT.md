# Environment Variables

Validated at startup by `src/config/environment.ts`; the process exits with a list of problems
if any value is invalid. Template: `.env.example`.

## Application

| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production`. Compose forces `production` for the `app` service |
| `PORT` | `3000` | HTTP port inside the process/container |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `SWAGGER_ENABLED` | `false` | Serve `/api/docs` and `/api/docs-json` |
| `CORS_ORIGINS` | empty | Comma-separated allowed origins; empty blocks cross-origin browsers |
| `TRUST_PROXY_HOPS` | `0` | Reverse proxies to trust for client IP (set when behind a load balancer) |
| `THROTTLE_TTL_MS` | `60000` | Rate-limit window |
| `THROTTLE_LIMIT` | `100` | Requests per window per client |

## Database

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL URL; `connection_limit` sets the Prisma pool size. Compose overrides it for containers |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | for Compose | Database provisioning |
| `POSTGRES_HOST_PORT` | `5432` | Host port for Postgres (bound to 127.0.0.1) |

## Redis

| Variable | Default | Description |
|---|---|---|
| `REDIS_HOST` | `localhost` | Compose overrides to `redis` |
| `REDIS_PORT` | `6379` | Compose overrides to `6379` inside the network |
| `REDIS_PASSWORD` | none | Required by the Compose Redis service |
| `REDIS_DB` | `0` | Logical database index |
| `REDIS_HOST_PORT` | `6379` | Host port for Redis (bound to 127.0.0.1) |

## Docker

| Variable | Default | Description |
|---|---|---|
| `APP_HOST_PORT` | `3000` | Host port mapped to the API container |

## Authentication

| Variable | Default | Description |
|---|---|---|
| `JWT_ACCESS_SECRET` | required | Access-token signing secret, at least 32 characters |
| `JWT_ACCESS_TTL_SECONDS` | `900` | Access-token lifetime |
| `DATA_ENCRYPTION_KEY` | required | AES-256-GCM key for sensitive seller fields: 32 bytes, base64 |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | — | Only while rotating `DATA_ENCRYPTION_KEY`: the old key, still used for reads (see SECURITY.md) |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | Refresh-token (session) lifetime |
| `OTP_TTL_SECONDS` | `600` | Email code lifetime |
| `OTP_RESEND_COOLDOWN_SECONDS` | `60` | Minimum gap between codes for one email |
| `OTP_MAX_ATTEMPTS` | `5` | Wrong guesses before a code is discarded |
| `GOOGLE_CLIENT_IDS` | empty | Comma-separated OAuth client IDs accepted for Google sign-in; empty disables it |
| `CAPTCHA_PROVIDER` | `none` | `none`, `turnstile`, `recaptcha` or `hcaptcha` |
| `CAPTCHA_SECRET_KEY` | none | Required when a provider is set |

## Admin panel

| Variable | Default | Description |
|---|---|---|
| `SUPER_ADMIN_EMAIL` | none | The default Super admin. At every startup the account is created (with the password below) or repaired: it gets SUPER_ADMIN back and a suspension or deletion is lifted. Only that account can demote, suspend or reset itself. Unset: skipped with a warning |
| `SUPER_ADMIN_PASSWORD` | none | First password of the default Super admin, only used to create it (8–128 characters with a letter and a number). Never overwritten, so a changed password survives deploys. Set it as a secret; never commit it |
| `ADMIN_PANEL_URL` | `http://localhost:5173` | Admin panel base URL for links in staff emails (`/settings?tab=access-requests`, `/sign-in`, `/reset-password`) |

Pawly allows at most 3 Super admins (suspended ones count). Access requests and approval emails need `MAIL_TRANSPORT=smtp` to reach anyone.

## Mail

| Variable | Default | Description |
|---|---|---|
| `MAIL_TRANSPORT` | `log` | `log` writes emails (including OTP codes) to the app log; `smtp` delivers them over SMTP; `mailtrap` delivers them through Mailtrap's Email Sending HTTP API |
| `MAIL_FROM` | `Pawly <no-reply@pawly.app>` | Sender |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASSWORD` | — | SMTP settings; host required for `smtp` |
| `MAILTRAP_API_TOKEN` | — | Mailtrap API token (Domain Admin on the sending domain); required for `mailtrap` |
| `MAILTRAP_API_URL` | `https://send.api.mailtrap.io/api/send` | Mailtrap send endpoint |

## Product

| Variable | Default | Description |
|---|---|---|
| `PUBLIC_BASE_URL` | `http://localhost:3000` | Base URL used in uploaded image links |
| `TRIAL_DAYS` | `15` | Free-trial length for new accounts |
| `UPLOAD_DIR` | `uploads` | Local directory for pet photos (Compose mounts a volume at `/app/uploads`) |
| `ROUTINE_MISSED_GRACE_MINUTES` | `60` | Minutes after a routine time before it counts as missed |
| `NOTIFICATION_SCHEDULER_ENABLED` | `true` | Run the reminder/alert jobs in this process |
