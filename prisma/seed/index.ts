/**
 * `npm run db:seed`: adds demo accounts and data (see seed-data.ts).
 *
 * Local and test databases use the default demo password below. Shared environments (NODE_ENV
 * set to production, as on staging) must pass SEED_PASSWORD and SEED_ALLOW=true, so demo
 * accounts never land in production by accident and the staging password lives only in the
 * team password manager.
 */
import { PrismaClient } from '@prisma/client';
import { SEED_ACCOUNTS, seed } from './seed-data';

const LOCAL_DEMO_PASSWORD = 'PawlyDemo#2026';

async function main(): Promise<void> {
  const shared = process.env.NODE_ENV === 'production';
  if (shared && process.env.SEED_ALLOW !== 'true') {
    throw new Error('Refusing to seed with NODE_ENV=production. Set SEED_ALLOW=true for staging.');
  }
  const password = process.env.SEED_PASSWORD ?? (shared ? undefined : LOCAL_DEMO_PASSWORD);
  if (!password || password.length < 10) {
    throw new Error('SEED_PASSWORD (10+ characters) is required when NODE_ENV=production.');
  }

  const prisma = new PrismaClient();
  try {
    const started = Date.now();
    const result = await seed(prisma, password);
    console.log(`Seeded in ${Date.now() - started} ms:`);
    for (const account of SEED_ACCOUNTS) {
      console.log(`  ${account.username.padEnd(18)} ${account.roles.join(', ')}`);
    }
    console.log(
      `  ${Object.keys(result.pets).length} pets, ${Object.keys(result.vetProfiles).length} vets, ` +
        `1 clinic, 1 seller, ${Object.keys(result.variants).length} product variants`,
    );
    console.log(
      process.env.SEED_PASSWORD
        ? 'All accounts use SEED_PASSWORD.'
        : 'All accounts use the local demo password in prisma/seed/index.ts.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
