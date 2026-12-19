import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ENV_FILE } from './support/constants';

const services = JSON.parse(readFileSync(ENV_FILE, 'utf8')) as Record<string, string>;
Object.assign(process.env, services);

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.SWAGGER_ENABLED = 'false';
// Fresh per run: tokens are only ever signed and verified inside this test process.
process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
process.env.DATA_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
process.env.PAYMENT_MOCK_ENABLED = 'true';
process.env.NOTIFICATION_SCHEDULER_ENABLED = 'false';
process.env.MAIL_TRANSPORT = 'log';
process.env.THROTTLE_LIMIT = '10000';
process.env.UPLOAD_DIR = 'tmp/integration-uploads';
// The seeded demo_superadmin plays the default Super admin; it already exists, so no password.
process.env.SUPER_ADMIN_EMAIL = 'superadmin@pawly.test';
process.env.ADMIN_PANEL_URL = 'https://admin.pawly.test';
