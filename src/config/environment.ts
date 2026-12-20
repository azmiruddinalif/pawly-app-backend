import { plainToInstance, Transform, type TransformFnParams } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';
import { type ConfigService } from '@nestjs/config';

export enum NodeEnvironment {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

export enum LogLevel {
  Fatal = 'fatal',
  Error = 'error',
  Warn = 'warn',
  Info = 'info',
  Debug = 'debug',
  Trace = 'trace',
  Silent = 'silent',
}

// Implicit conversion runs before @Transform and would turn the string "false" into `true`,
// so the raw source value is read instead of the already-converted one.
const toBoolean = ({ obj, key }: TransformFnParams): unknown => {
  const raw: unknown = (obj as Record<string, unknown>)[key];
  return typeof raw === 'string' ? raw.trim().toLowerCase() === 'true' : raw;
};

export enum CaptchaProvider {
  None = 'none',
  Turnstile = 'turnstile',
  Recaptcha = 'recaptcha',
  Hcaptcha = 'hcaptcha',
}

export enum SmsProvider {
  /** Writes SMS to the application log. Development only. */
  Log = 'log',
  BulkSmsBd = 'bulksmsbd',
  SslWireless = 'sslwireless',
}

export enum StorageDriver {
  Local = 'local',
  S3 = 's3',
}

export enum PushProvider {
  Log = 'log',
  Expo = 'expo',
}

export enum VirusScanner {
  None = 'none',
  ClamAv = 'clamav',
}

export enum DeliveryProvider {
  None = 'none',
  Steadfast = 'steadfast',
  Pathao = 'pathao',
}

export enum MailTransport {
  /** Writes outgoing mail to the application log. Development only. */
  Log = 'log',
  Smtp = 'smtp',
  /** Mailtrap Email Sending HTTP API (MAILTRAP_API_TOKEN); delivers to real inboxes. */
  Mailtrap = 'mailtrap',
}

export class EnvironmentVariables {
  @IsEnum(NodeEnvironment)
  NODE_ENV: NodeEnvironment = NodeEnvironment.Development;

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsString()
  @Matches(/^postgres(ql)?:\/\//, {
    message: 'DATABASE_URL must be a PostgreSQL connection string',
  })
  DATABASE_URL!: string;

  @IsString()
  REDIS_HOST: string = 'localhost';

  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number = 6379;

  @IsOptional()
  @IsString()
  REDIS_PASSWORD?: string;

  @IsInt()
  @Min(0)
  REDIS_DB: number = 0;

  /** Comma-separated list of allowed browser origins. Empty disables cross-origin access. */
  @IsString()
  CORS_ORIGINS: string = '';

  /** Number of reverse-proxy hops to trust for client IP resolution (rate limiting, audit). */
  @IsInt()
  @Min(0)
  TRUST_PROXY_HOPS: number = 0;

  @IsEnum(LogLevel)
  LOG_LEVEL: LogLevel = LogLevel.Info;

  @IsInt()
  @Min(1000)
  THROTTLE_TTL_MS: number = 60_000;

  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 100;

  @Transform(toBoolean)
  @IsBoolean()
  SWAGGER_ENABLED: boolean = false;

  /** Absolute base URL clients use to reach this API; used to build uploaded file URLs. */
  @IsString()
  PUBLIC_BASE_URL: string = 'http://localhost:3000';

  // ─── Authentication ────────────────────────────────────────────────────────

  @IsString()
  @MinLength(32, { message: 'JWT_ACCESS_SECRET must be at least 32 characters' })
  JWT_ACCESS_SECRET!: string;

  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL_SECONDS: number = 900;

  @IsInt()
  @Min(1)
  REFRESH_TOKEN_TTL_DAYS: number = 30;

  @IsInt()
  @Min(60)
  OTP_TTL_SECONDS: number = 600;

  @IsInt()
  @Min(0)
  OTP_RESEND_COOLDOWN_SECONDS: number = 60;

  @IsInt()
  @Min(1)
  OTP_MAX_ATTEMPTS: number = 5;

  /** Comma-separated OAuth client IDs (web, iOS, Android) accepted as Google ID token audiences. */
  @IsString()
  GOOGLE_CLIENT_IDS: string = '';

  @IsEnum(CaptchaProvider)
  CAPTCHA_PROVIDER: CaptchaProvider = CaptchaProvider.None;

