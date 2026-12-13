import { BookingStatus, HealthRecordType, Prisma } from '@prisma/client';
import { mockPrisma, type PrismaMock } from '../../testing';
import { HealthRecordsService } from './health-records.service';

const CATEGORY = {
  id: 'c1',
  code: 'DOG',
  name: 'Dog',
  nameBn: null,
  emoji: '🐶',
  sortOrder: 1,
  isActive: true,
};
const PET = {
  id: 'pet-1',
  workspaceId: 'ws-1',
  categoryId: 'c1',
  category: CATEGORY,
  name: 'Bruno',
  breed: 'Lab',
  birthDate: new Date('2023-01-01'),
  gender: 'MALE',
  weightKg: new Prisma.Decimal(20),
  neutered: true,
  color: null,
  imageUrl: null,
  healthNote: 'Sensitive stomach',
  microchipId: null,
  passportNumber: null,
  registrationNo: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
};

let seq = 0;
const record = (fields: object = {}) => ({
  id: `rec-${++seq}`,
  workspaceId: 'ws-1',
  petId: 'pet-1',
  type: HealthRecordType.VACCINE,
  name: 'Rabies',
  date: new Date('2026-06-01'),
  nextDueDate: null,
  endDate: null,
  dosage: null,
  frequency: null,
  vetName: null,
  clinicName: null,
  notes: null,
  attachmentIds: [] as string[],
  vetProfileId: null,
  consultationId: null,
  createdByUserId: 'u1',
  createdAt: new Date('2026-06-01'),
  updatedAt: new Date('2026-06-01'),
  deletedAt: null,
  ...fields,
});

