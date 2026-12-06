# API Conventions

- Base path: `/api`, versioned by URI: `/api/v1/...` (default version `1`).
- Operational endpoints (`/api/health/*`) are version-neutral.
- Swagger UI: `/api/docs`, OpenAPI JSON: `/api/docs-json` (enabled with `SWAGGER_ENABLED=true`).

## Success envelope

```json
{
  "success": true,
  "message": "Pet created successfully",
  "data": { "id": "uuid", "name": "Bruno" }
}
```

## Error envelope

```json
{
  "success": false,
  "statusCode": 422,
  "error": "VETERINARY_LOCATION_REQUIRED",
  "message": "Please provide your country and state to access veterinary services.",
  "data": { "requiredFields": ["country", "state"], "profileCompletionRequired": true }
}
```

- `error` is always a stable, machine-readable code. Business errors use domain codes
  (raised through `AppException`); framework errors use the HTTP status name (`NOT_FOUND`,
  `TOO_MANY_REQUESTS`, `INTERNAL_SERVER_ERROR`, ...).
- `data` is present only when the error carries structured details.
- 500 responses never include internal messages or stack traces.

### Validation errors

```json
{
  "success": false,
  "statusCode": 400,
  "error": "VALIDATION_FAILED",
  "message": "Validation failed",
  "data": {
    "errors": [
      { "field": "email", "messages": ["email must be an email"] },
      { "field": "address.city", "messages": ["city must be longer than or equal to 2 characters"] }
    ]
  }
}
```

Undeclared request properties are rejected rather than silently dropped.

## Request tracing

Every response carries `x-request-id`. Send your own (8–128 chars of `[A-Za-z0-9_-]`) to correlate
logs across services; otherwise one is generated.

## Rate limiting

All endpoints except health checks are rate limited per client IP
(`THROTTLE_LIMIT` requests per `THROTTLE_TTL_MS`). Exceeding it returns `429 TOO_MANY_REQUESTS`.

## Authentication

Every endpoint requires `Authorization: Bearer <accessToken>` unless marked **public** below.
Access tokens last `JWT_ACCESS_TTL_SECONDS` (15 min). Call `POST /api/v1/auth/refresh` with the
refresh token for a new pair; refresh tokens rotate on every use, and presenting an
already-used one signs the user out everywhere (`REFRESH_TOKEN_REUSED`).

Endpoints marked **premium** also need a running free trial or an active plan; otherwise they return
`402 SUBSCRIPTION_REQUIRED`. Every account gets a `TRIAL_DAYS` (15) day trial with all features.

## Sign-up flow

1. `POST /auth/register/send-otp` `{ email }`: emails a 6-digit code (60 s resend cooldown).
2. `POST /auth/register/verify-otp` `{ email, otp }`: returns `registrationToken` (30 min).
3. `POST /auth/register` `{ registrationToken, username, phone, password, confirmPassword, captchaToken, country?, state?, timezone? }`:
   creates the account, starts the trial and returns tokens.

With `MAIL_TRANSPORT=log` (the default) the code is written to the API log instead of being
emailed: `npm run docker:logs`.

## Endpoints

All paths below are under `/api/v1` except health checks.

