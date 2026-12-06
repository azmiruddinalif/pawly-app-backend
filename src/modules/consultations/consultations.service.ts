import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  BookingStatus,
  ConsultationStatus,
  ConsultMode,
  type ConsultMessage,
  FilePurpose,
  HealthRecordType,
  Prisma,
  type Prescription,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { PawlyPdf } from '../../infrastructure/pdf/pdf-document';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { type BookingFull, BookingsService } from '../bookings/bookings.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type HealthRecordDto } from '../pets/dto/health-record.dto';
import { HealthRecordsService } from '../pets/health-records.service';
import { MedicalAccessService } from '../pets/medical-access.service';
import { CONSULT_NAMESPACE, ConsultEventsService } from './consult-events.service';
import {
  type ConsultationDto,
  type ConsultMessageDto,
  type CreatePrescriptionDto,
  type EndConsultationDto,
  type MessageQueryDto,
  type PrescriptionDto,
  type PrescriptionItemDto,
  type SendMessageDto,
} from './dto/consultation.dto';

/** Chat opens this long before the booked start. */
const OPEN_BEFORE_MS = 15 * 60_000;
/** After the booked end the chat stays open until the vet ends it, at most this long. */
const GRACE_AFTER_MS = 2 * 60 * 60_000;
const FOLLOW_UP_JOB = 'consultations.follow-up';
const PUSH_DEDUPE_MS = 5 * 60_000;
const ZONE = 'Asia/Dhaka';

interface Participant {
  booking: BookingFull;
  consultationId: string;
  isVet: boolean;
}

/**
 * Consultations (KAN-125): live chat between the pet parent (and household) and the vet, opened
 * from a confirmed CHAT booking. The vet ends it with a summary, may issue prescriptions (PDF), and
 * both are written to the pet's health timeline.
 */
@Injectable()
export class ConsultationsService implements OnModuleInit {
  private readonly logger = new Logger(ConsultationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly files: FilesService,
    private readonly health: HealthRecordsService,
    private readonly access: MedicalAccessService,
    private readonly notifications: NotificationsService,
    private readonly events: ConsultEventsService,
    private readonly queue: QueueService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.queue.register<{ consultationId: string }>(FOLLOW_UP_JOB, (data) =>
      this.sendFollowUp(data.consultationId),
    );
  }

  // ─── Access ──────────────────────────────────────────────────────────────

