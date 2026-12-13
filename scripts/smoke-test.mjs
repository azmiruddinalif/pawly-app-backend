#!/usr/bin/env node
/**
 * Post-deploy smoke test (KAN-239). No dependencies: Node 22 fetch only.
 *
 *   node scripts/smoke-test.mjs https://pawly-api-1242.onrender.com
 *
 * Environment:
 *   EXPECT_COMMIT   wait until /api/health/live reports this commit (the new build is serving)
 *   WAIT_SECONDS    how long to wait for the expected build (default 900: free instances cold-start)
 *   SMOKE_USERNAME / SMOKE_PASSWORD   optional seeded account to check sign-in and a private route
 */
const base = (process.argv[2] ?? process.env.SMOKE_BASE_URL ?? '').replace(/\/+$/, '');
if (!base) {
  console.error('Usage: node scripts/smoke-test.mjs <base-url>');
  process.exit(2);
}
const expectCommit = process.env.EXPECT_COMMIT?.trim();
const waitSeconds = Number(process.env.WAIT_SECONDS ?? 900);

const results = [];
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, detail: error.message });
  }
}

async function getJson(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

function expectStatus(result, status, path) {
  if (result.status !== status) {
    throw new Error(`${path}: expected ${status}, got ${result.status} ${JSON.stringify(result.body)?.slice(0, 200)}`);
  }
}

// 1. Wait for the right build to be live (cold starts and Render builds take a few minutes).
await check('live (expected build)', async () => {
  const deadline = Date.now() + waitSeconds * 1000;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const { status, body } = await getJson('/api/health/live');
      const commit = body?.data?.commit ?? null;
      if (status === 200 && (!expectCommit || (commit && expectCommit.startsWith(commit.slice(0, 7))) || commit === expectCommit)) {
        return `version ${body.data.version}, commit ${commit ?? 'unknown'}`;
      }
      last = `status ${status}, commit ${commit}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  throw new Error(`build ${expectCommit ?? ''} not live after ${waitSeconds}s (${last})`);
});

await check('ready (database + redis)', async () => {
  const result = await getJson('/api/health/ready');
  expectStatus(result, 200, '/api/health/ready');
  return JSON.stringify(result.body.data.info);
});

await check('OpenAPI document', async () => {
  const result = await getJson('/api/docs-json');
  expectStatus(result, 200, '/api/docs-json');
  const paths = Object.keys(result.body.paths ?? {}).length;
  if (paths < 200) throw new Error(`only ${paths} paths`);
  return `${paths} paths`;
});

for (const path of ['/api/v1/app/config', '/api/v1/shop/categories']) {
  await check(`GET ${path}`, async () => {
    const result = await getJson(path);
    expectStatus(result, 200, path);
    return 'ok';
  });
}

await check('private route requires a token', async () => {
  const result = await getJson('/api/v1/users/me');
  expectStatus(result, 401, '/api/v1/users/me');
  return 'ok';
});

if (process.env.SMOKE_USERNAME && process.env.SMOKE_PASSWORD) {
  await check('sign in and read profile', async () => {
    const login = await getJson('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: process.env.SMOKE_USERNAME, password: process.env.SMOKE_PASSWORD }),
    });
    expectStatus(login, 200, '/api/v1/auth/login');
    const me = await getJson('/api/v1/users/me', {
      headers: { Authorization: `Bearer ${login.body.data.accessToken}` },
    });
    expectStatus(me, 200, '/api/v1/users/me');
    return me.body.data.username;
  });
}

const width = Math.max(...results.map((result) => result.name.length));
for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name.padEnd(width)}  ${String(result.ms).padStart(6)} ms  ${result.detail ?? ''}`);
}
const failed = results.filter((result) => !result.ok).length;
console.log(failed ? `\n${failed} check(s) failed against ${base}` : `\nAll ${results.length} checks passed against ${base}`);
process.exit(failed ? 1 : 0);
