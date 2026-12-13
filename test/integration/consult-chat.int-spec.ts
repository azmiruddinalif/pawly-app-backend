import { BookingStatus, ConsultMode } from '@prisma/client';
import { io, type Socket } from 'socket.io-client';
import { closeTestContext, createTestContext, data, type TestContext } from './support/app';

function connect(url: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(`${url}/consult`, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function emitAck<T>(socket: Socket, event: string, payload: unknown): Promise<T> {
  return socket.timeout(5000).emitWithAck(event, payload) as Promise<T>;
}

function nextEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${event}" event`)), 5000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('Consult chat over Socket.IO (integration)', () => {
  let ctx: TestContext;
  let consultationId: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    ctx = await createTestContext();
    // A confirmed chat booking that is open right now (bookings are normally created via the API;
    // see booking.int-spec.ts). The consultation row is created when the booking is confirmed.
    const parent = await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'demo_parent' } });
    const vet = await ctx.prisma.vetProfile.findFirstOrThrow({
      where: { user: { username: 'demo_vet' } },
    });
    const pet = await ctx.prisma.pet.findFirstOrThrow({ where: { name: 'Bruno' } });
    const startsAt = new Date(Date.now() - 60_000);
    const booking = await ctx.prisma.booking.create({
      data: {
        reference: `IT${Date.now().toString(36).toUpperCase()}`.slice(0, 20),
        userId: parent.id,
        workspaceId: pet.workspaceId,
        petId: pet.id,
        vetProfileId: vet.id,
        mode: ConsultMode.CHAT,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 15 * 60_000),
        status: BookingStatus.CONFIRMED,
        feeMinor: 0,
        consultation: { create: {} },
      },
      include: { consultation: true },
    });
    consultationId = booking.consultation!.id;
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await closeTestContext(ctx);
  });

  it('rejects connections without a valid token', async () => {
    const socket = io(`${ctx.url}/consult`, { transports: ['websocket'], forceNew: true });
    sockets.push(socket);
    const reason = await new Promise<string>((resolve) => socket.once('disconnect', resolve));
    expect(reason).toBe('io server disconnect');
  });

  it('delivers messages between the parent and the vet in real time', async () => {
    const parentSocket = await connect(ctx.url, await ctx.token('demo_parent'));
    const vetSocket = await connect(ctx.url, await ctx.token('demo_vet'));
    sockets.push(parentSocket, vetSocket);

    await emitAck(parentSocket, 'join', { consultationId });
    await emitAck(vetSocket, 'join', { consultationId });

    const received = nextEvent<{ body: string }>(vetSocket, 'message');
    await emitAck(parentSocket, 'message', {
      consultationId,
      body: 'Bruno keeps scratching his ear',
      clientMessageId: 'it-msg-1',
    });
    expect((await received).body).toBe('Bruno keeps scratching his ear');

    const history = data<{ items: { body: string }[] } | { body: string }[]>(
      await (
        await ctx.as('demo_vet')
      )
        .get(`/api/v1/consultations/${consultationId}/messages`)
        .expect(200),
    );
    const bodies = (Array.isArray(history) ? history : history.items).map((m) => m.body);
    expect(bodies).toContain('Bruno keeps scratching his ear');
  });

  it('keeps other users out of the room', async () => {
    const stranger = await connect(ctx.url, await ctx.token('demo_parent2'));
    sockets.push(stranger);
    const reply = await emitAck<{ status?: string; error?: string; code?: string }>(
      stranger,
      'join',
      {
        consultationId,
      },
    ).catch((error: Error) => ({ error: error.message }));
    expect(JSON.stringify(reply)).toMatch(/NOT_FOUND|error/i);
  });
});
