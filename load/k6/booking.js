// KAN-244 booking flow: vet search (PostGIS) → free slots → book → cancel (releases the slot).
// Slot collisions between virtual users are real-world contention: 409 SLOT_UNAVAILABLE is expected.
import http from 'k6/http';
import { sleep } from 'k6';
import { client, data, login, ok, pick, stages, THRESHOLDS, uuid } from './lib.js';

http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 409));

export const options = {
  scenarios: {
    booking: {
      executor: 'ramping-vus',
      stages: stages([
        { duration: '30s', target: 10 },
        { duration: '2m', target: 30 },
        { duration: '30s', target: 0 },
      ]),
    },
  },
  thresholds: { ...THRESHOLDS, 'http_req_duration{name:bookings/create}': ['p(95)<800'] },
};

export function setup() {
  return { token: login(__ENV.LOAD_USER || 'demo_parent') };
}

const list = (body) => (Array.isArray(body) ? body : (body && body.items) || []);

export default function ({ token }) {
  const api = client(token);

  const pets = data(api.get('/pets', 'pets')) || [];
  if (!pets.length) return;
  const pet = pick(pets);
  // Search for vets that treat this pet so every booking attempt is a valid one.
  const vets = list(
    data(
      api.get(
        `/vets?lat=23.7461&lng=90.3742&radiusKm=10&sort=distance&species=${pet.category.code}`,
        'vets/search',
      ),
    ),
  );
  ok({ status: vets.length ? 200 : 0 }, 'vet search returns vets');
  if (!vets.length) return;
  const vet = pick(vets);

  const slotsResponse = api.get(`/vets/${vet.id}/slots?mode=CHAT&days=7`, 'vets/slots');
  ok(slotsResponse, 'slots');
  const slots = data(slotsResponse) || [];
  if (!slots.length) return;

  const created = api.post(
    '/bookings',
    {
      vetProfileId: vet.id,
      petId: pet.id,
      mode: 'CHAT',
      startsAt: pick(slots.slice(0, 20)).startsAt,
      provider: 'MOCK',
      reason: 'Load test',
      idempotencyKey: uuid(),
    },
    'bookings/create',
  );
  ok(created, 'book', [201, 409]);
  const booking = created.status === 201 ? data(created).booking : null;

  if (booking) {
    ok(api.get(`/bookings/${booking.id}`, 'bookings/get'), 'booking detail');
    ok(
      api.post(`/bookings/${booking.id}/cancel`, { reason: 'Load test' }, 'bookings/cancel'),
      'cancel',
      [200, 201],
    );
  }
  sleep(1);
}
