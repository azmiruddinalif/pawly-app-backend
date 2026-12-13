import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Connection details written by global-setup and read by every suite. */
export const ENV_FILE = join(tmpdir(), 'pawly-integration-env.json');

/** Password of the seeded accounts in the throwaway integration database. */
export const TEST_PASSWORD = 'Integration#Pass-2026';
