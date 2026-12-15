// KAN-244 checkout flow: catalog → cart → quote → checkout (stock reservation) → failed mock payment.
// Failing the payment releases the reserved stock, so the test can run for long without emptying it.
import http from 'k6/http';
import { sleep } from 'k6';
import { client, data, login, ok, pick, stages, THRESHOLDS, uuid } from './lib.js';

http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 409));

export const options = {
  scenarios: {
    checkout: {
      executor: 'ramping-vus',
      stages: stages([
        { duration: '30s', target: 10 },
        { duration: '2m', target: 25 },
        { duration: '30s', target: 0 },
      ]),
    },
  },
  thresholds: { ...THRESHOLDS, 'http_req_duration{name:checkout}': ['p(95)<800'] },
};

export function setup() {
  const token = login(__ENV.LOAD_USER || 'demo_parent');
  const api = client(token);
  const products = data(api.get('/shop/products?limit=50', 'shop/products'));
  const items = Array.isArray(products) ? products : (products && products.items) || [];
  const variants = [];
  for (const product of items) {
    const detail = data(api.get(`/shop/products/${product.slug}`, 'shop/product'));
    for (const variant of (detail && detail.variants) || []) {
      if (variant.inStock && variant.available >= 10) variants.push(variant.id);
    }
  }
  const addresses = data(api.get('/addresses', 'addresses')) || [];
  if (!variants.length || !addresses.length)
    throw new Error('Seed data missing: run npm run db:seed');
  return { token, variants, addressId: addresses[0].id };
}

export default function ({ token, variants, addressId }) {
  const api = client(token);

  ok(api.get('/shop/products?limit=20', 'shop/products'), 'catalog');
  api.del('/cart', 'cart/clear');
  ok(
    api.post('/cart/items', { variantId: pick(variants), quantity: 1 }, 'cart/add'),
    'add to cart',
    [201],
  );
  ok(api.get(`/checkout/quote?addressId=${addressId}`, 'checkout/quote'), 'quote');

  const result = api.post(
    '/checkout',
    { addressId, provider: 'MOCK', idempotencyKey: uuid() },
    'checkout',
    // Same race as below: count CART_EMPTY (400) as expected here only, not in http_req_failed.
    { responseCallback: http.expectedStatuses({ min: 200, max: 399 }, 400, 409) },
  );
  // 409/400: another VU emptied the shared cart between add and checkout (all VUs share one account).
  ok(result, 'checkout', [201, 400, 409]);
  const payment = result.status === 201 ? data(result).payment : null;
  if (payment) {
    const callback = http.get(
      `${__ENV.BASE_URL || 'http://localhost:3000'}/api/v1/payments/callback/mock/${payment.id}?outcome=fail`,
      {
        redirects: 0,
        tags: { name: 'payments/callback' },
      },
    );
    ok(callback, 'payment callback', [303]);
  }
  sleep(1);
}
