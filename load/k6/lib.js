// Shared helpers for the Pawly k6 load tests (KAN-244). Plain k6 JavaScript, no build step.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
export const API = `${BASE_URL}/api/v1`;

// Seeded demo accounts (prisma/seed). The password comes from the environment, never from this file.
export const PASSWORD = __ENV.LOAD_PASSWORD;

/** Release-gate targets: p95 under 500 ms and fewer than 1% unexpected errors. */
export const THRESHOLDS = {
  http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<500'],
  checks: ['rate>0.99'],
};

/** Standard load shape; override with STAGES="30s:10,1m:50,30s:0". */
export function stages(fallback) {
  if (!__ENV.STAGES) return fallback;
  return __ENV.STAGES.split(',').map((part) => {
    const [duration, target] = part.split(':');
    return { duration, target: Number(target) };
  });
}

/**
 * Logs each user in once in setup(). Login has its own strict rate limit (10/min per IP),
 * so virtual users share these tokens instead of logging in every iteration.
 */
export function login(identifier) {
  if (!PASSWORD) fail('Set LOAD_PASSWORD to the seeded demo accounts password');
  const response = http.post(
    `${API}/auth/login`,
    JSON.stringify({ identifier, password: PASSWORD }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'auth/login' },
    },
  );
  if (response.status !== 200) fail(`login ${identifier} failed: HTTP ${response.status}`);
  return response.json('data.accessToken');
}

export function client(token) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const params = (name, extra = {}) => ({ headers, tags: { name }, ...extra });
  return {
    get: (path, name, extra) => http.get(`${API}${path}`, params(name, extra)),
    post: (path, body, name, extra) =>
      http.post(
        `${API}${path}`,
        body === undefined ? null : JSON.stringify(body),
        params(name, extra),
      ),
    del: (path, name, extra) => http.del(`${API}${path}`, null, params(name, extra)),
  };
}

export function data(response) {
  try {
    return response.json('data');
  } catch {
    return undefined;
  }
}

export function ok(response, label, statuses = [200, 201]) {
  return check(response, {
    [`${label} ${statuses.join('/')}`]: (r) => statuses.includes(r.status),
  });
}

export function uuid() {
  // RFC 4122 v4 from Math.random: enough for idempotency keys in a load test.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** Same seeded data the integration tests use: Bruno and Mini (demo_parent), Tia (demo_parent2). */
export function petsOf(api) {
  const response = api.get('/pets', 'pets');
  return (data(response) || []).map((pet) => pet.id);
}