  @IsOptional()
  @IsString()
  CAPTCHA_SECRET_KEY?: string;

  // ─── Admin panel ───────────────────────────────────────────────────────────

  /**
   * The default Super admin, created (or repaired) at startup. It cannot be demoted, suspended or
   * have its 2FA reset by anyone else. Its password is only used when the account is created.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() || undefined : value,
  )
  @IsEmail({}, { message: 'SUPER_ADMIN_EMAIL must be an email address' })
  SUPER_ADMIN_EMAIL?: string;

  /** Same rules as sign-up: 8-128 characters with a letter and a number. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === '' ? undefined : value))
  @IsString()
  @Length(8, 128, { message: 'SUPER_ADMIN_PASSWORD must be 8-128 characters' })
  @Matches(/(?=.*[A-Za-z])(?=.*\d)/, {
    message: 'SUPER_ADMIN_PASSWORD must contain at least one letter and one number',
  })
  SUPER_ADMIN_PASSWORD?: string;

  /** Base URL of the admin panel, for links in access-request and invitation emails. */
  @IsString()
  @Matches(/^https?:\/\/[^\s]+$/, { message: 'ADMIN_PANEL_URL must be an http(s) URL' })
  ADMIN_PANEL_URL: string = 'http://localhost:5173';

  // ─── Mail ──────────────────────────────────────────────────────────────────

  @IsEnum(MailTransport)
  MAIL_TRANSPORT: MailTransport = MailTransport.Log;

  @IsString()
  MAIL_FROM: string = 'Pawly <no-reply@pawly.app>';

  @IsOptional()
  @IsString()
  SMTP_HOST?: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT: number = 587;

  @Transform(toBoolean)
  @IsBoolean()
  SMTP_SECURE: boolean = false;

  @IsOptional()
  @IsString()
  SMTP_USER?: string;

  @IsOptional()
  @IsString()
  SMTP_PASSWORD?: string;

  /** Mailtrap Email Sending API token, for MAIL_TRANSPORT=mailtrap. */
  @IsOptional()
  @IsString()
  MAILTRAP_API_TOKEN?: string;

  @IsString()
  @Matches(/^https:\/\/[^\s]+$/, { message: 'MAILTRAP_API_URL must be an https URL' })
  MAILTRAP_API_URL: string = 'https://send.api.mailtrap.io/api/send';

  // ─── Product ───────────────────────────────────────────────────────────────

  @IsInt()
  @Min(1)
  TRIAL_DAYS: number = 15;

  /** Directory where uploaded pet images are written. */
  @IsString()
  UPLOAD_DIR: string = 'uploads';

  /** Minutes after a routine's scheduled time before it counts as missed. */
  @IsInt()
  @Min(1)
  ROUTINE_MISSED_GRACE_MINUTES: number = 60;

  @Transform(toBoolean)
  @IsBoolean()
  NOTIFICATION_SCHEDULER_ENABLED: boolean = true;

  @IsInt()
  @Min(1)
  ACCOUNT_DELETION_GRACE_DAYS: number = 30;

  /** AES-256-GCM key for sensitive fields (KYC, payout accounts): 32 bytes, base64. */
  @IsString()
  @Matches(/^[A-Za-z0-9+/]{43}=$/, {
    message: 'DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded',
  })
  DATA_ENCRYPTION_KEY!: string;

  /**
   * The key being rotated out. Values it encrypted can still be read while
   * `npm run data-key:rotate` re-encrypts them with DATA_ENCRYPTION_KEY; remove it afterwards.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9+/]{43}=$/, {
    message: 'DATA_ENCRYPTION_KEY_PREVIOUS must be 32 bytes, base64-encoded',
  })
  DATA_ENCRYPTION_KEY_PREVIOUS?: string;

  // ─── Sign-in providers ─────────────────────────────────────────────────────

  /** Comma-separated Apple Services IDs / bundle IDs accepted as identity token audiences. */
  @IsString()
  APPLE_CLIENT_IDS: string = '';

  // ─── SMS ───────────────────────────────────────────────────────────────────

  @IsEnum(SmsProvider)
  SMS_PROVIDER: SmsProvider = SmsProvider.Log;

  @IsOptional()
  @IsString()
  SMS_API_KEY?: string;