| Method | Path | Access | Description |
|---|---|---|---|
| GET | `/api/health/live` | public | Liveness |
| GET | `/api/health/ready` | public | Readiness (PostgreSQL + Redis) |
| GET | `/onboarding` | public | Intro screen + "Learn more" content |
| GET | `/subscriptions/plans` | public | Plans for the subscription page |
| GET | `/subscriptions/me` | auth | Trial / subscription status, days left |
| POST | `/auth/register/send-otp` | public | Sign-up 1: email OTP |
| POST | `/auth/register/verify-otp` | public | Sign-up 2: verify OTP → registrationToken |
| POST | `/auth/register` | public | Sign-up 3: create account (captcha), returns tokens |
| POST | `/auth/login` | public | Email or username + password |
| POST | `/auth/google` | public | Google ID token sign-in / sign-up |
| POST | `/auth/refresh` | public | Rotate tokens |
| POST | `/auth/logout` | auth | Revoke this device's session |
| POST | `/auth/password/forgot` | public | Email a reset code |
| POST | `/auth/password/reset` | public | Reset with code; signs out all devices |
| GET | `/users/me` | auth | Profile (+ `missingProfileFields`, vet location status) |
| PATCH | `/users/me` | auth | Update username, phone, name, country, state, timezone |
| POST | `/users/me/password` | auth | Change or set password |
| GET | `/pet-categories` | public | Dog, Cat, Bird, … |
| POST | `/pets` | premium | Create pet (screen 1: Basic) |
| GET | `/pets` | premium | List pets |
| GET | `/pets/{petId}` | premium | Pet with health info |
| PATCH | `/pets/{petId}` | premium | Update pet |
| DELETE | `/pets/{petId}` | premium | Delete pet (and its routines) |
| POST | `/pets/{petId}/image` | premium | Upload photo (multipart `image`, JPEG/PNG/WebP ≤ 5 MB) |
| DELETE | `/pets/{petId}/image` | premium | Remove photo |
| GET | `/pets/{petId}/health-info` | premium | Vaccines, injuries, diseases, allergies, note |
| POST | `/pets/{petId}/health-info` | premium | Save screen 2 (Health Info) in one call |
| GET | `/pets/{petId}/health-records` | premium | List records (`?type=`) |
| POST | `/pets/{petId}/health-records` | premium | Add one record |
| PATCH | `/pets/{petId}/health-records/{recordId}` | premium | Update record |
| DELETE | `/pets/{petId}/health-records/{recordId}` | premium | Delete record |
| GET | `/routines/types` | premium | Routine types with emoji |
| POST | `/routines` | premium | Add routine (once / daily / weekly, times, reminders) |
| GET | `/routines` | premium | List (`?petId=&includeInactive=`) |
| GET | `/routines/{routineId}` | premium | Get routine |
| PATCH | `/routines/{routineId}` | premium | Update, pause or resume |
| DELETE | `/routines/{routineId}` | premium | Delete routine |
| POST | `/routine-logs` | premium | Mark an occurrence DONE or SKIPPED |
| PATCH | `/routine-logs/{logId}` | premium | Change status / note |
| DELETE | `/routine-logs/{logId}` | premium | Undo |
| GET | `/dashboard` | premium | Home page for a date (`?date=YYYY-MM-DD`) |
| GET | `/activity-log` | premium | Daily log drawer with emoji per entry |
| GET | `/activity-log/calendar` | premium | Per-day summary for a date range (≤ 62 days) |
| GET | `/notifications` | auth | Paginated (`?page=&limit=&unreadOnly=`) |
| GET | `/notifications/unread-count` | auth | Badge count |
| POST | `/notifications/read-all` | auth | Mark all read |
| PATCH | `/notifications/{id}/read` | auth | Mark one read |
| DELETE | `/notifications/{id}` | auth | Delete |
| POST | `/notifications/devices` | auth | Register push token |
| POST | `/notifications/devices/unregister` | auth | Remove push token |

## Routines, dates and statuses

- Routine `times` are local wall-clock times (`HH:mm`) in the routine's `timezone` (default: the
  user's). The dashboard and activity log use the user's timezone for "a day".
- Each entry has `routineId` + `scheduledFor`; send both to `POST /routine-logs` to log it.
- Status: `DONE` ✅, `SKIPPED` ⏭️, `MISSED` 😿 (no log `ROUTINE_MISSED_GRACE_MINUTES` after the
  time), `DUE` ⏰ (time passed, still in grace), `UPCOMING` 🕒.
- Times that had already passed when a routine was created are not counted as missed.

## Notifications

A scheduler runs every minute (routine reminders at `reminderMinutesBefore`, missed alerts after
the grace period) and hourly (vaccines due within 3 days, trial ending within 3 days). Alerts are
deduplicated, so several API instances can run it safely. They are stored as in-app notifications;
push delivery is a placeholder (`LogPushSender`) until a provider such as FCM is configured.
