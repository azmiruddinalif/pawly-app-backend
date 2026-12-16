/**
 * Re-encrypts every encrypted column with DATA_ENCRYPTION_KEY after a key rotation.
 *
 *   DATABASE_URL=... DATA_ENCRYPTION_KEY=<new> DATA_ENCRYPTION_KEY_PREVIOUS=<old> \
 *     npm run data-key:rotate -- [--dry-run]
 *
 * Safe to run more than once: values already on the new key are skipped. It stops on the first
 * value neither key can decrypt, before changing that row. See docs/SECURITY.md, "Secret rotation".
 */
import { PrismaClient } from '@prisma/client';
import { FieldCipher } from '../src/common/security/field-cipher';
import { validateEnvironment, type AppConfigService } from '../src/config/environment';

const ENCRYPTED_SELLER_COLUMNS = ['tradeLicenseNoEnc', 'nidNumberEnc', 'payoutAccountEnc'] as const;
const BATCH_SIZE = 200;

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const environment = validateEnvironment(process.env);
  if (!environment.DATA_ENCRYPTION_KEY_PREVIOUS) {
    throw new Error('Set DATA_ENCRYPTION_KEY_PREVIOUS to the key being rotated out');
  }
  const config = {
    get: (key: keyof typeof environment) => environment[key],
  } as unknown as AppConfigService;
  const cipher = new FieldCipher(config);
  const prisma = new PrismaClient();

  let scanned = 0;
  let updated = 0;
  try {
    let cursor: string | undefined;
    for (;;) {
      const sellers = await prisma.seller.findMany({
        select: { id: true, tradeLicenseNoEnc: true, nidNumberEnc: true, payoutAccountEnc: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      if (sellers.length === 0) break;

      for (const seller of sellers) {
        scanned += 1;
        const data: Partial<Record<(typeof ENCRYPTED_SELLER_COLUMNS)[number], string>> = {};
        for (const column of ENCRYPTED_SELLER_COLUMNS) {
          const rotated = cipher.reencrypt(seller[column]);
          if (rotated) data[column] = rotated;
        }
        if (Object.keys(data).length === 0) continue;
        updated += 1;
        if (!dryRun) await prisma.seller.update({ where: { id: seller.id }, data });
      }
      cursor = sellers[sellers.length - 1].id;
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(`${dryRun ? '[dry run] ' : ''}sellers scanned: ${scanned}, re-encrypted: ${updated}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