  @IsOptional()
  @IsString()
  SMS_SENDER_ID?: string;

  /** Optional override of the provider API URL (sandbox / test mode). */
  @IsOptional()
  @IsString()
  SMS_API_URL?: string;

  /** Shared secret expected on the delivery-report webhook (?token=). */
  @IsOptional()
  @IsString()
  SMS_WEBHOOK_TOKEN?: string;

  // ─── Object storage ────────────────────────────────────────────────────────

  @IsEnum(StorageDriver)
  STORAGE_DRIVER: StorageDriver = StorageDriver.Local;

  @IsOptional()
  @IsString()
  S3_REGION?: string;

  /** Custom endpoint for S3-compatible providers (Cloudflare R2, DigitalOcean Spaces, MinIO). */
  @IsOptional()
  @IsString()
  S3_ENDPOINT?: string;

  @IsOptional()
  @IsString()
  S3_ACCESS_KEY_ID?: string;

  @IsOptional()
  @IsString()
  S3_SECRET_ACCESS_KEY?: string;

  @IsOptional()
  @IsString()
  S3_PUBLIC_BUCKET?: string;

  /** Medical, KYC and export files. Never publicly readable. */
  @IsOptional()
  @IsString()
  S3_PRIVATE_BUCKET?: string;

  @Transform(toBoolean)
  @IsBoolean()
  S3_FORCE_PATH_STYLE: boolean = false;

  /** CDN in front of the public bucket, e.g. https://cdn.pawly.app */
  @IsOptional()
  @IsString()
  CDN_BASE_URL?: string;

  @IsInt()
  @Min(1)
  MAX_UPLOAD_MB: number = 10;

  @IsEnum(VirusScanner)
  VIRUS_SCANNER: VirusScanner = VirusScanner.None;

  @IsString()
  CLAMAV_HOST: string = 'localhost';

  @IsInt()
  CLAMAV_PORT: number = 3310;

  // ─── Push ──────────────────────────────────────────────────────────────────

  @IsEnum(PushProvider)
  PUSH_PROVIDER: PushProvider = PushProvider.Log;

  @IsOptional()
  @IsString()
  EXPO_ACCESS_TOKEN?: string;

  // ─── Payments ──────────────────────────────────────────────────────────────

  /** Where the provider sends the customer after paying (app deep link or web page). */
  @IsString()
  PAYMENT_RETURN_URL: string = 'pawly://payments/result';

  /** Enables the MOCK provider. Refused in production. */
  @Transform(toBoolean)
  @IsBoolean()
  PAYMENT_MOCK_ENABLED: boolean = true;

  @IsString()
  BKASH_BASE_URL: string = 'https://tokenized.sandbox.bka.sh/v1.2.0-beta';

  @IsOptional()
  @IsString()
  BKASH_APP_KEY?: string;

  @IsOptional()
  @IsString()
  BKASH_APP_SECRET?: string;

  @IsOptional()
  @IsString()
  BKASH_USERNAME?: string;

  @IsOptional()
  @IsString()
  BKASH_PASSWORD?: string;

  @IsString()
  NAGAD_BASE_URL: string = 'http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0';

  @IsOptional()
  @IsString()
  NAGAD_MERCHANT_ID?: string;

  /** PEM (\\n-escaped) merchant private key. */
  @IsOptional()
  @IsString()
  NAGAD_MERCHANT_PRIVATE_KEY?: string;

  /** PEM (\\n-escaped) Nagad public key. */
  @IsOptional()
  @IsString()
  NAGAD_PUBLIC_KEY?: string;

  /** Public IPv4 of this server, sent to Nagad in X-KM-IP-V4 (must be whitelisted by Nagad). */
  @IsOptional()
  @IsString()
  NAGAD_SERVER_IP: string = '127.0.0.1';

  @IsOptional()
  @IsString()
  SSLCOMMERZ_STORE_ID?: string;

  @IsOptional()
  @IsString()
  SSLCOMMERZ_STORE_PASSWORD?: string;

  @Transform(toBoolean)
  @IsBoolean()
  SSLCOMMERZ_SANDBOX: boolean = true;

  // ─── Delivery ──────────────────────────────────────────────────────────────

  @IsEnum(DeliveryProvider)
  DELIVERY_PROVIDER: DeliveryProvider = DeliveryProvider.None;

