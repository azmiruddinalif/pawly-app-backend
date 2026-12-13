import { BookingStatus, ConsultMode, PaymentProvider, PaymentStatus, Prisma } from '@prisma/client';
import { mockPrisma, type PrismaMock } from '../../testing';
import { LedgerAccounts } from '../payments/ledger.service';
import { BookingsService } from './bookings.service';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-10T06:00:00Z');

const fullBooking = (fields: object = {}) => ({
  id: 'bk-1',
  reference: 'PB-ABC234',
  userId: 'parent',
  workspaceId: 'ws-1',
  petId: 'pet-1',
  vetProfileId: 'vp-1',
  chamberId: null,
  clinicId: null,
  mode: ConsultMode.CHAT,
  startsAt: new Date(NOW.getTime() + 48 * HOUR),
  endsAt: new Date(NOW.getTime() + 48 * HOUR + 20 * 60_000),
  status: BookingStatus.CONFIRMED,
  feeMinor: 50_000,
  discountMinor: 0,
  currency: 'BDT',
  couponCode: null,
  paymentId: 'pay-1',
  reason: null,
  externalUrl: null,
  cancelReason: null,
  canceledByUserId: null,
  canceledAt: null,
  rescheduledFromId: null,
  holdExpiresAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  pet: { id: 'pet-1', name: 'Bruno', imageUrl: null, category: { code: 'DOG', name: 'Dog' } },
  vetProfile: {
    id: 'vp-1',
    userId: 'vet-user',
    photoUrl: null,
    user: { displayName: 'Dr. Demo', username: 'demo_vet' },
  },
  consultation: { id: 'cons-1' },
  ...fields,
});

