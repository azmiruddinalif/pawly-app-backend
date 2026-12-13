// KAN-244 consult chat: history reads for every VU, plus sends when a live consultation is given.
// Chat only opens around the booked slot, so sends need CONSULTATION_ID of an open CHAT consultation
// (book a chat slot starting now in staging). Without it the scenario measures the read path only.
import { sleep } from 'k6';
import { client, data, login, ok, stages, THRESHOLDS, uuid } from './lib.js';

export const options = {
  scenarios: {
    chat: {
      executor: 'ramping-vus',
      stages: stages([
        { duration: '30s', target: 10 },
        { duration: '2m', target: 40 },
        { duration: '30s', target: 0 },
      ]),
    },
  },
  thresholds: THRESHOLDS,
};

export function setup() {
  const token = login(__ENV.LOAD_USER || 'demo_parent');
  const api = client(token);
  let consultationId = __ENV.CONSULTATION_ID;
  if (!consultationId) {
    const bookings = data(api.get('/bookings?limit=20', 'bookings/list'));
    const items = Array.isArray(bookings) ? bookings : (bookings && bookings.items) || [];
    const confirmed = items.find(
      (b) => b.mode === 'CHAT' && ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'].includes(b.status),
    );
    if (confirmed) {
      const consultation = data(
        api.get(`/bookings/${confirmed.id}/consultation`, 'consultation/by-booking'),
      );
      consultationId = consultation && consultation.id;
    }
  }
  return { token, consultationId };
}

export default function ({ token, consultationId }) {
  const api = client(token);
  ok(api.get('/bookings?limit=10', 'bookings/list'), 'bookings');
  if (!consultationId) {
    sleep(1);
    return;
  }
  const consultation = data(api.get(`/consultations/${consultationId}`, 'consultations/get'));
  ok(
    api.get(`/consultations/${consultationId}/messages?limit=30`, 'consultations/messages'),
    'history',
  );
  if (consultation && consultation.chatOpen) {
    const sent = api.post(
      `/consultations/${consultationId}/messages`,
      { clientMessageId: `k6-${uuid()}`, body: `Load test message from VU ${__VU}` },
      'consultations/send',
    );
    ok(sent, 'send', [201]);
  }
  sleep(1);
}