  @IsOptional()
  @IsString()
  STEADFAST_API_KEY?: string;

  @IsOptional()
  @IsString()
  STEADFAST_SECRET_KEY?: string;

  @IsString()
  STEADFAST_BASE_URL: string = 'https://portal.packzy.com/api/v1';

  @IsString()
  PATHAO_BASE_URL: string = 'https://courier-api-sandbox.pathao.com';

  @IsOptional()
  @IsString()
  PATHAO_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  PATHAO_CLIENT_SECRET?: string;

  @IsOptional()
  @IsString()
  PATHAO_USERNAME?: string;

  @IsOptional()
  @IsString()
  PATHAO_PASSWORD?: string;

  @IsOptional()
  @IsInt()
  PATHAO_STORE_ID?: number;

  /** Shared secret expected on delivery webhooks. */
  @IsOptional()
  @IsString()
  DELIVERY_WEBHOOK_TOKEN?: string;

  // ─── Monitoring ────────────────────────────────────────────────────────────

  @IsOptional()
  @IsString()
  SENTRY_DSN?: string;

  @IsOptional()
  @IsString()
  SENTRY_ENVIRONMENT?: string;

  @IsInt()
  @Min(0)
  @Max(100)
  SENTRY_TRACES_SAMPLE_PERCENT: number = 10;

  /** Bearer token for GET /api/metrics (Prometheus). Empty disables the endpoint. */
  @IsOptional()
  @IsString()
  METRICS_TOKEN?: string;
}

function crossFieldErrors(environment: EnvironmentVariables): string[] {
  const errors: string[] = [];
  if (environment.CAPTCHA_PROVIDER !== CaptchaProvider.None && !environment.CAPTCHA_SECRET_KEY) {
    errors.push('  - CAPTCHA_SECRET_KEY: required when CAPTCHA_PROVIDER is not "none"');
  }
  if (environment.MAIL_TRANSPORT === MailTransport.Smtp && !environment.SMTP_HOST) {
    errors.push('  - SMTP_HOST: required when MAIL_TRANSPORT is "smtp"');
  }
  if (environment.MAIL_TRANSPORT === MailTransport.Mailtrap && !environment.MAILTRAP_API_TOKEN) {
    errors.push('  - MAILTRAP_API_TOKEN: required when MAIL_TRANSPORT is "mailtrap"');
  }
  if (environment.NODE_ENV === NodeEnvironment.Production && environment.PAYMENT_MOCK_ENABLED) {
    errors.push('  - PAYMENT_MOCK_ENABLED: must be false in production');
  }
  if (environment.DATA_ENCRYPTION_KEY_PREVIOUS === environment.DATA_ENCRYPTION_KEY) {
    errors.push('  - DATA_ENCRYPTION_KEY_PREVIOUS: must differ from DATA_ENCRYPTION_KEY');
  }
  if (environment.SMS_PROVIDER !== SmsProvider.Log && !environment.SMS_API_KEY) {
    errors.push('  - SMS_API_KEY: required when SMS_PROVIDER is not "log"');
  }
  if (
    environment.STORAGE_DRIVER === StorageDriver.S3 &&
    !(environment.S3_PUBLIC_BUCKET && environment.S3_PRIVATE_BUCKET && environment.S3_REGION)
  ) {
    errors.push('  - S3_*: S3_REGION, S3_PUBLIC_BUCKET and S3_PRIVATE_BUCKET are required for s3');
  }
  return errors;
}

export type AppConfigService = ConfigService<EnvironmentVariables, true>;

export function validateEnvironment(config: Record<string, unknown>): EnvironmentVariables {
  // On Render the service's public URL is injected as RENDER_EXTERNAL_URL.
  if (!config.PUBLIC_BASE_URL && typeof config.RENDER_EXTERNAL_URL === 'string') {
    config = { ...config, PUBLIC_BASE_URL: config.RENDER_EXTERNAL_URL };
  }
  const environment = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
    exposeDefaultValues: true,
  });
  const errors = validateSync(environment);

  const details = [
    ...errors.map(
      (error) => `  - ${error.property}: ${Object.values(error.constraints ?? {}).join(', ')}`,
    ),
    ...crossFieldErrors(environment),
  ];

  if (details.length > 0) {
    throw new Error(`Invalid environment configuration:\n${details.join('\n')}`);
  }

  return environment;
}
