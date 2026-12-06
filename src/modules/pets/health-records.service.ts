import { Injectable } from '@nestjs/common';
import {
  ActivityType,
  BookingStatus,
  FilePurpose,
  type HealthRecord,
  HealthRecordType,
  type Prisma,
} from '@prisma/client';
import { notFound } from '../../common/exceptions/errors';
import { fromDbDate, todayIn, toDbDate } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { PawlyPdf } from '../../infrastructure/pdf/pdf-document';
import { FilesService } from '../files/files.service';
import { UsersService } from '../users/users.service';
import {
  type CreateHealthRecordDto,
  type HealthInfoDto,
  type HealthRecordDto,
  type HealthRecordInputDto,
  type SaveHealthInfoDto,
  type UpdateHealthRecordDto,
} from './dto/health-record.dto';
import {
  type CreateWeightDto,
  type PassportDto,
  type TimelineItemDto,
  type TimelinePageDto,
  type TimelineQueryDto,
  type WeightHistoryDto,
} from './dto/health-v2.dto';
import { toHealthInfoDto, toHealthRecordDto, toPetDto } from './pet.mapper';
import { PetsService } from './pets.service';

const optionalDate = (value: string | null | undefined): Date | null | undefined =>
  value === undefined ? undefined : value === null ? null : toDbDate(value);

export const HEALTH_EMOJI: Record<HealthRecordType, string> = {
  [HealthRecordType.VACCINE]: '💉',
  [HealthRecordType.INJURY]: '🩹',
  [HealthRecordType.DISEASE]: '🦠',
  [HealthRecordType.ALLERGY]: '🤧',
  [HealthRecordType.CONDITION]: '📋',
  [HealthRecordType.VISIT]: '🩺',
  [HealthRecordType.MEDICATION]: '💊',
  [HealthRecordType.PRESCRIPTION]: '📝',
  [HealthRecordType.LAB_RESULT]: '🧪',
  [HealthRecordType.DEWORMING]: '🪱',
  [HealthRecordType.SURGERY]: '🏥',
};

const ATTACHMENT_PURPOSES = [FilePurpose.HEALTH_DOCUMENT, FilePurpose.PRESCRIPTION];

