#!/usr/bin/env node
/**
 * Resets staging to the known seed state (KAN-242): drops every table, reapplies all
 * migrations, reseeds the demo accounts, then checks the result.
 *
 *   npm run staging:reset   (reads STAGING_DATABASE_URL and SEED_PASSWORD from .env.staging or the env)
 *
 * Or run the "Reset staging" workflow in GitHub Actions, which uses the staging secrets.
 *
 * Guards, because this deletes all data in the target database:
 * - the database must be named pawly_staging;
 * - the host must not be Render (production lives there);
 * - SEED_PASSWORD (10+ characters) is required, so staging never gets the public demo password.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const STAGING_DATABASE = 'pawly_staging';
const PRODUCTION_HOST = /(^|\.)(render\.com|onrender\.com)$|^dpg-/i;

/** Returns why this URL must not be reset, or null when it is a staging database. */
export function refuseReason(rawUrl) {
  if (!rawUrl) return 'STAGING_DATABASE_URL is not set.';
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'STAGING_DATABASE_URL is not a valid URL.';
  }
  if (!/^postgres(ql)?:$/.test(url.protocol))
    return 'STAGING_DATABASE_URL must be a postgres:// URL.';
  if (PRODUCTION_HOST.test(url.hostname)) {
    return `Refusing to reset ${url.hostname}: Render hosts the production database.`;
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (database !== STAGING_DATABASE) {
    return `Refusing to reset database "${database}": only "${STAGING_DATABASE}" can be reset.`;
  }
  return null;
}

function run(label, command, env) {
  console.log(`\n> ${label}`);
  const result = spawnSync(command, { stdio: 'inherit', shell: true, env });
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status}).`);
}

async function verify(env) {
  process.env.DATABASE_URL = env.DATABASE_URL;
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const users = await prisma.user.count();
    const seeded = await prisma.user.count({ where: { email: { endsWith: '@pawly.test' } } });
    console.log(`\nStaging now has ${users} users, ${seeded} of them seed accounts.`);
    if (seeded === 0 || users !== seeded) {
      throw new Error('Staging is not in the seed state after the reset.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const url = process.env.STAGING_DATABASE_URL;
  const reason = refuseReason(url);
  if (reason) throw new Error(reason);
  const password = process.env.SEED_PASSWORD;
  if (!password || password.length < 10) {
    throw new Error('SEED_PASSWORD (10+ characters, from the team password manager) is required.');
  }

  const host = new URL(url).hostname;
  console.log(`Resetting ${STAGING_DATABASE} on ${host}. All data in it will be replaced.`);
  const env = { ...process.env, DATABASE_URL: url, NODE_ENV: 'production', SEED_ALLOW: 'true' };
  const started = Date.now();
  run(
    'Drop everything and reapply migrations',
    'npx prisma migrate reset --force --skip-seed --skip-generate',
    env,
  );
  run('Seed demo data', 'npm run db:seed', env);
  await verify(env);
  console.log(`Staging reset in ${Math.round((Date.now() - started) / 1000)} s.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`\n${error.message}`);
    process.exit(1);
  });
}