describe('BookingsService', () => {
  let prisma: PrismaMock;
  const directory = { findSlot: jest.fn() };
  const pets = { findOrFail: jest.fn() };
  const payments = {
    start: jest.fn(),
    cancelPending: jest.fn(),
    refund: jest.fn(),
    toDto: jest.fn((p: object) => p),
  };
  const hooks = { register: jest.fn() };
  const ledger = { post: jest.fn() };
  const coupons = { quote: jest.fn(), redeem: jest.fn() };
  const access = { grantForBooking: jest.fn() };
  const settings = { get: jest.fn() };
  const notifications = { notifyTemplate: jest.fn().mockResolvedValue(1) };
  const messaging = { sendEmail: jest.fn() };
  const audit = { record: jest.fn() };
  const queue = { register: jest.fn() };
  let service: BookingsService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    prisma = mockPrisma();
    settings.get.mockImplementation((key: string) =>
      Promise.resolve(
        key === 'booking'
          ? {
              holdMinutes: 15,
              cancelFreeHours: 24,
              rescheduleMinHours: 12,
              reminderMinutesBefore: [1440, 30],
            }
          : { consultPercent: 10 },
      ),
    );
    prisma.booking.findUnique.mockImplementation(({ where }: { where: { id?: string } }) =>
      Promise.resolve(where.id ? fullBooking() : null),
    );
    prisma.booking.create.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(fullBooking({ ...data, id: 'bk-new' })),
    );
    pets.findOrFail.mockResolvedValue({ id: 'pet-1', category: { code: 'DOG', name: 'Dog' } });
    prisma.vetProfile.findFirst.mockResolvedValue({
      id: 'vp-1',
      userId: 'vet-user',
      speciesTreated: ['DOG', 'CAT'],
      chatFeeMinor: 50_000,
      visitFeeMinor: 80_000,
      externalBookingUrl: null,
    });
    payments.start.mockResolvedValue({ id: 'pay-1' });
    prisma.payment.findUniqueOrThrow.mockResolvedValue({ id: 'pay-1' });
    service = new BookingsService(
      prisma as never,
      directory as never,
      pets as never,
      payments as never,
      hooks as never,
      ledger as never,
      coupons as never,
      access as never,
      settings as never,
      notifications as never,
      messaging as never,
      audit as never,
      queue as never,
    );
  });
  afterEach(() => jest.useRealTimers());

  const create = (fields: object = {}) =>
    service.create('ws-1', 'parent', {
      vetProfileId: 'vp-1',
      petId: 'pet-1',
      mode: ConsultMode.CHAT,
      startsAt: new Date(NOW.getTime() + 2 * HOUR),
      provider: PaymentProvider.MOCK,
      ...fields,
    });

  it('registers its jobs and payment hooks on start-up', () => {
    service.onModuleInit();
    expect(hooks.register).toHaveBeenCalledWith('BOOKING', expect.any(Object));
    expect(queue.register).toHaveBeenCalledTimes(2);
  });

  describe('create', () => {
    const slot = {
      startsAt: new Date(NOW.getTime() + 2 * HOUR),
      endsAt: new Date(NOW.getTime() + 2 * HOUR + 15 * 60_000),
      chamberId: null,
    };

    it('holds the slot and starts a payment for the fee minus the coupon', async () => {
      directory.findSlot.mockResolvedValue(slot);
      coupons.quote.mockResolvedValue({ discountMinor: 5_000, code: 'WELCOME' });
      await create({ couponCode: 'welcome' });

      const created = (prisma.booking.create.mock.calls[0][0] as { data: Record<string, unknown> })
        .data;
      expect(created).toMatchObject({
        status: BookingStatus.PENDING_PAYMENT,
        feeMinor: 50_000,
        discountMinor: 5_000,
        couponCode: 'WELCOME',
      });
      expect(created.holdExpiresAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
      expect(prisma.bookingSlot.create).toHaveBeenCalledWith({
        data: { vetProfileId: 'vp-1', startsAt: slot.startsAt, bookingId: 'bk-new' },
      });
      expect(payments.start).toHaveBeenCalledWith(
        expect.objectContaining({ amountMinor: 45_000, idempotencyKey: 'booking:bk-new' }),
      );
    });

    it.each([
      [
        'an unknown or unapproved vet',
        () => prisma.vetProfile.findFirst.mockResolvedValue(null),
        404,
        'VET_NOT_FOUND',
      ],
      [
        'a vet booking themselves',
        () =>
          prisma.vetProfile.findFirst.mockResolvedValue({
            id: 'vp-1',
            userId: 'parent',
            speciesTreated: [],
          }),
        400,
        'CANNOT_BOOK_SELF',
      ],
      [
        'a species the vet does not treat',
        () =>
          pets.findOrFail.mockResolvedValue({
            id: 'pet-1',
            category: { code: 'BIRD', name: 'Bird' },
          }),
        400,
        'SPECIES_NOT_TREATED',
      ],
      ['a taken slot', () => directory.findSlot.mockResolvedValue(null), 409, 'SLOT_UNAVAILABLE'],
    ])('rejects %s', async (_label, arrange, status, code) => {
      directory.findSlot.mockResolvedValue(slot);
      arrange();
      await expect(create()).rejects.toMatchObject({
        status,
        response: expect.objectContaining({ error: code }),
      });
      expect(payments.start).not.toHaveBeenCalled();
    });

    it('requires a slot and a payment method for paid modes', async () => {
      await expect(create({ startsAt: undefined })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'SLOT_REQUIRED' }),
      });
      await expect(create({ provider: undefined })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'PAYMENT_METHOD_REQUIRED' }),
      });
    });

    it('returns the original booking when a request is retried with the same idempotency key', async () => {
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        userId: 'parent',
        purpose: 'BOOKING',
        referenceId: 'bk-1',
        status: PaymentStatus.PENDING,
      });
      prisma.booking.findFirst.mockResolvedValue(fullBooking());

      const result = await create({ idempotencyKey: 'retry-1' });

      expect(prisma.payment.findUnique).toHaveBeenCalledWith({
        where: { idempotencyKey: 'booking:parent:retry-1' },
      });
      expect(prisma.booking.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'bk-1', userId: 'parent' } }),
      );
      expect(result.booking).toBeDefined();
      expect(directory.findSlot).not.toHaveBeenCalled();
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it("does not replay another user's booking for a reused idempotency key", async () => {
      directory.findSlot.mockResolvedValue(slot);
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-x',
        userId: 'someone-else',
        purpose: 'BOOKING',
        referenceId: 'bk-x',
      });
      await create({ idempotencyKey: 'retry-2' });
      expect(prisma.booking.create).toHaveBeenCalled();
    });

    it('turns a lost race on the slot key into 409 SLOT_UNAVAILABLE', async () => {
      directory.findSlot.mockResolvedValue(slot);
      prisma.bookingSlot.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 't' }),
      );
      await expect(create()).rejects.toMatchObject({ status: 409 });
    });

    it('releases the hold when the payment cannot start', async () => {
      directory.findSlot.mockResolvedValue(slot);
      payments.start.mockRejectedValue(new Error('gateway down'));
      prisma.booking.updateMany.mockResolvedValue({ count: 1 });
      await expect(create()).rejects.toThrow('gateway down');
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: BookingStatus.CANCELED }),
        }),
      );
      expect(prisma.bookingSlot.deleteMany).toHaveBeenCalled();
    });

    it('confirms external bookings immediately without payment', async () => {
      prisma.vetProfile.findFirst.mockResolvedValue({
        id: 'vp-1',
        userId: 'vet-user',
        speciesTreated: [],
        externalBookingUrl: 'https://vet.example/book',
      });
      const result = await create({ mode: ConsultMode.EXTERNAL, provider: undefined });
      expect(result.payment).toBeNull();
      expect(prisma.booking.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: BookingStatus.CONFIRMED, feeMinor: 0 }),
        }),
      );
      expect(access.grantForBooking).toHaveBeenCalled();

      prisma.vetProfile.findFirst.mockResolvedValue({
        id: 'vp-1',
        userId: 'vet-user',
        speciesTreated: [],
        externalBookingUrl: null,
      });
      await expect(create({ mode: ConsultMode.EXTERNAL })).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'EXTERNAL_NOT_OFFERED' }),
      });
    });
  });

  describe('cancel', () => {
    it('refunds a paid booking canceled more than cancelFreeHours ahead', async () => {
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.SUCCEEDED,
        amountMinor: 50_000,
      });
      payments.refund.mockResolvedValue({});
      await service.cancel('parent', 'bk-1', 'Feeling better');
      expect(prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: BookingStatus.CANCELED,
            canceledByUserId: 'parent',
          }),
        }),
      );
      expect(prisma.bookingSlot.deleteMany).toHaveBeenCalledWith({ where: { bookingId: 'bk-1' } });
      expect(payments.refund).toHaveBeenCalledWith(
        'pay-1',
        undefined,
        expect.stringContaining('canceled'),
        'parent',
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ data: { byVet: false, refundable: true } }),
      );
    });

    it('does not refund a late cancellation by the parent, but always refunds when the vet cancels', async () => {
      prisma.booking.findUnique.mockResolvedValue(
        fullBooking({ startsAt: new Date(NOW.getTime() + 2 * HOUR) }),
      );
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        status: PaymentStatus.SUCCEEDED,
        amountMinor: 50_000,
      });
      payments.refund.mockResolvedValue({});
      await service.cancel('parent', 'bk-1', 'Late');
      expect(payments.refund).not.toHaveBeenCalled();

      await service.cancel('vet-user', 'bk-1', 'Emergency');
      expect(payments.refund).toHaveBeenCalledWith(
        'pay-1',
        undefined,
        expect.stringContaining('by the vet'),
        'vet-user',
      );
    });

    it('cancels a pending payment instead of refunding', async () => {
      prisma.booking.findUnique.mockResolvedValue(
        fullBooking({ status: BookingStatus.PENDING_PAYMENT }),
      );
      prisma.payment.findUnique.mockResolvedValue({ id: 'pay-1', status: PaymentStatus.PENDING });
      await service.cancel('parent', 'bk-1', 'Changed my mind');
      expect(payments.cancelPending).toHaveBeenCalledWith('pay-1', 'Booking canceled');
    });

    it('refuses strangers and finished bookings', async () => {
      await expect(service.cancel('stranger', 'bk-1', 'x')).rejects.toMatchObject({ status: 404 });
      prisma.booking.findUnique.mockResolvedValue(fullBooking({ status: BookingStatus.COMPLETED }));
      await expect(service.cancel('parent', 'bk-1', 'x')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'NOT_CANCELABLE' }),
      });
    });
  });

  describe('reschedule', () => {
    it('moves the slot atomically', async () => {
      const newStart = new Date(NOW.getTime() + 72 * HOUR);
      directory.findSlot.mockResolvedValue({
        startsAt: newStart,
        endsAt: new Date(newStart.getTime() + 20 * 60_000),
        chamberId: null,
      });
      await service.reschedule('parent', 'bk-1', newStart);
      expect(prisma.bookingSlot.deleteMany).toHaveBeenCalledWith({ where: { bookingId: 'bk-1' } });
      expect(prisma.bookingSlot.create).toHaveBeenCalledWith({
        data: { vetProfileId: 'vp-1', startsAt: newStart, bookingId: 'bk-1' },
      });
    });

    it('refuses late, unconfirmed or foreign reschedules and taken slots', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(
        fullBooking({ startsAt: new Date(NOW.getTime() + HOUR) }),
      );
      await expect(service.reschedule('parent', 'bk-1', NOW)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'TOO_LATE_TO_RESCHEDULE' }),
      });
      prisma.booking.findUnique.mockResolvedValueOnce(
        fullBooking({ status: BookingStatus.PENDING_PAYMENT }),
      );
      await expect(service.reschedule('parent', 'bk-1', NOW)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'NOT_RESCHEDULABLE' }),
      });
      await expect(service.reschedule('vet-user', 'bk-1', NOW)).rejects.toMatchObject({
        status: 404,
      });
      directory.findSlot.mockResolvedValue(null);
      await expect(service.reschedule('parent', 'bk-1', NOW)).rejects.toMatchObject({
        status: 409,
      });
    });
  });

  describe('vet actions', () => {
    it('marks a started booking as no-show, and only then', async () => {
      prisma.booking.findUnique.mockResolvedValueOnce(
        fullBooking({ startsAt: new Date(NOW.getTime() - HOUR) }),
      );
      await service.markNoShow('vet-user', 'bk-1');
      expect(prisma.booking.update).toHaveBeenCalledWith({
        where: { id: 'bk-1' },
        data: { status: BookingStatus.NO_SHOW },
      });

      await expect(service.markNoShow('vet-user', 'bk-1')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'NOT_ALLOWED' }),
      });
      await expect(service.markNoShow('parent', 'bk-1')).rejects.toMatchObject({ status: 404 });
    });

    it('completes the booking and ends its consultation', async () => {
      await service.complete('vet-user', 'bk-1');
      expect(prisma.consultation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'ENDED' }) }),
      );
      prisma.booking.findUnique.mockResolvedValueOnce(
        fullBooking({ status: BookingStatus.CANCELED }),
      );
      await expect(service.complete('vet-user', 'bk-1')).rejects.toMatchObject({ status: 400 });
    });

    it('requires a vet profile to list vet bookings', async () => {
      prisma.vetProfile.findUnique.mockResolvedValue(null);
      await expect(service.vetList('parent', {})).rejects.toMatchObject({ status: 403 });
    });
  });

  describe('payment hooks', () => {
    const hookFor = () => {
      service.onModuleInit();
      return hooks.register.mock.calls[0][1] as {
        onSucceeded: (payment: object, tx: unknown) => Promise<void>;
        onFailed: (payment: object) => Promise<void>;
      };
    };
    const payment = {
      id: 'pay-1',
      referenceId: 'bk-1',
      provider: PaymentProvider.BKASH,
      amountMinor: 45_000,
    };

    it('confirms the booking, opens the consultation and posts the vet share to the ledger', async () => {
      prisma.booking.findUniqueOrThrow.mockResolvedValue(
        fullBooking({
          status: BookingStatus.PENDING_PAYMENT,
          feeMinor: 50_000,
          discountMinor: 5_000,
          couponCode: 'WELCOME',
        }),
      );
      await hookFor().onSucceeded(payment, prisma);
      expect(prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: BookingStatus.CONFIRMED, holdExpiresAt: null, paymentId: 'pay-1' },
        }),
      );
      expect(prisma.consultation.upsert).toHaveBeenCalled();
      expect(coupons.redeem).toHaveBeenCalledWith(
        prisma,
        'WELCOME',
        'parent',
        'booking',
        'bk-1',
        5_000,
      );
      const posting = ledger.post.mock.calls[0][0] as {
        lines: { account: string; debitMinor?: number; creditMinor?: number }[];
      };
      expect(posting.lines).toEqual([
        { account: LedgerAccounts.cash('BKASH'), debitMinor: 45_000 },
        { account: LedgerAccounts.discounts, debitMinor: 5_000 },
        { account: LedgerAccounts.vetPayable('vp-1'), creditMinor: 45_000 },
        { account: LedgerAccounts.commission, creditMinor: 5_000 },
      ]);
    });

    it('ignores a repeated success callback', async () => {
      prisma.booking.findUniqueOrThrow.mockResolvedValue(
        fullBooking({ status: BookingStatus.CONFIRMED }),
      );
      await hookFor().onSucceeded(payment, prisma);
      expect(ledger.post).not.toHaveBeenCalled();
    });

    it('refunds a late payment whose slot was taken meanwhile', async () => {
      prisma.booking.findUniqueOrThrow.mockResolvedValue(
        fullBooking({ status: BookingStatus.EXPIRED }),
      );
      prisma.bookingSlot.create.mockRejectedValue(new Error('unique'));
      payments.refund.mockResolvedValue({});
      await hookFor().onSucceeded(payment, prisma);
      await new Promise((resolve) => setImmediate(resolve));
      expect(payments.refund).toHaveBeenCalledWith(
        'pay-1',
        undefined,
        expect.stringContaining('taken'),
        null,
      );
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('releases the hold when the payment fails', async () => {
      prisma.booking.updateMany.mockResolvedValue({ count: 1 });
      await hookFor().onFailed(payment);
      expect(prisma.booking.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'bk-1', status: BookingStatus.PENDING_PAYMENT } }),
      );
    });
  });

  it('expires unpaid holds and frees their slots', async () => {
    prisma.booking.findMany.mockResolvedValue([
      { id: 'bk-1', paymentId: 'pay-1' },
      { id: 'bk-2', paymentId: null },
    ]);
    prisma.booking.updateMany.mockResolvedValue({ count: 1 });
    await expect(service.expireHolds(NOW)).resolves.toBe(2);
    expect(payments.cancelPending).toHaveBeenCalledTimes(1);
    expect(prisma.bookingSlot.deleteMany).toHaveBeenCalledTimes(2);
  });

  it('sends reminders once per window to the parent and the vet', async () => {
    prisma.booking.findMany.mockResolvedValueOnce([fullBooking()]).mockResolvedValueOnce([]);
    await expect(service.sendReminders(NOW)).resolves.toBe(1);
    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['parent', 'vet-user'],
      'appointmentReminder',
      expect.objectContaining({ when: expect.stringContaining('tomorrow') }),
      expect.objectContaining({ dedupeKey: 'booking-reminder:bk-1:1440' }),
      { sms: true },
    );
  });

  it('shows free cancellation until cancelFreeHours before the start', async () => {
    const dto = await service.get('parent', 'bk-1');
    expect(dto.freeCancellationUntil).toEqual(new Date(NOW.getTime() + 24 * HOUR));
    expect(dto.totalMinor).toBe(50_000);
    await expect(service.get('stranger', 'bk-1')).rejects.toMatchObject({ status: 404 });
  });
});
