import { Prisma } from '@prisma/client';
import { mockFileStorage, mockPrisma, type PrismaMock } from '../../testing';
import { PetsService } from './pets.service';

const CATEGORY = {
  id: 'cat-dog',
  code: 'DOG',
  name: 'Dog',
  nameBn: 'কুকুর',
  emoji: '🐶',
  sortOrder: 1,
  isActive: true,
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const pet = (fields: object = {}) => ({
  id: 'pet-1',
  workspaceId: 'ws-1',
  categoryId: CATEGORY.id,
  category: CATEGORY,
  name: 'Bruno',
  breed: 'Labrador',
  birthDate: new Date('2023-01-15'),
  gender: 'MALE',
  weightKg: null,
  neutered: null,
  color: null,
  imageUrl: null,
  healthNote: null,
  microchipId: null,
  passportNumber: null,
  registrationNo: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  deletedAt: null,
  ...fields,
});

describe('PetsService', () => {
  let prisma: PrismaMock;
  let storage: ReturnType<typeof mockFileStorage>;
  const users = { getTimezone: jest.fn().mockResolvedValue('Asia/Dhaka') };
  const subscriptions = { assertCanAddPet: jest.fn().mockResolvedValue(undefined) };
  const referrals = { qualify: jest.fn().mockResolvedValue(undefined) };
  let service: PetsService;

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-10T06:00:00Z'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
    prisma = mockPrisma();
    storage = mockFileStorage();
    prisma.petCategory.findFirst.mockResolvedValue({ id: CATEGORY.id });
    service = new PetsService(
      prisma as never,
      users as never,
      subscriptions as never,
      referrals as never,
      storage,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('lists active categories and breeds', async () => {
    prisma.petCategory.findMany.mockResolvedValue([CATEGORY]);
    prisma.breed.findMany.mockResolvedValue([{ id: 'b1', name: 'Labrador' }]);
    await expect(service.listCategories()).resolves.toEqual([
      expect.objectContaining({ code: 'DOG' }),
    ]);
    await expect(service.listBreeds(CATEGORY.id)).resolves.toEqual([
      { id: 'b1', name: 'Labrador' },
    ]);
  });

  it('rejects an unknown category', async () => {
    prisma.petCategory.findFirst.mockResolvedValue(null);
    await expect(service.listBreeds('nope')).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'PET_CATEGORY_NOT_FOUND' }),
    });
  });

  describe('create', () => {
    it('checks the plan limit, records the first weight and qualifies the referral', async () => {
      prisma.pet.create.mockResolvedValue(pet({ weightKg: new Prisma.Decimal(28.5) }));
      const dto = { categoryId: CATEGORY.id, name: 'Bruno', breed: 'Labrador', weightKg: 28.5 };
      await expect(service.create('ws-1', 'user-1', dto)).resolves.toMatchObject({
        id: 'pet-1',
        name: 'Bruno',
      });
      expect(subscriptions.assertCanAddPet).toHaveBeenCalledWith('ws-1');
      const data = (prisma.pet.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
      expect(data.weights).toEqual({ create: { weightKg: 28.5, measuredAt: expect.any(Date) } });
      expect(referrals.qualify).toHaveBeenCalledWith('user-1');
    });

    it('turns ageInMonths into an approximate birth date in the user timezone', async () => {
      prisma.pet.create.mockResolvedValue(pet());
      await service.create('ws-1', 'user-1', {
        categoryId: CATEGORY.id,
        name: 'Pup',
        breed: 'Mixed',
        ageInMonths: 6,
      });
      const data = (prisma.pet.create.mock.calls[0][0] as { data: { birthDate: Date } }).data;
      expect(data.birthDate.toISOString().slice(0, 10)).toBe('2026-06-10');
    });

    it('rejects birthDate together with ageInMonths, and future birth dates', async () => {
      await expect(
        service.create('ws-1', 'u', {
          categoryId: CATEGORY.id,
          name: 'x',
          breed: 'y',
          birthDate: '2025-01-01',
          ageInMonths: 3,
        }),
      ).rejects.toThrow('not both');
      await expect(
        service.create('ws-1', 'u', {
          categoryId: CATEGORY.id,
          name: 'x',
          breed: 'y',
          birthDate: '2030-01-01',
        }),
      ).rejects.toThrow('future');
      expect(prisma.pet.create).not.toHaveBeenCalled();
    });

    it('does not create a pet past the plan limit', async () => {
      subscriptions.assertCanAddPet.mockRejectedValueOnce(new Error('PLAN_LIMIT_REACHED'));
      await expect(
        service.create('ws-1', 'u', { categoryId: CATEGORY.id, name: 'x', breed: 'y' }),
      ).rejects.toThrow('PLAN_LIMIT_REACHED');
      expect(prisma.pet.create).not.toHaveBeenCalled();
    });
  });

  it('scopes reads to the household and 404s for other pets', async () => {
    prisma.pet.findFirst.mockResolvedValue(null);
    await expect(service.get('ws-2', 'u', 'pet-1')).rejects.toMatchObject({ status: 404 });
    expect(prisma.pet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pet-1', workspaceId: 'ws-2', deletedAt: null } }),
    );
  });

  it('returns the detail with health info', async () => {
    prisma.pet.findFirst.mockResolvedValue(
      pet({ healthRecords: [], healthNote: 'Allergic to chicken' }),
    );
    await expect(service.get('ws-1', 'u', 'pet-1')).resolves.toMatchObject({
      id: 'pet-1',
      healthInfo: expect.anything(),
    });
  });

  it('lists pets', async () => {
    prisma.pet.findMany.mockResolvedValue([pet(), pet({ id: 'pet-2', name: 'Mini' })]);
    await expect(service.list('ws-1', 'u')).resolves.toHaveLength(2);
  });

  describe('update', () => {
    beforeEach(() => prisma.pet.findFirst.mockResolvedValue(pet()));

    it('adds a weight entry and clears the birth date when asked', async () => {
      prisma.pet.update.mockResolvedValue(pet());
      await service.update('ws-1', 'u', 'pet-1', {
        weightKg: 30,
        birthDate: null,
        categoryId: CATEGORY.id,
      });
      const data = (prisma.pet.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;
      expect(data.weights).toEqual({ create: { weightKg: 30, measuredAt: expect.any(Date) } });
      expect(data.birthDate).toBeNull();
    });

    it('leaves the birth date alone when not sent', async () => {
      prisma.pet.update.mockResolvedValue(pet());
      await service.update('ws-1', 'u', 'pet-1', { name: 'Brunoo' });
      const data = (prisma.pet.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty('birthDate');
    });
  });

  it('soft-deletes the pet and deactivates its routines atomically', async () => {
    prisma.pet.findFirst.mockResolvedValue(pet());
    await service.remove('ws-1', 'pet-1');
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.pet.update).toHaveBeenCalledWith({
      where: { id: 'pet-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(prisma.routine.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }),
    );
  });

  describe('images', () => {
    it('requires a file', async () => {
      await expect(service.setImage('ws-1', 'u', 'pet-1', undefined)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'IMAGE_REQUIRED' }),
      });
    });

    it('stores the new image and deletes the old one', async () => {
      prisma.pet.findFirst.mockResolvedValue(pet({ imageUrl: 'http://files.test/old.jpg' }));
      prisma.pet.update.mockResolvedValue(pet({ imageUrl: 'http://files.test/image.jpg' }));
      await service.setImage('ws-1', 'u', 'pet-1', { buffer: PNG } as Express.Multer.File);
      expect(storage.save).toHaveBeenCalledWith('pets/ws-1', PNG, expect.any(String));
      expect(storage.deleteByUrl).toHaveBeenCalledWith('http://files.test/old.jpg');
    });

    it('removes the image', async () => {
      prisma.pet.findFirst.mockResolvedValue(pet({ imageUrl: 'http://files.test/old.jpg' }));
      prisma.pet.update.mockResolvedValue(pet());
      await service.removeImage('ws-1', 'u', 'pet-1');
      expect(prisma.pet.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { imageUrl: null } }),
      );
      expect(storage.deleteByUrl).toHaveBeenCalledWith('http://files.test/old.jpg');
    });
  });
});