  /** Parent who booked, any member of the booking's household, or the vet. */
  async participant(userId: string, consultationId: string): Promise<Participant> {
    const consultation = await this.prisma.consultation.findUnique({
      where: { id: consultationId },
      select: { id: true, bookingId: true },
    });
    if (!consultation) throw notFound('CONSULTATION_NOT_FOUND', 'Consultation not found');
    const booking = await this.bookings.findFull(consultation.bookingId);
    const isVet = booking.vetProfile.userId === userId;
    if (!isVet && booking.userId !== userId) {
      const member = await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: booking.workspaceId, userId } },
      });
      if (!member) throw notFound('CONSULTATION_NOT_FOUND', 'Consultation not found');
    }
    return { booking, consultationId: consultation.id, isVet };
  }

  private chatOpen(booking: BookingFull, status: ConsultationStatus, now = Date.now()): boolean {
    if (booking.mode !== ConsultMode.CHAT || status === ConsultationStatus.ENDED) return false;
    if (booking.status !== BookingStatus.CONFIRMED && booking.status !== BookingStatus.IN_PROGRESS)
      return false;
    return (
      now >= booking.startsAt.getTime() - OPEN_BEFORE_MS &&
      now <= booking.endsAt.getTime() + GRACE_AFTER_MS
    );
  }

  // ─── Reads ───────────────────────────────────────────────────────────────

  async get(userId: string, consultationId: string): Promise<ConsultationDto> {
    const { booking, isVet } = await this.participant(userId, consultationId);
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
      include: { prescriptions: { orderBy: { createdAt: 'asc' } } },
    });
    return {
      id: consultation.id,
      status: consultation.status,
      booking: await this.bookings.toDto(booking, userId),
      parentJoinedAt: consultation.parentJoinedAt,
      startedAt: consultation.startedAt,
      endedAt: consultation.endedAt,
      summary: consultation.summary,
      followUpInDays: consultation.followUpInDays,
      followUpNote: consultation.followUpNote,
      prescriptions: await Promise.all(
        consultation.prescriptions.map((rx) => this.prescriptionDto(rx, booking)),
      ),
      chatOpen: this.chatOpen(booking, consultation.status),
      isVet,
      socketNamespace: CONSULT_NAMESPACE,
    };
  }

  async getByBooking(userId: string, bookingId: string): Promise<ConsultationDto> {
    const consultation = await this.prisma.consultation.findUnique({
      where: { bookingId },
      select: { id: true },
    });
    if (!consultation)
      throw notFound(
        'CONSULTATION_NOT_FOUND',
        'This booking has no consultation yet (is it paid?)',
      );
    return this.get(userId, consultation.id);
  }

  async messages(
    userId: string,
    consultationId: string,
    query: MessageQueryDto,
  ): Promise<ConsultMessageDto[]> {
    const { booking } = await this.participant(userId, consultationId);
    const rows = await this.prisma.consultMessage.findMany({
      where: { consultationId, createdAt: query.before ? { lt: query.before } : undefined },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 50,
    });
    return this.messageDtos(rows.reverse(), booking);
  }

  // ─── Chat ────────────────────────────────────────────────────────────────

  async send(
    userId: string,
    consultationId: string,
    dto: SendMessageDto,
  ): Promise<ConsultMessageDto> {
    if (!dto.body && !dto.attachmentFileIds?.length)
      throw badRequest('EMPTY_MESSAGE', 'Send text or at least one attachment');
    const { booking, isVet } = await this.participant(userId, consultationId);
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
    });
    if (!this.chatOpen(booking, consultation.status)) {
      throw forbidden(
        'CHAT_CLOSED',
        'Chat opens 15 minutes before the consult and closes when the vet ends it',
      );
    }
    const attachmentIds = await this.files.assertAttachable(userId, dto.attachmentFileIds, [
      FilePurpose.CONSULT_ATTACHMENT,
      FilePurpose.HEALTH_DOCUMENT,
    ]);

    let message: ConsultMessage;
    let replay = false;
    try {
      message = await this.prisma.consultMessage.create({
        data: {
          consultationId,
          senderUserId: userId,
          clientMessageId: dto.clientMessageId,
          body: dto.body,
          attachmentIds,
        },
      });
    } catch (error) {
      if (
        dto.clientMessageId &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        message = await this.prisma.consultMessage.findUniqueOrThrow({
          where: {
            consultationId_clientMessageId: {
              consultationId,
              clientMessageId: dto.clientMessageId,
            },
          },
        });
        replay = true;
      } else {
        throw error;
      }
    }
    const [result] = await this.messageDtos([message], booking);
    if (replay) return result;

    // The first parent message moves a scheduled consult to WAITING.
    if (!isVet && consultation.status === ConsultationStatus.SCHEDULED) {
      await this.prisma.consultation.update({
        where: { id: consultationId },
        data: {
          status: ConsultationStatus.WAITING,
          parentJoinedAt: consultation.parentJoinedAt ?? new Date(),
        },
      });
      this.events.emit(consultationId, 'status', {
        consultationId,
        status: ConsultationStatus.WAITING,
      });
    }
    this.events.emit(consultationId, 'message', result);
    void this.pushToOthers(booking, consultationId, userId, isVet, dto.body ?? '📎 Attachment');
    return result;
  }

  async markRead(userId: string, consultationId: string, upTo?: Date): Promise<number> {
    await this.participant(userId, consultationId);
    const updated = await this.prisma.consultMessage.updateMany({
      where: {
        consultationId,
        senderUserId: { not: userId },
        readAt: null,
        createdAt: upTo ? { lte: upTo } : undefined,
      },
      data: { readAt: new Date() },
    });
    if (updated.count > 0)
      this.events.emit(consultationId, 'read', {
        consultationId,
        readerUserId: userId,
        at: new Date(),
      });
    return updated.count;
  }

  async join(userId: string, consultationId: string): Promise<ConsultationDto> {
    const { booking, isVet } = await this.participant(userId, consultationId);
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
    });
    if (
      !isVet &&
      consultation.status === ConsultationStatus.SCHEDULED &&
      this.chatOpen(booking, consultation.status)
    ) {
      await this.prisma.consultation.update({
        where: { id: consultationId },
        data: { status: ConsultationStatus.WAITING, parentJoinedAt: new Date() },
      });
      this.events.emit(consultationId, 'status', {
        consultationId,
        status: ConsultationStatus.WAITING,
      });
      await this.notifications
        .notifyTemplate(
          [booking.vetProfile.userId],
          'consultMessage',
          {
            sender: 'Pawly',
            preview: `${booking.pet.name}'s parent is waiting in the consult room`,
          },
          { data: { consultationId }, dedupeKey: `consult:${consultationId}:waiting` },
        )
        .catch(() => undefined);
    }
    return this.get(userId, consultationId);
  }

  async start(vetUserId: string, consultationId: string): Promise<ConsultationDto> {
    const { booking, isVet } = await this.participant(vetUserId, consultationId);
    if (!isVet) throw forbidden('VET_ONLY', 'Only the vet can start the consultation');
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
    });
    if (consultation.status === ConsultationStatus.LIVE) return this.get(vetUserId, consultationId);
    if (!this.chatOpen(booking, consultation.status))
      throw badRequest('NOT_STARTABLE', 'The consultation cannot be started now');
    await this.prisma.$transaction([
      this.prisma.consultation.update({
        where: { id: consultationId },
        data: { status: ConsultationStatus.LIVE, startedAt: new Date() },
      }),
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: BookingStatus.IN_PROGRESS },
      }),
      this.prisma.consultMessage.create({
        data: {
          consultationId,
          senderUserId: vetUserId,
          body: 'The vet has joined the consultation.',
          isSystem: true,
        },
      }),
    ]);
    this.events.emit(consultationId, 'status', { consultationId, status: ConsultationStatus.LIVE });
    await this.notifications
      .notifyTemplate(
        [booking.userId],
        'consultMessage',
        {
          sender: booking.vetProfile.user.displayName ?? booking.vetProfile.user.username,
          preview: 'Your consultation has started',
        },
        { data: { consultationId }, dedupeKey: `consult:${consultationId}:started` },
      )
      .catch(() => undefined);
    return this.get(vetUserId, consultationId);
  }

  /** Vet ends a chat consult or closes a clinic visit with a summary. */
  async end(
    vetUserId: string,
    consultationId: string,
    dto: EndConsultationDto,
  ): Promise<ConsultationDto> {
    const { booking, isVet } = await this.participant(vetUserId, consultationId);
    if (!isVet) throw forbidden('VET_ONLY', 'Only the vet can end the consultation');
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
    });
    if (consultation.status === ConsultationStatus.ENDED)
      throw badRequest('ALREADY_ENDED', 'This consultation has already ended');
    if (
      booking.status !== BookingStatus.CONFIRMED &&
      booking.status !== BookingStatus.IN_PROGRESS
    ) {
      throw badRequest('NOT_ENDABLE', 'Only a confirmed or ongoing consultation can be ended');
    }
    if (booking.startsAt.getTime() - OPEN_BEFORE_MS > Date.now())
      throw badRequest('NOT_STARTED', 'The consultation has not started yet');

    const endedAt = new Date();
    await this.prisma.$transaction([
      this.prisma.consultation.update({
        where: { id: consultationId },
        data: {
          status: ConsultationStatus.ENDED,
          endedAt,
          startedAt: consultation.startedAt ?? endedAt,
          summary: dto.summary,
          followUpInDays: dto.followUpInDays,
          followUpNote: dto.followUpNote,
        },
      }),
      this.prisma.booking.update({
        where: { id: booking.id },
        data: { status: BookingStatus.COMPLETED },
      }),
      this.prisma.consultMessage.create({
        data: {
          consultationId,
          senderUserId: vetUserId,
          body: 'The vet has ended the consultation.',
          isSystem: true,
        },
      }),
    ]);

    const vetName = booking.vetProfile.user.displayName ?? booking.vetProfile.user.username;
    await this.health
      .createByVet(booking.petId, vetUserId, booking.vetProfileId, consultationId, {
        type: HealthRecordType.VISIT,
        name: booking.mode === ConsultMode.CHAT ? 'Online consultation' : 'Clinic visit',
        date: DateTime.fromJSDate(endedAt).setZone(ZONE).toISODate()!,
        vetName,
        notes: [dto.summary, dto.followUpNote ? `Follow-up: ${dto.followUpNote}` : null]
          .filter(Boolean)
          .join('\n'),
        nextDueDate: dto.followUpInDays
          ? DateTime.fromJSDate(endedAt)
              .setZone(ZONE)
              .plus({ days: dto.followUpInDays })
              .toISODate()!
          : undefined,
      })
      .catch((error: Error) =>
        this.logger.warn(`Visit record for ${consultationId} failed: ${error.message}`),
      );

    if (dto.followUpInDays) {
      await this.queue.enqueue(
        FOLLOW_UP_JOB,
        { consultationId },
        { delay: dto.followUpInDays * 86_400_000, jobId: `follow-up:${consultationId}` },
      );
    }
    this.events.emit(consultationId, 'status', {
      consultationId,
      status: ConsultationStatus.ENDED,
      summary: dto.summary,
    });
    await this.notifications
      .notifyTemplate(
        [booking.userId],
        'bookingUpdate',
        { status: 'completed', pet: booking.pet.name, vet: vetName, when: 'today' },
        {
          data: { consultationId, bookingId: booking.id },
          dedupeKey: `consult:${consultationId}:ended`,
        },
      )
      .catch(() => undefined);
    await this.audit.record({
      actorUserId: vetUserId,
      action: 'consultation.end',
      entityType: 'consultation',
      entityId: consultationId,
      data: { followUpInDays: dto.followUpInDays ?? null },
    });
    return this.get(vetUserId, consultationId);
  }

  // ─── Prescriptions ───────────────────────────────────────────────────────

  async prescribe(
    vetUserId: string,
    consultationId: string,
    dto: CreatePrescriptionDto,
  ): Promise<PrescriptionDto> {
    const { booking, isVet } = await this.participant(vetUserId, consultationId);
    if (!isVet) throw forbidden('VET_ONLY', 'Only the vet can write prescriptions');
    if (
      booking.status !== BookingStatus.IN_PROGRESS &&
      booking.status !== BookingStatus.CONFIRMED &&
      booking.status !== BookingStatus.COMPLETED
    ) {
      throw badRequest(
        'NOT_ALLOWED',
        'Prescriptions can be written for confirmed, ongoing or just-completed consultations',
      );
    }
    const consultation = await this.prisma.consultation.findUniqueOrThrow({
      where: { id: consultationId },
    });
    if (consultation.endedAt && Date.now() - consultation.endedAt.getTime() > 7 * 86_400_000) {
      throw badRequest(
        'TOO_LATE',
        'Prescriptions can be added up to 7 days after the consultation ends',
      );
    }

    const [vet, pet, owner] = await Promise.all([
      this.prisma.vetProfile.findUniqueOrThrow({
        where: { id: booking.vetProfileId },
        include: { user: { select: { displayName: true, username: true } } },
      }),
      this.prisma.pet.findUniqueOrThrow({
        where: { id: booking.petId },
        include: { category: true },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: booking.userId },
        select: { displayName: true, username: true },
      }),
    ]);
    const vetName = vet.user.displayName ?? vet.user.username;
    const issuedAt = new Date();
    const pdf = new PawlyPdf(
      'Prescription',
      `Ref ${booking.reference} · ${DateTime.fromJSDate(issuedAt).setZone(ZONE).toFormat('d LLL yyyy, h:mm a')}`,
    )
      .section('Veterinarian')
      .field('Name', vetName)
      .field('Qualification', vet.qualification)
      .field('BVC registration', vet.registrationNumber)
      .section('Patient')
      .field('Pet', pet.name)
      .field('Species', pet.category.name)
      .field('Breed', pet.breed)
      .field('Owner', owner.displayName ?? owner.username)
      .section('Diagnosis')
      .paragraph(dto.diagnosis ?? '—')
      .section('Medicines')
      .table(
        ['Medicine', 'Dose', 'Frequency', 'Days', 'Instructions'],
        dto.items.map((item) => [
          item.drug,
          item.dose,
          item.frequency,
          String(item.durationDays),
          item.instructions ?? '',
        ]),
        [130, 70, 90, 40, 165],
      );
    if (dto.advice) pdf.section('Advice').paragraph(dto.advice);
    pdf
      .rule()
      .footer(
        'Issued through Pawly. Follow the dosage exactly; contact your vet if symptoms worsen.',
      );
    const file = await this.files.storeBuffer(
      booking.userId,
      FilePurpose.PRESCRIPTION,
      await pdf.toBuffer(),
      'application/pdf',
      `prescription-${booking.reference}-${issuedAt.getTime()}.pdf`,
    );

    const rx = await this.prisma.prescription.create({
      data: {
        consultationId,
        petId: booking.petId,
        vetProfileId: booking.vetProfileId,
        diagnosis: dto.diagnosis,
        items: dto.items as unknown as Prisma.InputJsonValue,
        advice: dto.advice,
        pdfFileId: file.id,
      },
    });

    const date = DateTime.fromJSDate(issuedAt).setZone(ZONE).toISODate()!;
    await this.prisma.healthRecord.create({
      data: {
        workspaceId: pet.workspaceId,
        petId: pet.id,
        type: HealthRecordType.PRESCRIPTION,
        name: dto.diagnosis ? `Prescription: ${dto.diagnosis}`.slice(0, 150) : 'Prescription',
        date: new Date(`${date}T00:00:00.000Z`),
        vetName,
        notes: dto.advice,
        attachmentIds: [file.id],
        createdByUserId: vetUserId,
        vetProfileId: booking.vetProfileId,
        consultationId,
      },
    });
    for (const item of dto.items) {
      await this.health
        .createByVet(booking.petId, vetUserId, booking.vetProfileId, consultationId, {
          type: HealthRecordType.MEDICATION,
          name: item.drug,
          date,
          endDate: DateTime.fromISO(date)
            .plus({ days: item.durationDays - 1 })
            .toISODate()!,
          dosage: item.dose,
          frequency: item.frequency,
          vetName,
          notes: item.instructions,
        })
        .catch((error: Error) => this.logger.warn(`Medication record failed: ${error.message}`));
    }

    const result = await this.prescriptionDto(rx, booking);
    this.events.emit(consultationId, 'prescription', result);
    await this.notifications
      .notifyTemplate(
        [booking.userId],
        'consultMessage',
        { sender: vetName, preview: `A prescription for ${pet.name} is ready to download` },
        { data: { consultationId, prescriptionId: rx.id }, dedupeKey: `rx:${rx.id}` },
      )
      .catch(() => undefined);
    await this.audit.record({
      actorUserId: vetUserId,
      action: 'prescription.create',
      entityType: 'prescription',
      entityId: rx.id,
      data: { consultationId },
    });
    return result;
  }

  async prescriptionsForPet(
    userId: string,
    workspaceId: string,
    petId: string,
  ): Promise<PrescriptionDto[]> {
    const pet = await this.prisma.pet.findFirst({
      where: { id: petId, workspaceId, deletedAt: null },
    });
    if (!pet) throw notFound('PET_NOT_FOUND', 'Pet not found');
    const rows = await this.prisma.prescription.findMany({
      where: { petId },
      orderBy: { createdAt: 'desc' },
    });
    const result: PrescriptionDto[] = [];
    for (const rx of rows) {
      const consultation = await this.prisma.consultation.findUniqueOrThrow({
        where: { id: rx.consultationId },
        select: { bookingId: true },
      });
      result.push(
        await this.prescriptionDto(rx, await this.bookings.findFull(consultation.bookingId)),
      );
    }
    return result;
  }

  /** The vet's view of the pet's records during a consult (requires the booking grant). */
  async petRecords(vetUserId: string, consultationId: string): Promise<HealthRecordDto[]> {
    const { booking, isVet } = await this.participant(vetUserId, consultationId);
    if (!isVet) throw forbidden('VET_ONLY', 'Only the vet can view records here');
    await this.access.assertAccess(
      vetUserId,
      booking.petId,
      `consultation:${consultationId}:records`,
    );
    return this.health.listForPet(booking.petId);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async messageDtos(
    rows: ConsultMessage[],
    booking: BookingFull,
  ): Promise<ConsultMessageDto[]> {
    const files = await this.files.describe([...new Set(rows.flatMap((row) => row.attachmentIds))]);
    const byId = new Map(files.map((file) => [file.id, file]));
    return rows.map((row) => ({
      id: row.id,
      consultationId: row.consultationId,
      senderUserId: row.senderUserId,
      senderRole: row.isSystem
        ? 'SYSTEM'
        : row.senderUserId === booking.vetProfile.userId
          ? 'VET'
          : 'PARENT',
      clientMessageId: row.clientMessageId,
      body: row.body,
      attachments: row.attachmentIds
        .map((id) => byId.get(id))
        .filter((file): file is NonNullable<typeof file> => !!file),
      readAt: row.readAt,
      createdAt: row.createdAt,
    }));
  }

  private async prescriptionDto(rx: Prescription, booking: BookingFull): Promise<PrescriptionDto> {
    const [pdf] = rx.pdfFileId ? await this.files.describe([rx.pdfFileId]) : [];
    return {
      id: rx.id,
      consultationId: rx.consultationId,
      petId: rx.petId,
      vetName: booking.vetProfile.user.displayName ?? booking.vetProfile.user.username,
      diagnosis: rx.diagnosis,
      items: rx.items as unknown as PrescriptionItemDto[],
      advice: rx.advice,
      pdf: pdf ?? null,
      createdAt: rx.createdAt,
    };
  }

  private async pushToOthers(
    booking: BookingFull,
    consultationId: string,
    senderId: string,
    fromVet: boolean,
    text: string,
  ): Promise<void> {
    try {
      const recipients = fromVet
        ? (
            await this.prisma.workspaceMember.findMany({
              where: { workspaceId: booking.workspaceId },
              select: { userId: true },
            })
          ).map((m) => m.userId)
        : [booking.vetProfile.userId];
      const offline: string[] = [];
      for (const userId of recipients.filter((id) => id !== senderId)) {
        if (!(await this.events.isUserOnline(consultationId, userId))) offline.push(userId);
      }
      if (offline.length === 0) return;
      const sender = fromVet
        ? (booking.vetProfile.user.displayName ?? booking.vetProfile.user.username)
        : `${booking.pet.name}'s parent`;
      const window = Math.floor(Date.now() / PUSH_DEDUPE_MS);
      await this.notifications.notifyTemplate(
        offline,
        'consultMessage',
        { sender, preview: text.length > 120 ? `${text.slice(0, 117)}…` : text },
        { data: { consultationId }, dedupeKey: `consult-msg:${consultationId}:${window}` },
      );
    } catch (error) {
      this.logger.warn(`Consult push failed: ${(error as Error).message}`);
    }
  }

  private async sendFollowUp(consultationId: string): Promise<void> {
    const consultation = await this.prisma.consultation.findUnique({
      where: { id: consultationId },
    });
    if (!consultation?.followUpInDays) return;
    const booking = await this.bookings.findFull(consultation.bookingId);
    const vetName = booking.vetProfile.user.displayName ?? booking.vetProfile.user.username;
    await this.notifications.notifyTemplate(
      [booking.userId],
      'general',
      {
        title: `Follow-up for ${booking.pet.name} 🩺`,
        body:
          consultation.followUpNote ??
          `${vetName} asked you to check in today. Book a follow-up if needed.`,
      },
      {
        data: { consultationId, vetProfileId: booking.vetProfileId },
        dedupeKey: `consult:${consultationId}:follow-up`,
      },
    );
  }
}
