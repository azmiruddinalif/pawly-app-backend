import { randomInt } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  type Booking,
  BookingStatus,
  ConsultMode,
  ConsultationStatus,
  CouponAppliesTo,
  type Payment,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  VerificationStatus,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { commissionOf, LedgerAccounts, LedgerService } from '../payments/ledger.service';
import { captureKey, PaymentHooks, type Tx } from '../payments/payment-hooks';
import { PaymentsService } from '../payments/payments.service';
import { MedicalAccessService } from '../pets/medical-access.service';
import { PetsService } from '../pets/pets.service';
import { CouponsService } from '../promotions/coupons.service';
import { VetDirectoryService } from '../vets/vet-directory.service';
import {
  type BookingCheckoutDto,
  type BookingDto,
  type BookingQueryDto,
  type CreateBookingDto,
} from './dto/booking.dto';

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HOLD_JOB = 'bookings.expire-holds';
const REMINDER_JOB = 'bookings.reminders';
const HOUR_MS = 3_600_000;
const MODE_LABEL: Record<ConsultMode, string> = {
  [ConsultMode.CHAT]: 'chat consult',
  [ConsultMode.CLINIC_VISIT]: 'clinic visit',
  [ConsultMode.EXTERNAL]: 'appointment',
};

const bookingInclude = {
  pet: { select: { id: true, name: true, imageUrl: true } },
  vetProfile: {
    select: {
      id: true,
      userId: true,
      photoUrl: true,
      user: { select: { displayName: true, username: true } },
    },
  },
  consultation: { select: { id: true } },
} satisfies Prisma.BookingInclude;

export type BookingFull = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;

/**
 * Vet bookings (KAN-124): a slot is held for `booking.holdMinutes` while the parent pays; the
 * booking_slots primary key makes double booking impossible. Payment confirms it, opens the
 * consultation and grants the vet access to the pet's records.
 */
