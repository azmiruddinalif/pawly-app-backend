import { RoutineFrequency, RoutineType } from '@prisma/client';
import { mockPrisma, type PrismaMock } from '../../testing';
import { RoutinesService } from './routines.service';

const routine = (fields: object = {}) => ({
  id: 'r1',
  workspaceId: 'ws-1',
  petId: 'pet-1',
  pet: { id: 'pet-1', name: 'Bruno', imageUrl: null },
  createdByUserId: 'u1',
  title: 'Walk',
  type: RoutineType.WALK,
  emoji: null,
  notes: null,
  frequency: RoutineFrequency.DAILY,
  daysOfWeek: [],
  times: ['18:30', '07:30'],
  timezone: 'Asia/Dhaka',
  startDate: new Date('2026-12-01'),
  endDate: null,
  remindersEnabled: true,
  reminderMinutesBefore: 0,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  ...fields,
});

describe('RoutinesService', () => {
  let prisma: PrismaMock;
  const pets = { findOrFail: jest.fn().mockResolvedValue({ id: 'pet-1' }) };
  const users = { getTimezone: jest.fn().mockResolvedValue('Asia/Dhaka') };
  let service: RoutinesService;

  beforeEach(() => {
    prisma = mockPrisma();
    prisma.routine.create.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(routine(data)),
    );
    prisma.routine.update.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(
        routine(Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))),
      ),
    );
    service = new RoutinesService(prisma as never, pets as never, users as never);
  });

  it('lists every routine type with display metadata', () => {
    const types = service.listTypes();
    expect(types.map((type) => type.type)).toEqual(Object.values(RoutineType));
  });

  describe('create', () => {
    it('sorts times, defaults reminders and uses the user timezone', async () => {
      const dto = {
        petId: 'pet-1',
        title: 'Walk',
        type: RoutineType.WALK,
        frequency: RoutineFrequency.DAILY,
        times: ['18:30', '07:30'],
        startDate: '2026-12-10',
      };
      const created = await service.create('ws-1', 'u1', dto);
      const data = (prisma.routine.create.mock.calls[0][0] as { data: Record<string, unknown> })
        .data;
      expect(data).toMatchObject({
        times: ['07:30', '18:30'],
        timezone: 'Asia/Dhaka',
        remindersEnabled: true,
        daysOfWeek: [],
      });
      expect(created.times).toEqual(['07:30', '18:30']);
      expect(created.scheduleLabel).toEqual(expect.any(String));
    });

    it('requires days for weekly routines', async () => {
      await expect(
        service.create('ws-1', 'u1', {
          petId: 'pet-1',
          title: 'Bath',
          type: RoutineType.BATH,
          frequency: RoutineFrequency.WEEKLY,
          times: ['10:00'],
        }),
      ).rejects.toThrow('daysOfWeek is required');
    });

    it('rejects an end date before the start date and drops the end date for one-off routines', async () => {
      await expect(
        service.create('ws-1', 'u1', {
          petId: 'pet-1',
          title: 'x',
          type: RoutineType.OTHER,
          frequency: RoutineFrequency.DAILY,
          times: ['10:00'],
          startDate: '2026-12-10',
          endDate: '2026-12-01',
        }),
      ).rejects.toThrow('endDate must be on or after startDate');

      await service.create('ws-1', 'u1', {
        petId: 'pet-1',
        title: 'Vaccine',
        type: RoutineType.OTHER,
        frequency: RoutineFrequency.ONCE,
        times: ['10:00'],
        startDate: '2026-12-10',
        endDate: '2026-12-01',
      });
      const data = (prisma.routine.create.mock.calls[0][0] as { data: { endDate: unknown } }).data;
      expect(data.endDate).toBeNull();
    });

    it('checks the pet belongs to the household', async () => {
      pets.findOrFail.mockRejectedValueOnce(new Error('PET_NOT_FOUND'));
      await expect(
        service.create('ws-1', 'u1', {
          petId: 'other',
          title: 'x',
          type: RoutineType.WALK,
          frequency: RoutineFrequency.DAILY,
          times: ['10:00'],
        }),
      ).rejects.toThrow('PET_NOT_FOUND');
    });
  });

  it('lists active routines by default and can include inactive ones', async () => {
    prisma.routine.findMany.mockResolvedValue([routine()]);
    await service.list('ws-1', {});
    expect(prisma.routine.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isActive: true }) }),
    );
    await service.list('ws-1', { includeInactive: true, petId: 'pet-1' });
    expect(prisma.routine.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isActive: undefined, petId: 'pet-1' }),
      }),
    );
  });

  it('404s for routines outside the household', async () => {
    prisma.routine.findFirst.mockResolvedValue(null);
    await expect(service.get('ws-1', 'r9')).rejects.toMatchObject({ status: 404 });
  });

  describe('update', () => {
    it('keeps existing weekly days and end date when not sent', async () => {
      prisma.routine.findFirst.mockResolvedValue(
        routine({
          frequency: RoutineFrequency.WEEKLY,
          daysOfWeek: [2, 5],
          endDate: new Date('2027-01-01'),
        }),
      );
      await service.update('ws-1', 'r1', { title: 'Evening walk' });
      const data = (prisma.routine.update.mock.calls[0][0] as { data: Record<string, unknown> })
        .data;
      expect(data).toMatchObject({ daysOfWeek: [2, 5], title: 'Evening walk', times: undefined });
      expect(data.endDate).toEqual(new Date('2027-01-01'));
    });

    it('clears days when switching to daily and sorts new times', async () => {
      prisma.routine.findFirst.mockResolvedValue(
        routine({ frequency: RoutineFrequency.WEEKLY, daysOfWeek: [1] }),
      );
      await service.update('ws-1', 'r1', {
        frequency: RoutineFrequency.DAILY,
        times: ['20:00', '08:00'],
        endDate: null,
      });
      const data = (prisma.routine.update.mock.calls[0][0] as { data: Record<string, unknown> })
        .data;
      expect(data).toMatchObject({ daysOfWeek: [], times: ['08:00', '20:00'], endDate: null });
    });
  });

  it('soft-deletes and deactivates', async () => {
    prisma.routine.findFirst.mockResolvedValue(routine());
    await service.remove('ws-1', 'r1');
    expect(prisma.routine.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { deletedAt: expect.any(Date), isActive: false },
    });
  });
});
