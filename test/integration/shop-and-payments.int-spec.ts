import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { uniqueKey } from './support/factories';

interface CheckoutResult {
  checkoutGroupId: string;
  orders: { id: string; status: string; sellerId: string }[];
  totalMinor: number;
  payment: { id: string; status: string };
}

describe('Shop orders, stock and payment callbacks (integration)', () => {
  let ctx: TestContext;
  let addressId: string;

  const variant = (sku: string) => ctx.prisma.productVariant.findUniqueOrThrow({ where: { sku } });

  beforeAll(async () => {
    ctx = await createTestContext();
    const parent = await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'demo_parent' } });
    addressId = (await ctx.prisma.address.findFirstOrThrow({ where: { userId: parent.id } })).id;
  });
  beforeEach(async () => {
    await (await ctx.as('demo_parent')).delete('/api/v1/cart');
  });
  afterAll(() => closeTestContext(ctx));

  it('lists the seeded catalog publicly', async () => {
    const response = await (await ctx.as('demo_parent')).get('/api/v1/shop/products').expect(200);
    expect(JSON.stringify(response.body)).toContain('Adult Dog Food (Chicken)');
  });

  it('refuses to add more than the available stock', async () => {
    const litter = await variant('DEMO-LITTER-5L');
    const response = await (
      await ctx.as('demo_parent')
    )
      .post('/api/v1/cart/items')
      .send({ variantId: litter.id, quantity: litter.stock + 1 })
      .expect(400);
    expect(response.body).toMatchObject({ error: 'INSUFFICIENT_STOCK' });
  });

  it('reserves stock at checkout and commits it when the payment succeeds', async () => {
    const parent = await ctx.as('demo_parent');
    const before = await variant('DEMO-DOGFOOD-3KG');
    await parent.post('/api/v1/cart/items').send({ variantId: before.id, quantity: 2 }).expect(201);

    const result = data<CheckoutResult>(
      await parent
        .post('/api/v1/checkout')
        .send({ addressId, provider: 'MOCK', idempotencyKey: uniqueKey() })
        .expect(201),
    );
    expect(result.orders).toHaveLength(1);
    expect(result.totalMinor).toBeGreaterThanOrEqual(2 * before.priceMinor);
    const reserved = await variant('DEMO-DOGFOOD-3KG');
    expect(reserved.reserved).toBe(before.reserved + 2);
    expect(reserved.stock).toBe(before.stock);

    await parent
      .get(`/api/v1/payments/callback/mock/${result.payment.id}?outcome=success`)
      .expect(303);

    const after = await variant('DEMO-DOGFOOD-3KG');
    expect(after.stock).toBe(before.stock - 2);
    expect(after.reserved).toBe(before.reserved);
    const order = data<{ status: string }>(
      await parent.get(`/api/v1/orders/${result.orders[0].id}`).expect(200),
    );
    expect(order.status).toBe('PAID');

    const sellerOrders = await (
      await ctx.as('demo_seller')
    )
      .get('/api/v1/seller/orders')
      .expect(200);
    expect(JSON.stringify(sellerOrders.body)).toContain(result.orders[0].id);
    // A user without a shop has no seller orders.
    await (await ctx.as('demo_parent2')).get('/api/v1/seller/orders').expect(404);
  });

  it('releases reserved stock when the payment fails', async () => {
    const parent = await ctx.as('demo_parent');
    const before = await variant('DEMO-CATTREAT-60G');
    await parent.post('/api/v1/cart/items').send({ variantId: before.id, quantity: 3 }).expect(201);
    const result = data<CheckoutResult>(
      await parent
        .post('/api/v1/checkout')
        .send({ addressId, provider: 'MOCK', idempotencyKey: uniqueKey() })
        .expect(201),
    );
    await parent
      .get(`/api/v1/payments/callback/mock/${result.payment.id}?outcome=fail`)
      .expect(303);

    const payment = data<{ status: string }>(
      await parent.get(`/api/v1/payments/${result.payment.id}`).expect(200),
    );
    expect(payment.status).toBe('FAILED');
    const after = await variant('DEMO-CATTREAT-60G');
    expect(after.stock).toBe(before.stock);
  });

  it('replays the same checkout for a repeated idempotency key', async () => {
    const parent = await ctx.as('demo_parent');
    const rope = await variant('DEMO-ROPE-M');
    await parent.post('/api/v1/cart/items').send({ variantId: rope.id, quantity: 1 }).expect(201);
    const key = uniqueKey();
    const first = data<CheckoutResult>(
      await parent
        .post('/api/v1/checkout')
        .send({ addressId, provider: 'MOCK', idempotencyKey: key }),
    );
    const second = await parent
      .post('/api/v1/checkout')
      .send({ addressId, provider: 'MOCK', idempotencyKey: key });
    expect([200, 201, 409]).toContain(second.status);
    if (second.status !== 409) {
      expect(data<CheckoutResult>(second).checkoutGroupId).toBe(first.checkoutGroupId);
    }
    const groups = await ctx.prisma.checkoutGroup.count({ where: { id: first.checkoutGroupId } });
    expect(groups).toBe(1);
  });

  it('answers a simultaneous double tap with one order', async () => {
    const parent = await ctx.as('demo_parent');
    const rope = await variant('DEMO-ROPE-M');
    await parent.post('/api/v1/cart/items').send({ variantId: rope.id, quantity: 1 }).expect(201);
    const key = uniqueKey();
    const taps = await Promise.all(
      Array.from({ length: 4 }, () =>
        parent.post('/api/v1/checkout').send({ addressId, provider: 'MOCK', idempotencyKey: key }),
      ),
    );
    const ok = taps.filter((tap) => tap.status < 300);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const groupIds = new Set(ok.map((tap) => data<CheckoutResult>(tap).checkoutGroupId));
    expect(groupIds.size).toBe(1);
    // Every answer carries the one payment, so the app can always open the checkout page.
    const paymentIds = new Set(ok.map((tap) => data<CheckoutResult>(tap).payment?.id));
    expect([...paymentIds]).toHaveLength(1);
    expect([...paymentIds][0]).toBeDefined();
    for (const tap of taps.filter((response) => response.status >= 300)) {
      expect(tap.status).toBe(409);
    }
    expect(await ctx.prisma.checkoutGroup.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('ignores a forged callback for an unknown payment', async () => {
    await (
      await ctx.as('demo_parent')
    )
      .get('/api/v1/payments/callback/mock/00000000-0000-4000-8000-000000000000?outcome=success')
      .expect(404);
  });
});