/** Medical records (KAN-120): vaccines, visits, illnesses, medications, prescriptions, labs, weight. */
@Injectable()
export class HealthRecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly files: FilesService,
    private readonly users: UsersService,
  ) {}

  async getHealthInfo(workspaceId: string, petId: string): Promise<HealthInfoDto> {
    const pet = await this.pets.findOrFail(workspaceId, petId);
    return toHealthInfoDto(await this.records(petId), pet.healthNote);
  }

  /** Pet creation screen 2: adds every listed record and sets the note, in one transaction. */
  async saveHealthInfo(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: SaveHealthInfoDto,
  ): Promise<HealthInfoDto> {
    await this.pets.findOrFail(workspaceId, petId);

    const groups: [HealthRecordType, HealthRecordInputDto[] | undefined][] = [
      [HealthRecordType.VACCINE, dto.vaccines],
      [HealthRecordType.INJURY, dto.injuries],
      [HealthRecordType.DISEASE, dto.diseases],
      [HealthRecordType.ALLERGY, dto.allergies],
    ];
    const data: Prisma.HealthRecordCreateManyInput[] = [];
    for (const [type, inputs] of groups) {
      for (const input of inputs ?? []) {
        data.push(await this.createInput(workspaceId, userId, petId, type, input));
      }
    }

    const pet = await this.prisma.$transaction(async (tx) => {
      if (data.length > 0) await tx.healthRecord.createMany({ data });
      return dto.note !== undefined
        ? tx.pet.update({ where: { id: petId }, data: { healthNote: dto.note } })
        : tx.pet.findUniqueOrThrow({ where: { id: petId } });
    });
    return toHealthInfoDto(await this.records(petId), pet.healthNote);
  }

  async list(
    workspaceId: string,
    petId: string,
    type?: HealthRecordType,
  ): Promise<HealthRecordDto[]> {
    await this.pets.findOrFail(workspaceId, petId);
    return this.withAttachments(await this.records(petId, type));
  }

  /** Same as list, for callers that already checked access (vets with consent). */
  async listForPet(petId: string, type?: HealthRecordType): Promise<HealthRecordDto[]> {
    return this.withAttachments(await this.records(petId, type));
  }

  async get(workspaceId: string, petId: string, recordId: string): Promise<HealthRecordDto> {
    const [dto] = await this.withAttachments([await this.findOrFail(workspaceId, petId, recordId)]);
    return dto;
  }

  async create(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: CreateHealthRecordDto,
  ): Promise<HealthRecordDto> {
    await this.pets.findOrFail(workspaceId, petId);
    const record = await this.prisma.healthRecord.create({
      data: await this.createInput(workspaceId, userId, petId, dto.type, dto),
    });
    return (await this.withAttachments([record]))[0];
  }

  /** Records written by a vet during a consultation (no workspace membership needed). */
  async createByVet(
    petId: string,
    vetUserId: string,
    vetProfileId: string,
    consultationId: string | null,
    dto: CreateHealthRecordDto,
  ): Promise<HealthRecordDto> {
    const pet = await this.prisma.pet.findFirst({ where: { id: petId, deletedAt: null } });
    if (!pet) throw notFound('PET_NOT_FOUND', 'Pet not found');
    const input = await this.createInput(pet.workspaceId, vetUserId, petId, dto.type, dto);
    const record = await this.prisma.healthRecord.create({
      data: { ...input, vetProfileId, consultationId },
    });
    return (await this.withAttachments([record]))[0];
  }

  async update(
    workspaceId: string,
    userId: string,
    petId: string,
    recordId: string,
    dto: UpdateHealthRecordDto,
  ): Promise<HealthRecordDto> {
    await this.findOrFail(workspaceId, petId, recordId);
    const attachmentIds =
      dto.attachmentFileIds === undefined
        ? undefined
        : await this.files.assertAttachable(userId, dto.attachmentFileIds, ATTACHMENT_PURPOSES);
    const record = await this.prisma.healthRecord.update({
      where: { id: recordId },
      data: {
        type: dto.type,
        name: dto.name,
        date: optionalDate(dto.date),
        nextDueDate: optionalDate(dto.nextDueDate),
        endDate: optionalDate(dto.endDate),
        dosage: dto.dosage,
        frequency: dto.frequency,
        vetName: dto.vetName,
        clinicName: dto.clinicName,
        notes: dto.notes,
        attachmentIds,
      },
    });
    return (await this.withAttachments([record]))[0];
  }

  async remove(workspaceId: string, petId: string, recordId: string): Promise<void> {
    await this.findOrFail(workspaceId, petId, recordId);
    await this.prisma.healthRecord.update({
      where: { id: recordId },
      data: { deletedAt: new Date() },
    });
  }

  /** Health timeline: records, weights, symptoms and completed consultations, newest first. */
  async timeline(
    workspaceId: string,
    petId: string,
    query: TimelineQueryDto,
  ): Promise<TimelinePageDto> {
    await this.pets.findOrFail(workspaceId, petId);
    return this.timelineForPet(petId, query);
  }

  async timelineForPet(petId: string, query: TimelineQueryDto): Promise<TimelinePageDto> {
    const limit = query.limit ?? 30;
    const before = query.before ?? new Date(Date.now() + 366 * 86_400_000);

    const [records, weights, symptoms, consultations] = await Promise.all([
      this.prisma.healthRecord.findMany({
        where: {
          petId,
          deletedAt: null,
          OR: [{ date: { lt: before } }, { date: null, createdAt: { lt: before } }],
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: limit + 1,
      }),
      this.prisma.weightEntry.findMany({
        where: { petId, measuredAt: { lt: before } },
        orderBy: { measuredAt: 'desc' },
        take: limit + 1,
      }),
      this.prisma.activityLog.findMany({
        where: { petId, deletedAt: null, type: ActivityType.SYMPTOM, occurredAt: { lt: before } },
        orderBy: { occurredAt: 'desc' },
        take: limit + 1,
      }),
      this.prisma.booking.findMany({
        where: { petId, status: BookingStatus.COMPLETED, startsAt: { lt: before } },
        orderBy: { startsAt: 'desc' },
        take: limit + 1,
        include: {
          vetProfile: { include: { user: { select: { displayName: true } } } },
          consultation: true,
        },
      }),
    ]);

    const items: TimelineItemDto[] = [
      ...records.map((record) => ({
        id: record.id,
        kind: 'HEALTH_RECORD' as const,
        type: record.type,
        title: record.name,
        subtitle: this.recordSubtitle(record),
        emoji: HEALTH_EMOJI[record.type],
        at: record.date ?? record.createdAt,
      })),
      ...weights.map((entry) => ({
        id: entry.id,
        kind: 'WEIGHT' as const,
        type: null,
        title: `${Number(entry.weightKg)} kg`,
        subtitle: 'Weight check',
        emoji: '⚖️',
        at: entry.measuredAt,
      })),
      ...symptoms.map((log) => ({
        id: log.id,
        kind: 'SYMPTOM' as const,
        type: null,
        title: 'Symptom noted',
        subtitle: log.note,
        emoji: '🤒',
        at: log.occurredAt,
      })),
      ...consultations.map((booking) => ({
        id: booking.consultation?.id ?? booking.id,
        kind: 'CONSULTATION' as const,
        type: booking.mode,
        title: `Consultation with ${booking.vetProfile.user.displayName ?? 'a vet'}`,
        subtitle: booking.consultation?.summary?.slice(0, 200) ?? booking.reason,
        emoji: '🩺',
        at: booking.startsAt,
      })),
    ]
      .filter((item) => item.at < before)
      .sort((a, b) => b.at.getTime() - a.at.getTime());

    const page = items.slice(0, limit);
    return {
      items: page,
      nextBefore: items.length > limit && page.length ? page[page.length - 1].at : null,
    };
  }

  async weights(workspaceId: string, petId: string): Promise<WeightHistoryDto> {
    await this.pets.findOrFail(workspaceId, petId);
    const entries = await this.prisma.weightEntry.findMany({
      where: { petId },
      orderBy: { measuredAt: 'desc' },
      take: 200,
    });
    const mapped = entries.map((entry) => ({
      id: entry.id,
      weightKg: Number(entry.weightKg),
      measuredAt: entry.measuredAt,
      source: entry.source,
    }));
    const latest = mapped[0]?.weightKg ?? null;
    const oldest = mapped[mapped.length - 1]?.weightKg ?? null;
    return {
      latestKg: latest,
      changeKg:
        latest !== null && oldest !== null && mapped.length > 1
          ? Math.round((latest - oldest) * 100) / 100
          : null,
      entries: mapped,
    };
  }

  async addWeight(
    workspaceId: string,
    petId: string,
    dto: CreateWeightDto,
  ): Promise<WeightHistoryDto> {
    await this.pets.findOrFail(workspaceId, petId);
    const measuredAt = dto.measuredAt ?? new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.weightEntry.create({ data: { petId, weightKg: dto.weightKg, measuredAt } });
      const latest = await tx.weightEntry.findFirst({
        where: { petId },
        orderBy: { measuredAt: 'desc' },
      });
      await tx.pet.update({
        where: { id: petId },
        data: { weightKg: latest?.weightKg ?? dto.weightKg },
      });
    });
    return this.weights(workspaceId, petId);
  }

  async removeWeight(workspaceId: string, petId: string, entryId: string): Promise<void> {
    await this.pets.findOrFail(workspaceId, petId);
    const deleted = await this.prisma.weightEntry.deleteMany({ where: { id: entryId, petId } });
    if (deleted.count === 0) throw notFound('WEIGHT_NOT_FOUND', 'Weight entry not found');
    const latest = await this.prisma.weightEntry.findFirst({
      where: { petId },
      orderBy: { measuredAt: 'desc' },
    });
    await this.prisma.pet.update({
      where: { id: petId },
      data: { weightKg: latest?.weightKg ?? null },
    });
  }

  /** Digital pet passport: identity, vaccines, allergies, conditions and current medication. */
  async passport(workspaceId: string, userId: string, petId: string): Promise<PassportDto> {
    const pet = await this.pets.findOrFail(workspaceId, petId);
    const today = todayIn(await this.users.getTimezone(userId));
    const records = await this.withAttachments(await this.records(petId));
    const ofType = (...types: HealthRecordType[]) =>
      records.filter((record) => types.includes(record.type));
    const latestWeight = await this.prisma.weightEntry.findFirst({
      where: { petId },
      orderBy: { measuredAt: 'desc' },
    });
    return {
      pet: toPetDto(pet, today),
      vaccines: ofType(HealthRecordType.VACCINE),
      allergies: ofType(HealthRecordType.ALLERGY),
      conditions: ofType(HealthRecordType.CONDITION, HealthRecordType.DISEASE),
      currentMedications: ofType(HealthRecordType.MEDICATION, HealthRecordType.PRESCRIPTION).filter(
        (record) => !record.endDate || record.endDate >= today,
      ),
      lastDeworming: ofType(HealthRecordType.DEWORMING)[0] ?? null,
      latestWeightKg: latestWeight
        ? Number(latestWeight.weightKg)
        : pet.weightKg
          ? Number(pet.weightKg)
          : null,
      healthNote: pet.healthNote,
      generatedAt: new Date(),
    };
  }

  async passportPdf(
    workspaceId: string,
    userId: string,
    petId: string,
  ): Promise<{ fileName: string; content: Buffer }> {
    const passport = await this.passport(workspaceId, userId, petId);
    const { pet } = passport;
    const pdf = new PawlyPdf(
      `Pet passport: ${pet.name}`,
      `Generated ${passport.generatedAt.toISOString().slice(0, 10)}`,
    );
    pdf
      .section('Identity')
      .field('Name', pet.name)
      .field('Species', pet.category.name)
      .field('Breed', pet.breed)
      .field('Sex', pet.gender)
      .field('Date of birth', pet.birthDate)
      .field('Age', pet.age?.label)
      .field('Neutered', pet.neutered === null ? null : pet.neutered ? 'Yes' : 'No')
      .field('Colour', pet.color)
      .field('Microchip', pet.microchipId)
      .field('Passport no.', pet.passportNumber)
      .field('Registration no.', pet.registrationNo)
      .field(
        'Latest weight',
        passport.latestWeightKg !== null ? `${passport.latestWeightKg} kg` : null,
      );
    pdf.section('Vaccinations').table(
      ['Vaccine', 'Given', 'Next due', 'Vet / clinic'],
      passport.vaccines.map((record) => [
        record.name,
        record.date,
        record.nextDueDate,
        [record.vetName, record.clinicName].filter(Boolean).join(', '),
      ]),
      [0.35, 0.2, 0.2, 0.25],
    );
    pdf.section('Allergies').table(
      ['Allergy', 'Noted', 'Notes'],
      passport.allergies.map((record) => [record.name, record.date, record.notes]),
      [0.35, 0.2, 0.45],
    );
    pdf.section('Conditions').table(
      ['Condition', 'Diagnosed', 'Notes'],
      passport.conditions.map((record) => [record.name, record.date, record.notes]),
      [0.35, 0.2, 0.45],
    );
    pdf.section('Current medication').table(
      ['Medicine', 'Dosage', 'Frequency', 'Until'],
      passport.currentMedications.map((record) => [
        record.name,
        record.dosage,
        record.frequency,
        record.endDate,
      ]),
      [0.35, 0.2, 0.25, 0.2],
    );
    if (passport.lastDeworming) {
      pdf
        .section('Deworming')
        .field(
          'Last',
          `${passport.lastDeworming.name} on ${passport.lastDeworming.date ?? 'unknown date'}`,
        )
        .field('Next due', passport.lastDeworming.nextDueDate);
    }
    if (passport.healthNote) pdf.section('Notes').paragraph(passport.healthNote);
    pdf.footer(
      'Generated by Pawly from records entered by the pet parent and their vets. Not an official government document.',
    );
    return {
      fileName: `${pet.name.replace(/[^A-Za-z0-9]+/g, '-') || 'pet'}-passport.pdf`,
      content: await pdf.toBuffer(),
    };
  }

  private recordSubtitle(record: HealthRecord): string | null {
    if (record.nextDueDate) return `Next due ${fromDbDate(record.nextDueDate)}`;
    if (record.dosage || record.frequency)
      return [record.dosage, record.frequency].filter(Boolean).join(' · ');
    if (record.vetName || record.clinicName)
      return [record.vetName, record.clinicName].filter(Boolean).join(', ');
    return record.notes?.slice(0, 120) ?? null;
  }

  private async createInput(
    workspaceId: string,
    userId: string,
    petId: string,
    type: HealthRecordType,
    input: HealthRecordInputDto,
  ): Promise<Prisma.HealthRecordCreateManyInput> {
    const attachmentIds = await this.files.assertAttachable(
      userId,
      input.attachmentFileIds,
      ATTACHMENT_PURPOSES,
    );
    return {
      workspaceId,
      petId,
      type,
      name: input.name,
      date: optionalDate(input.date),
      nextDueDate: optionalDate(input.nextDueDate),
      endDate: optionalDate(input.endDate),
      dosage: input.dosage,
      frequency: input.frequency,
      vetName: input.vetName,
      clinicName: input.clinicName,
      notes: input.notes,
      attachmentIds,
      createdByUserId: userId,
    };
  }

  private async withAttachments(records: HealthRecord[]): Promise<HealthRecordDto[]> {
    const ids = [...new Set(records.flatMap((record) => record.attachmentIds))];
    const files = await this.files.describe(ids);
    const byId = new Map(files.map((file) => [file.id, file]));
    return records.map((record) => ({
      ...toHealthRecordDto(record),
      attachments: record.attachmentIds.map((id) => byId.get(id)).filter((file) => !!file),
    }));
  }

  private records(petId: string, type?: HealthRecordType): Promise<HealthRecord[]> {
    return this.prisma.healthRecord.findMany({
      where: { petId, type, deletedAt: null },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });
  }

  private async findOrFail(
    workspaceId: string,
    petId: string,
    recordId: string,
  ): Promise<HealthRecord> {
    await this.pets.findOrFail(workspaceId, petId);
    const record = await this.prisma.healthRecord.findFirst({
      where: { id: recordId, petId, workspaceId, deletedAt: null },
    });
    if (!record) throw notFound('HEALTH_RECORD_NOT_FOUND', 'Health record not found');
    return record;
  }
}
