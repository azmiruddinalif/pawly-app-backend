import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { petPayload } from './support/factories';

describe('Pets and health logs (integration)', () => {
  let ctx: TestContext;
  let dogCategoryId: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    dogCategoryId = (await ctx.prisma.petCategory.findUniqueOrThrow({ where: { code: 'DOG' } })).id;
  });
  afterAll(() => closeTestContext(ctx));

  it('lists species with breeds from the reference data', async () => {
    const parent = await ctx.as('demo_parent');
    const categories = data<{ id: string; code: string }[]>(
      await parent.get('/api/v1/pet-categories').expect(200),
    );
    expect(categories.map((category) => category.code)).toEqual(
      expect.arrayContaining(['DOG', 'CAT', 'BIRD']),
    );
    const breeds = data<{ name: string }[]>(
      await parent.get(`/api/v1/pet-categories/${dogCategoryId}/breeds`).expect(200),
    );
    expect(breeds.map((breed) => breed.name)).toContain('Labrador Retriever');
  });

  it('creates, reads, updates and deletes a pet', async () => {
    const parent = await ctx.as('demo_parent');
    const created = data<{ id: string; name: string }>(
      await parent.post('/api/v1/pets').send(petPayload(dogCategoryId)).expect(201),
    );
    await parent
      .patch(`/api/v1/pets/${created.id}`)
      .send({ name: 'Renamed' })
      .expect(200)
      .expect((response) => expect(data(response)).toMatchObject({ name: 'Renamed' }));
    const list = data<{ id: string }[] | { items: { id: string }[] }>(
      await parent.get('/api/v1/pets').expect(200),
    );
    const items = Array.isArray(list) ? list : list.items;
    expect(items.map((pet) => pet.id)).toContain(created.id);

    await parent
      .delete(`/api/v1/pets/${created.id}`)
      .expect((r) => expect([200, 204]).toContain(r.status));
    await parent.get(`/api/v1/pets/${created.id}`).expect(404);
  });

  it('hides pets of other households', async () => {
    const bruno = await ctx.prisma.pet.findFirstOrThrow({ where: { name: 'Bruno' } });
    const stranger = await ctx.as('demo_parent2');
    await stranger.get(`/api/v1/pets/${bruno.id}`).expect(404);
    await stranger.patch(`/api/v1/pets/${bruno.id}`).send({ name: 'Stolen' }).expect(404);
  });

  it('validates the request body', async () => {
    const parent = await ctx.as('demo_parent');
    const response = await parent.post('/api/v1/pets').send({ name: '' }).expect(400);
    expect(response.body).toMatchObject({ success: false, error: 'VALIDATION_FAILED' });
  });
});
