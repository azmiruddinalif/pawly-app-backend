import { rmSync } from 'node:fs';
import { ENV_FILE } from './support/constants';

export default async function globalTeardown(): Promise<void> {
  const containers = globalThis.__INTEGRATION_CONTAINERS__ ?? {};
  await Promise.all([containers.postgres?.stop(), containers.redis?.stop()]);
  rmSync(ENV_FILE, { force: true });
}
