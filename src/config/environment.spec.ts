import { LogLevel, NodeEnvironment, validateEnvironment } from './environment';

const DATABASE_URL = 'postgresql://pawly:secret@localhost:5432/pawly';
const JWT_ACCESS_SECRET = 'x'.repeat(32);
const DATA_ENCRYPTION_KEY = Buffer.alloc(32).toString('base64');

describe('validateEnvironment', () => {
  it('applies defaults and coerces numeric and boolean strings', () => {
    const environment = validateEnvironment({
      DATABASE_URL,
      JWT_ACCESS_SECRET,
      DATA_ENCRYPTION_KEY,
      PORT: '4000',
      SWAGGER_ENABLED: 'false',
      THROTTLE_LIMIT: '25',
    });

    expect(environment.NODE_ENV).toBe(NodeEnvironment.Development);
    expect(environment.PORT).toBe(4000);
    expect(environment.SWAGGER_ENABLED).toBe(false);
    expect(environment.THROTTLE_LIMIT).toBe(25);
    expect(environment.LOG_LEVEL).toBe(LogLevel.Info);
    expect(environment.REDIS_PORT).toBe(6379);
  });

  it('parses SWAGGER_ENABLED=true regardless of case', () => {
    expect(
      validateEnvironment({
        DATABASE_URL,
        JWT_ACCESS_SECRET,
        DATA_ENCRYPTION_KEY,
        SWAGGER_ENABLED: 'TRUE',
      }).SWAGGER_ENABLED,
    ).toBe(true);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => validateEnvironment({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-PostgreSQL DATABASE_URL', () => {
    expect(() => validateEnvironment({ DATABASE_URL: 'mysql://localhost/pawly' })).toThrow(
      /PostgreSQL connection string/,
    );
  });

  it('rejects an unknown NODE_ENV and an out-of-range port', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL,
        JWT_ACCESS_SECRET,
        DATA_ENCRYPTION_KEY,
        NODE_ENV: 'staging',
        PORT: '70000',
      }),
    ).toThrow(/NODE_ENV[\s\S]*PORT|PORT[\s\S]*NODE_ENV/);
  });

  it('requires a captcha secret when a captcha provider is configured', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL,
        JWT_ACCESS_SECRET,
        DATA_ENCRYPTION_KEY,
        CAPTCHA_PROVIDER: 'turnstile',
      }),
    ).toThrow(/CAPTCHA_SECRET_KEY/);
  });

  it('requires an SMTP host when the SMTP mail transport is selected', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL,
        JWT_ACCESS_SECRET,
        DATA_ENCRYPTION_KEY,
        MAIL_TRANSPORT: 'smtp',
      }),
    ).toThrow(/SMTP_HOST/);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnvironment({ DATABASE_URL, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });

  it('accepts a different previous encryption key and rejects the same one', () => {
    const previous = Buffer.alloc(32, 1).toString('base64');
    const base = { DATABASE_URL, JWT_ACCESS_SECRET, DATA_ENCRYPTION_KEY };
    expect(
      validateEnvironment({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: previous })
        .DATA_ENCRYPTION_KEY_PREVIOUS,
    ).toBe(previous);
    expect(() =>
      validateEnvironment({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_ENCRYPTION_KEY }),
    ).toThrow(/must differ/);
    expect(() => validateEnvironment({ ...base, DATA_ENCRYPTION_KEY_PREVIOUS: 'short' })).toThrow(
      /DATA_ENCRYPTION_KEY_PREVIOUS/,
    );
  });
});
