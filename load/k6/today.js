// KAN-244 Today screen: the read-heavy home screen every parent opens first.
import { sleep } from 'k6';
import { client, login, ok, stages, THRESHOLDS } from './lib.js';

export const options = {
  scenarios: {
    today: {
      executor: 'ramping-vus',
      stages: stages([
        { duration: '30s', target: 20 },
        { duration: '2m', target: 75 },
        { duration: '30s', target: 0 },
      ]),
    },
  },
  thresholds: { ...THRESHOLDS, 'http_req_duration{name:dashboard}': ['p(95)<400'] },
};

export function setup() {
  return { tokens: ['demo_parent', 'demo_parent2'].map(login) };
}

export default function ({ tokens }) {
  const api = client(tokens[__VU % tokens.length]);
  ok(api.get('/dashboard', 'dashboard'), 'dashboard');
  ok(api.get('/logs/today', 'logs/today'), 'today summary');
  ok(api.get('/activity-log', 'activity-log'), 'activity log');
  ok(api.get('/notifications/unread-count', 'notifications/unread'), 'unread count');
  sleep(2);
}