describe('HealthRecordsService', () => {
  let prisma: PrismaMock;
  const pets = { findOrFail: jest.fn().mockResolvedValue(PET) };
  const files = {
    assertAttachable: jest.fn((_user: string, ids?: string[]) => Promise.resolve(ids ?? [])),
    describe: jest.fn((ids: string[]) =>
      Promise.resolve(ids.map((id) => ({ id, url: `http://f/${id}` }))),
    ),
  };
  const users = { getTimezone: jest.fn().mockResolvedValue('Asia/Dhaka') };
  let service: HealthRecordsService;

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-10T06:00:00Z'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
    prisma = mockPrisma();
    prisma.healthRecord.findMany.mockResolvedValue([]);
    service = new HealthRecordsService(
      prisma as never,
      pets as never,
      files as never,
      users as never,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('creates a record with checked attachments', async () => {
    prisma.healthRecord.create.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(record(data)),
    );
    const dto = await service.create('ws-1', 'u1', 'pet-1', {
      type: HealthRecordType.VACCINE,
      name: 'DHPP',
      date: '2026-11-01',
      nextDueDate: '2027-11-01',
      attachmentFileIds: ['f1'],
    });
    expect(files.assertAttachable).toHaveBeenCalledWith('u1', ['f1'], expect.any(Array));
    expect(dto).toMatchObject({ name: 'DHPP', attachments: [{ id: 'f1', url: 'http://f/f1' }] });
  });

  it('saves the onboarding health info in one transaction', async () => {
    prisma.pet.update.mockResolvedValue({ ...PET, healthNote: 'Updated' });
    const info = await service.saveHealthInfo('ws-1', 'u1', 'pet-1', {
      vaccines: [{ name: 'Rabies' }],
      allergies: [{ name: 'Chicken' }],
      note: 'Updated',
    });
    const created = (
      prisma.healthRecord.createMany.mock.calls[0][0] as { data: { type: string }[] }
    ).data;
    expect(created.map((row) => row.type)).toEqual([
      HealthRecordType.VACCINE,
      HealthRecordType.ALLERGY,
    ]);
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(info).toBeDefined();
  });

  it('keeps the note when none is sent', async () => {
    prisma.pet.findUniqueOrThrow.mockResolvedValue(PET);
    await service.saveHealthInfo('ws-1', 'u1', 'pet-1', {});
    expect(prisma.healthRecord.createMany).not.toHaveBeenCalled();
    expect(prisma.pet.update).not.toHaveBeenCalled();
  });

  it('lets a vet add a record during a consultation', async () => {
    prisma.pet.findFirst.mockResolvedValue(PET);
    prisma.healthRecord.create.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(record(data)),
    );
    await service.createByVet('pet-1', 'vet-user', 'vp-1', 'cons-1', {
      type: HealthRecordType.VISIT,
      name: 'Check-up',
    });
    expect(prisma.healthRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        vetProfileId: 'vp-1',
        consultationId: 'cons-1',
        workspaceId: 'ws-1',
      }),
    });
    prisma.pet.findFirst.mockResolvedValue(null);
    await expect(
      service.createByVet('gone', 'vet-user', 'vp-1', null, {
        type: HealthRecordType.VISIT,
        name: 'x',
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('updates only the sent fields and soft-deletes', async () => {
    prisma.healthRecord.findFirst.mockResolvedValue(record());
    prisma.healthRecord.update.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(record({ ...data, attachmentIds: [] })),
    );
    await service.update('ws-1', 'u1', 'pet-1', 'rec-1', {
      notes: 'Booster due',
      nextDueDate: null,
    });
    const data = (prisma.healthRecord.update.mock.calls[0][0] as { data: Record<string, unknown> })
      .data;
    expect(data).toMatchObject({
      notes: 'Booster due',
      nextDueDate: null,
      date: undefined,
      attachmentIds: undefined,
    });

    await service.remove('ws-1', 'pet-1', 'rec-1');
    expect(prisma.healthRecord.update).toHaveBeenLastCalledWith({
      where: { id: 'rec-1' },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('404s for a record of another pet', async () => {
    prisma.healthRecord.findFirst.mockResolvedValue(null);
    await expect(service.get('ws-1', 'pet-1', 'nope')).rejects.toMatchObject({ status: 404 });
  });

  it('merges records, weights, symptoms and consultations into a paged timeline', async () => {
    prisma.healthRecord.findMany.mockResolvedValue([
      record({ date: new Date('2026-12-01'), nextDueDate: new Date('2027-12-01') }),
      record({
        type: HealthRecordType.MEDICATION,
        name: 'Antibiotic',
        date: new Date('2026-11-20'),
        dosage: '1 tab',
        frequency: 'twice daily',
      }),
    ]);
    prisma.weightEntry.findMany.mockResolvedValue([
      { id: 'w1', weightKg: new Prisma.Decimal(21.5), measuredAt: new Date('2026-12-05') },
    ]);
    prisma.activityLog.findMany.mockResolvedValue([
      { id: 's1', note: 'Vomited', occurredAt: new Date('2026-11-25') },
    ]);
    prisma.booking.findMany.mockResolvedValue([
      {
        id: 'b1',
        mode: 'CHAT',
        reason: 'Itchy',
        status: BookingStatus.COMPLETED,
        startsAt: new Date('2026-11-10'),
        vetProfile: { user: { displayName: 'Dr. Demo' } },
        consultation: { id: 'c1', summary: 'Prescribed shampoo' },
      },
    ]);

    const page = await service.timeline('ws-1', 'pet-1', { limit: 3 });
    expect(page.items.map((item) => item.kind)).toEqual(['WEIGHT', 'HEALTH_RECORD', 'SYMPTOM']);
    expect(page.items[0].title).toBe('21.5 kg');
    expect(page.items[1].subtitle).toBe('Next due 2027-12-01');
    expect(page.nextBefore).toEqual(new Date('2026-11-25'));

    const rest = await service.timelineForPet('pet-1', { limit: 10 });
    expect(rest.items.map((item) => item.kind)).toContain('CONSULTATION');
    expect(rest.items.find((item) => item.kind === 'CONSULTATION')?.title).toBe(
      'Consultation with Dr. Demo',
    );
    expect(rest.nextBefore).toBeNull();
  });

  describe('weights', () => {
    it('reports the latest weight and the change since the oldest entry', async () => {
      prisma.weightEntry.findMany.mockResolvedValue([
        {
          id: 'w2',
          weightKg: new Prisma.Decimal(22.25),
          measuredAt: new Date('2026-12-01'),
          source: 'MANUAL',
        },
        {
          id: 'w1',
          weightKg: new Prisma.Decimal(20),
          measuredAt: new Date('2026-06-01'),
          source: 'MANUAL',
        },
      ]);
      await expect(service.weights('ws-1', 'pet-1')).resolves.toMatchObject({
        latestKg: 22.25,
        changeKg: 2.25,
      });
    });

    it('has no change for a single entry', async () => {
      prisma.weightEntry.findMany.mockResolvedValue([
        { id: 'w1', weightKg: new Prisma.Decimal(20), measuredAt: new Date(), source: 'MANUAL' },
      ]);
      await expect(service.weights('ws-1', 'pet-1')).resolves.toMatchObject({
        latestKg: 20,
        changeKg: null,
      });
    });

    it('adds an entry and syncs the pet weight to the latest measurement', async () => {
      prisma.weightEntry.findFirst.mockResolvedValue({ weightKg: new Prisma.Decimal(23) });
      prisma.weightEntry.findMany.mockResolvedValue([]);
      await service.addWeight('ws-1', 'pet-1', {
        weightKg: 21,
        measuredAt: new Date('2026-01-01'),
      });
      expect(prisma.pet.update).toHaveBeenCalledWith({
        where: { id: 'pet-1' },
        data: { weightKg: new Prisma.Decimal(23) },
      });
    });

    it('removes an entry, falling back to the previous weight or none', async () => {
      prisma.weightEntry.deleteMany.mockResolvedValue({ count: 1 });
      prisma.weightEntry.findFirst.mockResolvedValue(null);
      await service.removeWeight('ws-1', 'pet-1', 'w1');
      expect(prisma.pet.update).toHaveBeenCalledWith({
        where: { id: 'pet-1' },
        data: { weightKg: null },
      });

      prisma.weightEntry.deleteMany.mockResolvedValue({ count: 0 });
      await expect(service.removeWeight('ws-1', 'pet-1', 'w9')).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  it('builds the passport with current medication only', async () => {
    prisma.healthRecord.findMany.mockResolvedValue([
      record({ type: HealthRecordType.VACCINE, name: 'Rabies' }),
      record({ type: HealthRecordType.ALLERGY, name: 'Chicken' }),
      record({
        type: HealthRecordType.MEDICATION,
        name: 'Old pill',
        endDate: new Date('2026-01-01'),
      }),
      record({
        type: HealthRecordType.MEDICATION,
        name: 'Current pill',
        endDate: new Date('2027-01-01'),
      }),
      record({ type: HealthRecordType.DEWORMING, name: 'Drontal' }),
    ]);
    prisma.weightEntry.findFirst.mockResolvedValue(null);
    const passport = await service.passport('ws-1', 'u1', 'pet-1');
    expect(passport.vaccines).toHaveLength(1);
    expect(passport.allergies[0].name).toBe('Chicken');
    expect(passport.currentMedications.map((rx) => rx.name)).toEqual(['Current pill']);
    expect(passport.lastDeworming?.name).toBe('Drontal');
    expect(passport.latestWeightKg).toBe(20);
  });

  it('lists records for a pet with and without a household check', async () => {
    prisma.healthRecord.findMany.mockResolvedValue([record({ attachmentIds: ['f9'] })]);
    await expect(service.list('ws-1', 'pet-1', HealthRecordType.VACCINE)).resolves.toHaveLength(1);
    await expect(service.listForPet('pet-1')).resolves.toEqual([
      expect.objectContaining({ attachments: [expect.objectContaining({ id: 'f9' })] }),
    ]);
    await expect(service.getHealthInfo('ws-1', 'pet-1')).resolves.toBeDefined();
  });
});
