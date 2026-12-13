import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { uniqueKey } from './support/factories';

interface Entry {
  id: string;
  kind: string;
  petId: string;
  type: string;
}

interface SyncResult {
  results: { idempotencyKey: string; status: string; error: string | null }[];
}

interface Today {
  pets: { petId: string; meals: number; waterMl: number }[];
}

describe('Activity logs and Today summary (integration)', () => {
  let ctx: TestContext;
  let brunoId: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    brunoId = (await ctx.prisma.pet.findFirstOrThrow({ where: { name: 'Bruno' } })).id;
  });
  afterAll(async () => {
    await ctx.prisma.activityLog.deleteMany({ where: { petId: brunoId } });
    await closeTestContext(ctx);
  });

  it('seeds species routines for the demo pets', async () => {
    expect(await ctx.prisma.routine.count({ where: { petId: brunoId } })).toBeGreaterThan(0);
  });

  it('logs an activity and counts it in the Today summary', async () => {
    const parent = await ctx.as('demo_parent');
    const before = data<Today>(await parent.get('/api/v1/logs/today').expect(200));
    const mealsBefore = before.pets.find((pet) => pet.petId === brunoId)?.meals ?? 0;

    const entry = data<Entry>(
      await parent
        .post(`/api/v1/pets/${brunoId}/logs`)
        .send({ type: 'MEAL', note: 'Integration test meal', idempotencyKey: uniqueKey() })
        .expect(201),
    );
    expect(entry).toMatchObject({ kind: 'ACTIVITY', petId: brunoId, type: 'MEAL' });

    const after = data<Today>(await parent.get('/api/v1/logs/today').expect(200));
    expect(after.pets.find((pet) => pet.petId === brunoId)?.meals).toBe(mealsBefore + 1);
    await parent.get(`/api/v1/logs/${entry.id}`).expect(200);
  });

  it('syncs offline logs once, even when the batch is replayed', async () => {
    const parent = await ctx.as('demo_parent');
    const key = `sync-${uniqueKey()}`;
    const batch = {
      logs: [{ petId: brunoId, type: 'WATER', quantity: 250, unit: 'ml', idempotencyKey: key }],
    };

    const first = data<SyncResult>(await parent.post('/api/v1/logs/sync').send(batch).expect(200));
    expect(first.results[0]).toMatchObject({ idempotencyKey: key, status: 'created' });
    const replay = data<SyncResult>(await parent.post('/api/v1/logs/sync').send(batch).expect(200));
    expect(replay.results[0]).toMatchObject({ idempotencyKey: key, status: 'duplicate' });

    expect(
      await ctx.prisma.activityLog.count({ where: { petId: brunoId, idempotencyKey: key } }),
    ).toBe(1);
  });

  it('does not let another household log activities for the pet', async () => {
    const stranger = await ctx.as('demo_parent2');
    const response = await stranger
      .post(`/api/v1/pets/${brunoId}/logs`)
      .send({ type: 'MEAL', idempotencyKey: uniqueKey() })
      .expect(404);
    expect(response.body).toMatchObject({ success: false });

    const sync = data<SyncResult>(
      await stranger
        .post('/api/v1/logs/sync')
        .send({ logs: [{ petId: brunoId, type: 'MEAL', idempotencyKey: `x-${uniqueKey()}` }] })
        .expect(200),
    );
    expect(sync.results[0].status).toBe('failed');
  });
});