@Injectable()
export class BookingsService implements OnModuleInit {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly directory: VetDirectoryService,
    private readonly pets: PetsService,
    private readonly payments: PaymentsService,
    private readonly hooks: PaymentHooks,
    private readonly ledger: LedgerService,
    private readonly coupons: CouponsService,
    private readonly access: MedicalAccessService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(PaymentPurpose.BOOKING, {
      describe: async (payment) => {
        const booking = await this.prisma.booking.findUnique({
          where: { id: payment.referenceId },
          include: bookingInclude,
        });
        return booking
          ? `${MODE_LABEL[booking.mode]} with ${this.vetName(booking)} (${booking.reference})`
          : 'vet consultation';
      },
      onSucceeded: (payment, tx) => this.onPaid(payment, tx),
      onFailed: (payment) => this.onPaymentFailed(payment),
    });
    this.queue.register(HOLD_JOB, () => this.expireHolds(new Date()), { everyMs: 60_000 });
    this.queue.register(REMINDER_JOB, () => this.sendReminders(new Date()), {
      everyMs: 5 * 60_000,
    });
  }

  async create(
    workspaceId: string,
    userId: string,
    dto: CreateBookingDto,
  ): Promise<BookingCheckoutDto> {
    // A retried request (e.g. the app lost the first response) returns the booking it created
    // instead of failing with SLOT_UNAVAILABLE on the slot this user already holds.
    if (dto.idempotencyKey) {
      const replay = await this.replayCreate(userId, dto.idempotencyKey);
      if (replay) return replay;
    }
    const pet = await this.pets.findOrFail(workspaceId, dto.petId);
    const vet = await this.prisma.vetProfile.findFirst({
      where: {
        id: dto.vetProfileId,
        status: VerificationStatus.APPROVED,
        isAcceptingBookings: true,
      },
    });
    if (!vet) throw notFound('VET_NOT_FOUND', 'This vet is not taking bookings right now');
    if (vet.userId === userId) throw badRequest('CANNOT_BOOK_SELF', 'You cannot book yourself');
    if (vet.speciesTreated.length && !vet.speciesTreated.includes(pet.category.code)) {
      throw badRequest(
        'SPECIES_NOT_TREATED',
        `This vet does not treat ${pet.category.name.toLowerCase()}s`,
      );
    }

    if (dto.mode === ConsultMode.EXTERNAL) {
      if (!vet.externalBookingUrl)
        throw badRequest('EXTERNAL_NOT_OFFERED', 'This vet does not take external bookings');
      const startsAt = dto.startsAt ?? new Date();
      const booking = await this.prisma.booking.create({
        data: {
          reference: await this.newReference(),
          userId,
          workspaceId,
          petId: pet.id,
          vetProfileId: vet.id,
          mode: ConsultMode.EXTERNAL,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 30 * 60_000),
          status: BookingStatus.CONFIRMED,
          feeMinor: 0,
          reason: dto.reason,
          externalUrl: vet.externalBookingUrl,
        },
        include: bookingInclude,
      });
      await this.access.grantForBooking(pet.id, userId, vet.id, booking.id, booking.endsAt);
      return { booking: await this.toDto(booking, userId), payment: null };
    }

    if (!dto.startsAt) throw badRequest('SLOT_REQUIRED', 'Choose a time slot');
    if (!dto.provider) throw badRequest('PAYMENT_METHOD_REQUIRED', 'Choose how to pay');
    const slot = await this.directory.findSlot(vet.id, dto.mode, dto.startsAt, dto.chamberId);
    if (!slot)
      throw conflict(
        'SLOT_UNAVAILABLE',
        'That time is no longer available. Please pick another slot.',
      );

    const feeMinor = (dto.mode === ConsultMode.CHAT ? vet.chatFeeMinor : vet.visitFeeMinor) ?? 0;
    let discountMinor = 0;
    let couponCode: string | null = null;
    if (dto.couponCode && feeMinor > 0) {
      const quote = await this.coupons.quote(
        dto.couponCode,
        userId,
        CouponAppliesTo.BOOKING,
        feeMinor,
      );
      discountMinor = quote.discountMinor;
      couponCode = quote.code;
    }
    const { holdMinutes } = await this.settings.get('booking');
    const chamber = slot.chamberId
      ? await this.prisma.chamber.findUnique({ where: { id: slot.chamberId } })
      : null;

    let booking: Booking;
    try {
      booking = await this.prisma.$transaction(async (tx) => {
        const created = await tx.booking.create({
          data: {
            reference: await this.newReference(),
            userId,
            workspaceId,
            petId: pet.id,
            vetProfileId: vet.id,
            chamberId: slot.chamberId,
            clinicId: chamber?.clinicId ?? null,
            mode: dto.mode,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            status: BookingStatus.PENDING_PAYMENT,
            feeMinor,
            discountMinor,
            couponCode,
            reason: dto.reason,
            holdExpiresAt: new Date(Date.now() + holdMinutes * 60_000),
          },
        });
        // The primary key (vet, startsAt) rejects a second booking for the same slot.
        await tx.bookingSlot.create({
          data: { vetProfileId: vet.id, startsAt: slot.startsAt, bookingId: created.id },
        });
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict(
          'SLOT_UNAVAILABLE',
          'Someone just booked that slot. Please pick another time.',
        );
      }
      throw error;
    }

    let payment: Payment;
    try {
      payment = await this.payments.start({
        userId,
        purpose: PaymentPurpose.BOOKING,
        referenceId: booking.id,
        amountMinor: feeMinor - discountMinor,
        provider: dto.provider,
        idempotencyKey: dto.idempotencyKey
          ? `booking:${userId}:${dto.idempotencyKey}`
          : `booking:${booking.id}`,
        description: `Pawly ${MODE_LABEL[dto.mode]} ${booking.reference}`,
      });
    } catch (error) {
      await this.release(booking.id, BookingStatus.CANCELED, 'Payment could not start');
      throw error;
    }
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { paymentId: payment.id },
    });
    const full = await this.findFull(booking.id);
    const freshPayment = await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    return {
      booking: await this.toDto(full, userId),
      payment: this.payments.toDto(freshPayment),
    };
  }

  private async replayCreate(
    userId: string,
    idempotencyKey: string,
  ): Promise<BookingCheckoutDto | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { idempotencyKey: `booking:${userId}:${idempotencyKey}` },
    });
    if (!payment || payment.userId !== userId || payment.purpose !== PaymentPurpose.BOOKING)
      return null;
    const booking = await this.prisma.booking.findFirst({
      where: { id: payment.referenceId, userId },
      include: bookingInclude,
    });
    if (!booking) return null;
    return { booking: await this.toDto(booking, userId), payment: this.payments.toDto(payment) };
  }

  async list(userId: string, query: BookingQueryDto): Promise<BookingDto[]> {
    const now = new Date();
    const scope = query.scope ?? 'upcoming';
    const bookings = await this.prisma.booking.findMany({
      where: {
        userId,
        status: query.status,
        ...(scope === 'upcoming'
          ? {
              endsAt: { gte: now },
              status: query.status ?? {
                in: [
                  BookingStatus.PENDING_PAYMENT,
                  BookingStatus.CONFIRMED,
                  BookingStatus.IN_PROGRESS,
                ],
              },
            }
          : {}),
        ...(scope === 'past'
          ? {
              OR: [
                { endsAt: { lt: now } },
                {
                  status: {
                    in: [
                      BookingStatus.COMPLETED,
                      BookingStatus.CANCELED,
                      BookingStatus.NO_SHOW,
                      BookingStatus.EXPIRED,
                    ],
                  },
                },
              ],
            }
          : {}),
      },
      orderBy: { startsAt: scope === 'past' ? 'desc' : 'asc' },
      take: query.limit ?? 50,
      include: bookingInclude,
    });
    return Promise.all(bookings.map((booking) => this.toDto(booking, userId)));
  }

  async get(userId: string, bookingId: string): Promise<BookingDto> {
    const booking = await this.findFull(bookingId);
    if (booking.userId !== userId && booking.vetProfile.userId !== userId)
      throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    return this.toDto(booking, userId);
  }

  /** Parent cancels: full refund if more than `cancelFreeHours` ahead; vet cancels: always full refund. */
  async cancel(userId: string, bookingId: string, reason: string): Promise<BookingDto> {
    const booking = await this.findFull(bookingId);
    const byVet = booking.vetProfile.userId === userId;
    if (booking.userId !== userId && !byVet)
      throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    if (
      booking.status !== BookingStatus.CONFIRMED &&
      booking.status !== BookingStatus.PENDING_PAYMENT
    ) {
      throw badRequest('NOT_CANCELABLE', 'This booking can no longer be canceled');
    }
    const { cancelFreeHours } = await this.settings.get('booking');
    const refundable =
      byVet || booking.startsAt.getTime() - Date.now() >= cancelFreeHours * HOUR_MS;

    await this.prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.CANCELED,
          cancelReason: reason,
          canceledAt: new Date(),
          canceledByUserId: userId,
        },
      });
      await tx.bookingSlot.deleteMany({ where: { bookingId: booking.id } });
    });
    if (booking.paymentId) {
      const payment = await this.prisma.payment.findUnique({ where: { id: booking.paymentId } });
      if (payment?.status === PaymentStatus.PENDING)
        await this.payments.cancelPending(payment.id, 'Booking canceled');
      if (payment?.status === PaymentStatus.SUCCEEDED && refundable && payment.amountMinor > 0) {
        await this.payments
          .refund(
            payment.id,
            undefined,
            `Booking ${booking.reference} canceled${byVet ? ' by the vet' : ''}`,
            userId,
          )
          .catch((error: Error) =>
            this.logger.error(`Refund for booking ${booking.id} failed: ${error.message}`),
          );
      }
    }
    await this.audit.record({
      actorUserId: userId,
      action: 'booking.cancel',
      entityType: 'booking',
      entityId: booking.id,
      data: { byVet, refundable },
    });
    await this.notifyBoth(booking, 'canceled', byVet ? 'parent' : 'vet');
    return this.get(userId, booking.id);
  }

  async reschedule(
    userId: string,
    bookingId: string,
    startsAt: Date,
    chamberId?: string,
  ): Promise<BookingDto> {
    const booking = await this.findFull(bookingId);
    if (booking.userId !== userId) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    if (booking.status !== BookingStatus.CONFIRMED)
      throw badRequest('NOT_RESCHEDULABLE', 'Only confirmed bookings can be rescheduled');
    const { rescheduleMinHours } = await this.settings.get('booking');
    if (booking.startsAt.getTime() - Date.now() < rescheduleMinHours * HOUR_MS) {
      throw badRequest(
        'TOO_LATE_TO_RESCHEDULE',
        `Bookings can be moved up to ${rescheduleMinHours} hours before the start`,
      );
    }
    const slot = await this.directory.findSlot(
      booking.vetProfileId,
      booking.mode,
      startsAt,
      chamberId ?? booking.chamberId ?? undefined,
    );
    if (!slot) throw conflict('SLOT_UNAVAILABLE', 'That time is no longer available');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.bookingSlot.deleteMany({ where: { bookingId: booking.id } });
        await tx.bookingSlot.create({
          data: {
            vetProfileId: booking.vetProfileId,
            startsAt: slot.startsAt,
            bookingId: booking.id,
          },
        });
        await tx.booking.update({
          where: { id: booking.id },
          data: {
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            chamberId: slot.chamberId ?? booking.chamberId,
            rescheduledFromId: booking.id,
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('SLOT_UNAVAILABLE', 'Someone just booked that slot');
      }
      throw error;
    }
    const updated = await this.findFull(booking.id);
    await this.notifyBoth(updated, 'rescheduled', 'vet');
    return this.toDto(updated, userId);
  }

  // ─── Vet side ────────────────────────────────────────────────────────────

  async vetList(vetUserId: string, query: BookingQueryDto): Promise<BookingDto[]> {
    const vet = await this.prisma.vetProfile.findUnique({ where: { userId: vetUserId } });
    if (!vet) throw forbidden('NOT_A_VET', 'Vet profile required');
    const bookings = await this.prisma.booking.findMany({
      where: {
        vetProfileId: vet.id,
        status: query.status ?? { not: BookingStatus.PENDING_PAYMENT },
        startsAt: { gte: query.from, lt: query.to },
      },
      orderBy: { startsAt: 'asc' },
      take: query.limit ?? 100,
      include: bookingInclude,
    });
    return Promise.all(bookings.map((booking) => this.toDto(booking, vetUserId)));
  }

  async listForClinic(clinicId: string, query: BookingQueryDto): Promise<BookingDto[]> {
    const bookings = await this.prisma.booking.findMany({
      where: {
        clinicId,
        status: query.status ?? { not: BookingStatus.PENDING_PAYMENT },
        startsAt: { gte: query.from, lt: query.to },
      },
      orderBy: { startsAt: 'asc' },
      take: query.limit ?? 200,
      include: bookingInclude,
    });
    return Promise.all(bookings.map((booking) => this.toDto(booking, null)));
  }

  async markNoShow(vetUserId: string, bookingId: string): Promise<BookingDto> {
    const booking = await this.vetOwned(vetUserId, bookingId);
    if (booking.status !== BookingStatus.CONFIRMED || booking.startsAt > new Date()) {
      throw badRequest(
        'NOT_ALLOWED',
        'Only a confirmed booking that has started can be marked no-show',
      );
    }
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { status: BookingStatus.NO_SHOW },
    });
    await this.notifyBoth(booking, 'marked as no-show', 'parent');
    return this.get(vetUserId, booking.id);
  }

  /** Clinic visits (no chat) are completed by the vet after the appointment. */
  async complete(vetUserId: string, bookingId: string): Promise<BookingDto> {
    const booking = await this.vetOwned(vetUserId, bookingId);
    if (
      booking.status !== BookingStatus.CONFIRMED &&
      booking.status !== BookingStatus.IN_PROGRESS
    ) {
      throw badRequest('NOT_ALLOWED', 'This booking cannot be completed');
    }
    await this.prisma.$transaction([
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: BookingStatus.COMPLETED },
      }),
      this.prisma.consultation.updateMany({
        where: { bookingId: booking.id },
        data: { status: ConsultationStatus.ENDED, endedAt: new Date() },
      }),
    ]);
    await this.notifyBoth(booking, 'completed', 'parent');
    return this.get(vetUserId, booking.id);
  }

  // ─── Jobs ────────────────────────────────────────────────────────────────

  async expireHolds(now: Date): Promise<number> {
    const stale = await this.prisma.booking.findMany({
      where: { status: BookingStatus.PENDING_PAYMENT, holdExpiresAt: { lt: now } },
      select: { id: true, paymentId: true },
      take: 500,
    });
    for (const booking of stale) {
      if (booking.paymentId) {
        // Asks the provider first; a late success still confirms the booking.
        await this.payments.cancelPending(booking.paymentId, 'Booking hold expired');
      }
      await this.release(booking.id, BookingStatus.EXPIRED, null);
    }
    return stale.length;
  }

  async sendReminders(now: Date): Promise<number> {
    const { reminderMinutesBefore } = await this.settings.get('booking');
    let sent = 0;
    for (const minutes of reminderMinutesBefore) {
      const from = new Date(now.getTime() + (minutes - 5) * 60_000);
      const to = new Date(now.getTime() + minutes * 60_000);
      const bookings = await this.prisma.booking.findMany({
        where: {
          status: BookingStatus.CONFIRMED,
          startsAt: { gt: from, lte: to },
          mode: { not: ConsultMode.EXTERNAL },
        },
        include: bookingInclude,
      });
      for (const booking of bookings) {
        const when =
          minutes >= 120 ? `tomorrow at ${this.localTime(booking)}` : `in ${minutes} minutes`;
        const vars = {
          pet: booking.pet.name,
          mode: MODE_LABEL[booking.mode],
          vet: this.vetName(booking),
          when,
        };
        sent += await this.notifications.notifyTemplate(
          [booking.userId, booking.vetProfile.userId],
          'appointmentReminder',
          vars,
          {
            data: { bookingId: booking.id },
            dedupeKey: `booking-reminder:${booking.id}:${minutes}`,
          },
          { sms: minutes >= 120 },
        );
      }
    }
    return sent;
  }

  // ─── Payment hooks ───────────────────────────────────────────────────────

  private async onPaid(payment: Payment, tx: Tx): Promise<void> {
    const booking = await tx.booking.findUniqueOrThrow({ where: { id: payment.referenceId } });
    if (booking.status === BookingStatus.CONFIRMED) return;

    if (booking.status !== BookingStatus.PENDING_PAYMENT) {
      // The hold expired before the money arrived: re-take the slot if it is still free.
      const claimed = await tx.bookingSlot
        .create({
          data: {
            vetProfileId: booking.vetProfileId,
            startsAt: booking.startsAt,
            bookingId: booking.id,
          },
        })
        .then(() => true)
        .catch(() => false);
      if (!claimed) {
        this.logger.warn(`Paid booking ${booking.id} lost its slot; refunding`);
        setImmediate(() => {
          void this.payments
            .refund(payment.id, undefined, 'The time slot was taken before payment completed', null)
            .catch((error: Error) =>
              this.logger.error(`Auto-refund failed for ${payment.id}: ${error.message}`),
            );
        });
        return;
      }
    }

    await tx.booking.update({
      where: { id: booking.id },
      data: { status: BookingStatus.CONFIRMED, holdExpiresAt: null, paymentId: payment.id },
    });
    if (booking.mode !== ConsultMode.EXTERNAL) {
      await tx.consultation.upsert({
        where: { bookingId: booking.id },
        create: { bookingId: booking.id },
        update: {},
      });
    }
    if (booking.couponCode && booking.discountMinor > 0) {
      await this.coupons.redeem(
        tx,
        booking.couponCode,
        booking.userId,
        'booking',
        booking.id,
        booking.discountMinor,
      );
    }
    const { consultPercent } = await this.settings.get('commission');
    const commission = commissionOf(booking.feeMinor, consultPercent);
    await this.ledger.post(
      {
        kind: 'booking',
        referenceType: 'payment',
        referenceId: payment.id,
        idempotencyKey: captureKey(payment.id),
        memo: booking.reference,
        lines: [
          { account: LedgerAccounts.cash(payment.provider), debitMinor: payment.amountMinor },
          { account: LedgerAccounts.discounts, debitMinor: booking.discountMinor },
          {
            account: LedgerAccounts.vetPayable(booking.vetProfileId),
            creditMinor: booking.feeMinor - commission,
          },
          { account: LedgerAccounts.commission, creditMinor: commission },
        ],
      },
      tx,
    );

    setImmediate(() => {
      void (async () => {
        await this.access.grantForBooking(
          booking.petId,
          booking.userId,
          booking.vetProfileId,
          booking.id,
          booking.endsAt,
        );
        const full = await this.findFull(booking.id);
        await this.notifyBoth(full, 'confirmed', 'both');
        const user = await this.prisma.user.findUnique({
          where: { id: booking.userId },
          select: { email: true, language: true },
        });
        if (user?.email) {
          await this.messaging.sendEmail(user.email, 'bookingConfirmed', user.language, {
            vetName: this.vetName(full),
            mode: MODE_LABEL[full.mode],
            petName: full.pet.name,
            when: `${DateTime.fromJSDate(full.startsAt).setZone('Asia/Dhaka').toFormat('d LLL yyyy, h:mm a')} (Dhaka time)`,
            reference: full.reference,
          });
        }
      })().catch((error: Error) =>
        this.logger.warn(`Post-confirmation steps failed for ${booking.id}: ${error.message}`),
      );
    });
  }

  private async onPaymentFailed(payment: Payment): Promise<void> {
    await this.release(payment.referenceId, BookingStatus.EXPIRED, null);
  }

  private async release(
    bookingId: string,
    status: BookingStatus,
    reason: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.updateMany({
        where: { id: bookingId, status: BookingStatus.PENDING_PAYMENT },
        data: { status, cancelReason: reason, holdExpiresAt: null },
      });
      if (updated.count > 0) await tx.bookingSlot.deleteMany({ where: { bookingId } });
    });
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async vetOwned(vetUserId: string, bookingId: string): Promise<BookingFull> {
    const booking = await this.findFull(bookingId);
    if (booking.vetProfile.userId !== vetUserId)
      throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    return booking;
  }

  async findFull(bookingId: string): Promise<BookingFull> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: bookingInclude,
    });
    if (!booking) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    return booking;
  }

  private async notifyBoth(
    booking: BookingFull,
    status: string,
    who: 'parent' | 'vet' | 'both',
  ): Promise<void> {
    const when = `${DateTime.fromJSDate(booking.startsAt).setZone('Asia/Dhaka').toFormat('d LLL, h:mm a')}`;
    const owner = await this.prisma.user.findUnique({
      where: { id: booking.userId },
      select: { displayName: true, username: true },
    });
    const data = { bookingId: booking.id };
    try {
      if (who !== 'vet') {
        await this.notifications.notifyTemplate(
          [booking.userId],
          'bookingUpdate',
          { status, pet: booking.pet.name, vet: this.vetName(booking), when },
          { data, dedupeKey: `booking:${booking.id}:${status}:${booking.startsAt.getTime()}` },
        );
      }
      if (who !== 'parent') {
        await this.notifications.notifyTemplate(
          [booking.vetProfile.userId],
          'vetBookingUpdate',
          {
            status,
            pet: booking.pet.name,
            owner: owner?.displayName ?? owner?.username ?? 'Pet parent',
            when,
          },
          { data, dedupeKey: `vet-booking:${booking.id}:${status}:${booking.startsAt.getTime()}` },
        );
      }
    } catch (error) {
      this.logger.warn(`Booking notification failed: ${(error as Error).message}`);
    }
  }

  private vetName(booking: BookingFull): string {
    return booking.vetProfile.user.displayName ?? booking.vetProfile.user.username;
  }

  private localTime(booking: BookingFull): string {
    return DateTime.fromJSDate(booking.startsAt).setZone('Asia/Dhaka').toFormat('h:mm a');
  }

  private async newReference(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reference = `PB-${Array.from({ length: 6 }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join('')}`;
      if (!(await this.prisma.booking.findUnique({ where: { reference } }))) return reference;
    }
    throw new Error('Could not allocate a booking reference');
  }

  async toDto(booking: BookingFull, viewerUserId: string | null): Promise<BookingDto> {
    const [owner, chamber, review, settings] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: booking.userId },
        select: { id: true, displayName: true, username: true, avatarUrl: true },
      }),
      booking.chamberId
        ? this.prisma.chamber.findUnique({ where: { id: booking.chamberId } })
        : null,
      this.prisma.review.findUnique({ where: { bookingId: booking.id }, select: { id: true } }),
      this.settings.get('booking'),
    ]);
    const freeUntil =
      booking.status === BookingStatus.CONFIRMED
        ? new Date(booking.startsAt.getTime() - settings.cancelFreeHours * HOUR_MS)
        : null;
    return {
      id: booking.id,
      reference: booking.reference,
      status: booking.status,
      mode: booking.mode,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      pet: { id: booking.pet.id, name: booking.pet.name, photoUrl: booking.pet.imageUrl },
      vet: {
        id: booking.vetProfile.id,
        name: this.vetName(booking),
        photoUrl: booking.vetProfile.photoUrl,
      },
      owner: {
        id: booking.userId,
        name: owner?.displayName ?? owner?.username ?? 'Pet parent',
        photoUrl: owner?.avatarUrl ?? null,
      },
      chamber: chamber
        ? {
            id: chamber.id,
            name: chamber.name,
            address: chamber.address,
            latitude: chamber.latitude,
            longitude: chamber.longitude,
            phone: chamber.phone,
          }
        : null,
      feeMinor: booking.feeMinor,
      discountMinor: booking.discountMinor,
      totalMinor: booking.feeMinor - booking.discountMinor,
      currency: booking.currency,
      couponCode: booking.couponCode,
      reason: booking.reason,
      externalUrl: booking.externalUrl,
      paymentId: booking.paymentId,
      holdExpiresAt: booking.holdExpiresAt,
      consultationId: booking.consultation?.id ?? null,
      cancelReason: booking.cancelReason,
      canceledAt: booking.canceledAt,
      freeCancellationUntil: freeUntil && freeUntil > new Date() ? freeUntil : null,
      canReview:
        booking.status === BookingStatus.COMPLETED && !review && viewerUserId === booking.userId,
      createdAt: booking.createdAt,
    };
  }
}
