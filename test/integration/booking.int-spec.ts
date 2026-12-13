import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { uniqueKey } from './support/factories';

interface Slot {
  startsAt: string;
  chamberId: string | null;
}
interface Checkout {
  booking: { id: string; status: string; reference: string };
  payment: { id: string; status: string; checkoutUrl: string | null } | null;
}

describe('Vet search and booking (integration)', () => {
  let ctx: TestContext;
  let vetId: string;
  let vet2Id: string;
  let brunoId: string;
  let miniId: string;
  let tiaId: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    const profiles = await ctx.prisma.vetProfile.findMany({ include: { user: true } });
    vetId = profiles.find((profile) => profile.user.username === 'demo_vet')!.id;
    vet2Id = profiles.find((profile) => profile.user.username === 'demo_vet2')!.id;
    const pets = await ctx.prisma.pet.findMany({
      where: { name: { in: ['Bruno', 'Mini', 'Tia'] } },
    });
    brunoId = pets.find((pet) => pet.name === 'Bruno')!.id;
    miniId = pets.find((pet) => pet.name === 'Mini')!.id;
    tiaId = pets.find((pet) => pet.name === 'Tia')!.id;
  });
  afterAll(() => closeTestContext(ctx));

  async function slots(vetProfileId: string, mode: 'CHAT' | 'CLINIC_VISIT'): Promise<Slot[]> {
    const parent = await ctx.as('demo_parent');
    return data<Slot[]>(
      await parent.get(`/api/v1/vets/${vetProfileId}/slots?mode=${mode}&days=7`).expect(200),
    );
  }

  it('finds approved vets near a point (PostGIS) and filters by species', async () => {
    const parent = await ctx.as('demo_parent');
    // Dhanmondi: demo_vet's chamber is ~0.2 km away, demo_vet2's (Gulshan) ~6 km.
    const near = data<{ items: { id: string }[] } | { id: string }[]>(
      await parent.get('/api/v1/vets?lat=23.7461&lng=90.3742&radiusKm=2&sort=distance').expect(200),
    );
    const nearIds = (Array.isArray(near) ? near : near.items).map((vet) => vet.id);
    expect(nearIds).toContain(vetId);
    expect(nearIds).not.toContain(vet2Id);

    const birds = data<{ items: { id: string }[] } | { id: string }[]>(
      await parent.get('/api/v1/vets?species=BIRD').expect(200),
    );
    const birdIds = (Array.isArray(birds) ? birds : birds.items).map((vet) => vet.id);
    expect(birdIds).toContain(vet2Id);
    expect(birdIds).not.toContain(vetId);
  });

  it('books a chat slot, pays in the sandbox and confirms the booking', async () => {
    const [slot] = await slots(vetId, 'CHAT');
    expect(slot).toBeDefined();
    const parent = await ctx.as('demo_parent');
    const checkout = data<Checkout>(
      await parent
        .post('/api/v1/bookings')
        .send({
          vetProfileId: vetId,
          petId: brunoId,
          mode: 'CHAT',
          startsAt: slot.startsAt,
          provider: 'MOCK',
          reason: 'Itchy skin',
          idempotencyKey: uniqueKey(),
        })
        .expect(201),
    );
    expect(checkout.booking.status).toBe('PENDING_PAYMENT');
    expect(checkout.payment?.checkoutUrl).toContain(`/payments/mock/${checkout.payment?.id}`);

    // The booked slot disappears from the vet's free slots.
    expect((await slots(vetId, 'CHAT')).map((free) => free.startsAt)).not.toContain(slot.startsAt);

    await parent
      .get(`/api/v1/payments/callback/mock/${checkout.payment!.id}?outcome=success`)
      .expect(303);
    const booking = data<{ status: string }>(
      await parent.get(`/api/v1/bookings/${checkout.booking.id}`).expect(200),
    );
    expect(booking.status).toBe('CONFIRMED');
  });

  it('rejects species the vet does not treat', async () => {
    const [slot] = await slots(vetId, 'CHAT');
    const parent2 = await ctx.as('demo_parent2');
    const response = await parent2
      .post('/api/v1/bookings')
      .send({
        vetProfileId: vetId,
        petId: tiaId,
        mode: 'CHAT',
        startsAt: slot.startsAt,
        provider: 'MOCK',
      })
      .expect(400);
    expect(response.body).toMatchObject({ error: 'SPECIES_NOT_TREATED' });
  });

  it('returns the original booking when the app retries with the same idempotency key', async () => {
    const all = await slots(vetId, 'CHAT');
    const slot = all[all.length - 1];
    const parent = await ctx.as('demo_parent');
    const body = {
      vetProfileId: vetId,
      petId: brunoId,
      mode: 'CHAT',
      startsAt: slot.startsAt,
      provider: 'MOCK',
      idempotencyKey: uniqueKey(),
    };
    const first = data<Checkout>(await parent.post('/api/v1/bookings').send(body).expect(201));
    const retry = await parent.post('/api/v1/bookings').send(body);
    expect(retry.status).toBeLessThan(300);
    expect(data<Checkout>(retry).booking.id).toBe(first.booking.id);
    expect(data<Checkout>(retry).payment?.id).toBe(first.payment?.id);
    await parent
      .post(`/api/v1/bookings/${first.booking.id}/cancel`)
      .send({ reason: 'Test cleanup' })
      .expect((response) => expect(response.status).toBeLessThan(300));
  });

  it('never double-books a slot, even for simultaneous requests', async () => {
    const [slot] = await slots(vet2Id, 'CLINIC_VISIT');
    const parent = await ctx.as('demo_parent');
    const parent2 = await ctx.as('demo_parent2');
    const body = (petId: string) => ({
      vetProfileId: vet2Id,
      petId,
      mode: 'CLINIC_VISIT',
      startsAt: slot.startsAt,
      chamberId: slot.chamberId,
      provider: 'MOCK',
      idempotencyKey: uniqueKey(),
    });

    const results = await Promise.all([
      parent.post('/api/v1/bookings').send(body(miniId)),
      parent2.post('/api/v1/bookings').send(body(tiaId)),
    ]);
    const statuses = results.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    const loser = results.find((response) => response.status === 409)!;
    expect(loser.body).toMatchObject({ error: 'SLOT_UNAVAILABLE' });

    const held = await ctx.prisma.bookingSlot.count({
      where: { vetProfileId: vet2Id, startsAt: new Date(slot.startsAt) },
    });
    expect(held).toBe(1);
  });

  it('releases the slot when the parent cancels', async () => {
    const [slot] = await slots(vet2Id, 'CHAT');
    const parent = await ctx.as('demo_parent');
    const checkout = data<Checkout>(
      await parent
        .post('/api/v1/bookings')
        .send({
          vetProfileId: vet2Id,
          petId: miniId,
          mode: 'CHAT',
          startsAt: slot.startsAt,
          provider: 'MOCK',
          idempotencyKey: uniqueKey(),
        })
        .expect(201),
    );
    await parent
      .post(`/api/v1/bookings/${checkout.booking.id}/cancel`)
      .send({ reason: 'Changed plans' })
      .expect((response) => expect([200, 201]).toContain(response.status));
    expect((await slots(vet2Id, 'CHAT')).map((free) => free.startsAt)).toContain(slot.startsAt);
  });
});
