// Guard tests for the staging reset (KAN-242). Run: node --test scripts/staging-reset.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refuseReason } from './staging-reset.mjs';

test('allows the pawly_staging database on Neon or a local container', () => {
  assert.equal(
    refuseReason(
      'postgresql://u:p@ep-x-123.ap-southeast-1.aws.neon.tech/pawly_staging?sslmode=require',
    ),
    null,
  );
  assert.equal(refuseReason('postgres://postgres:pw@localhost:5432/pawly_staging'), null);
});

test('refuses Render hosts, where production lives', () => {
  for (const host of [
    'dpg-abc123-a',
    'dpg-abc123-a.singapore-postgres.render.com',
    'db.onrender.com',
  ]) {
    assert.match(
      refuseReason(`postgresql://u:p@${host}/pawly_staging`),
      /Render hosts the production database/,
    );
  }
});

test('refuses any database not named pawly_staging', () => {
  for (const name of ['pawly', 'pawly_db', 'neondb', 'pawly_staging_old', '']) {
    assert.match(
      refuseReason(`postgresql://u:p@ep-x.neon.tech/${name}`),
      /only "pawly_staging" can be reset/,
    );
  }
});

test('refuses a missing or malformed URL', () => {
  assert.match(refuseReason(undefined), /not set/);
  assert.match(refuseReason('not a url'), /not a valid URL/);
  assert.match(refuseReason('mysql://u:p@localhost/pawly_staging'), /postgres:\/\//);
});
