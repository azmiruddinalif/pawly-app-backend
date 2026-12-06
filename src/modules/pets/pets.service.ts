import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Pet, type PetCategory, type Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { AppException } from '../../common/exceptions/app.exception';
import { todayIn, toDbDate } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FILE_STORAGE, type FileStorage } from '../../infrastructure/storage/file-storage';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { UsersService } from '../users/users.service';
import { ReferralsService } from '../promotions/referrals.service';
import { type BreedDto } from './dto/pet-category.dto';
import {
  type CreatePetDto,
  type PetDetailDto,
  type PetDto,
  type UpdatePetDto,
} from './dto/pet.dto';
import { type PetCategoryDto } from './dto/pet-category.dto';
import { detectImageExtension } from './image-file';
import { toCategoryDto, toHealthInfoDto, toPetDto } from './pet.mapper';

type PetWithCategory = Pet & { category: PetCategory };

@Injectable()
export class PetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly subscriptions: SubscriptionsService,
    private readonly referrals: ReferralsService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  async listCategories(): Promise<PetCategoryDto[]> {
    const categories = await this.prisma.petCategory.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    return categories.map(toCategoryDto);
  }

  async listBreeds(categoryId: string): Promise<BreedDto[]> {
    await this.assertCategory(categoryId);
    const breeds = await this.prisma.breed.findMany({
      where: { categoryId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return breeds.map((breed) => ({ id: breed.id, name: breed.name }));
  }

  async create(workspaceId: string, userId: string, dto: CreatePetDto): Promise<PetDto> {
    await this.assertCategory(dto.categoryId);
    await this.subscriptions.assertCanAddPet(workspaceId);
    const today = todayIn(await this.users.getTimezone(userId));

    const pet = await this.prisma.pet.create({
      data: {
        workspaceId,
        categoryId: dto.categoryId,
        name: dto.name,
        breed: dto.breed,
        birthDate: this.resolveBirthDate(dto, today),
        gender: dto.gender,
        weightKg: dto.weightKg,
        healthNote: dto.healthNote,
        neutered: dto.neutered,
        color: dto.color,
        microchipId: dto.microchipId,
        passportNumber: dto.passportNumber,
        registrationNo: dto.registrationNo,
        ...(dto.weightKg
          ? { weights: { create: { weightKg: dto.weightKg, measuredAt: new Date() } } }
          : {}),
      },
      include: { category: true },
    });
    await this.referrals.qualify(userId);
    return toPetDto(pet, today);
  }

  async list(workspaceId: string, userId: string): Promise<PetDto[]> {
    const today = todayIn(await this.users.getTimezone(userId));
    const pets = await this.prisma.pet.findMany({
      where: { workspaceId, deletedAt: null },
      include: { category: true },
      orderBy: { createdAt: 'asc' },
    });
    return pets.map((pet) => toPetDto(pet, today));
  }

  async get(workspaceId: string, userId: string, petId: string): Promise<PetDetailDto> {
    const today = todayIn(await this.users.getTimezone(userId));
    const pet = await this.prisma.pet.findFirst({
      where: { id: petId, workspaceId, deletedAt: null },
      include: {
        category: true,
        healthRecords: { orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] },
      },
    });
    if (!pet) {
      throw this.notFound();
    }
    return {
      ...toPetDto(pet, today),
      healthInfo: toHealthInfoDto(pet.healthRecords, pet.healthNote),
    };
  }

  async update(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: UpdatePetDto,
  ): Promise<PetDto> {
    await this.findOrFail(workspaceId, petId);
    if (dto.categoryId) {
      await this.assertCategory(dto.categoryId);
    }
    const today = todayIn(await this.users.getTimezone(userId));

    const data: Prisma.PetUncheckedUpdateInput = {
      categoryId: dto.categoryId,
      name: dto.name,
      breed: dto.breed,
      gender: dto.gender,
      weightKg: dto.weightKg,
      healthNote: dto.healthNote,
      neutered: dto.neutered,
      color: dto.color,
      microchipId: dto.microchipId,
      passportNumber: dto.passportNumber,
      registrationNo: dto.registrationNo,
    };
    if (dto.weightKg) {
      data.weights = { create: { weightKg: dto.weightKg, measuredAt: new Date() } };
    }
    if (dto.birthDate !== undefined || dto.ageInMonths !== undefined) {
      data.birthDate = this.resolveBirthDate(dto, today) ?? null;
    }

    const pet = await this.prisma.pet.update({
      where: { id: petId },
      data,
      include: { category: true },
    });
    return toPetDto(pet, today);
  }

  /** Soft-deletes the pet and its routines; history stays for reporting. */
  async remove(workspaceId: string, petId: string): Promise<void> {
    await this.findOrFail(workspaceId, petId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.pet.update({ where: { id: petId }, data: { deletedAt: now } }),
      this.prisma.routine.updateMany({
        where: { petId, deletedAt: null },
        data: { deletedAt: now, isActive: false },
      }),
    ]);
  }

  async setImage(
    workspaceId: string,
    userId: string,
    petId: string,
    file: Express.Multer.File | undefined,
  ): Promise<PetDto> {
    if (!file) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IMAGE_REQUIRED',
        'Attach an image in the "image" field',
      );
    }
    const existing = await this.findOrFail(workspaceId, petId);
    const extension = detectImageExtension(file.buffer);
    const stored = await this.storage.save(`pets/${workspaceId}`, file.buffer, extension);

    const pet = await this.prisma.pet.update({
      where: { id: petId },
      data: { imageUrl: stored.url },
      include: { category: true },
    });
    if (existing.imageUrl) {
      await this.storage.deleteByUrl(existing.imageUrl);
    }
    return toPetDto(pet, todayIn(await this.users.getTimezone(userId)));
  }

  async removeImage(workspaceId: string, userId: string, petId: string): Promise<PetDto> {
    const existing = await this.findOrFail(workspaceId, petId);
    const pet = await this.prisma.pet.update({
      where: { id: petId },
      data: { imageUrl: null },
      include: { category: true },
    });
    if (existing.imageUrl) {
      await this.storage.deleteByUrl(existing.imageUrl);
    }
    return toPetDto(pet, todayIn(await this.users.getTimezone(userId)));
  }

  async findOrFail(workspaceId: string, petId: string): Promise<PetWithCategory> {
    const pet = await this.prisma.pet.findFirst({
      where: { id: petId, workspaceId, deletedAt: null },
      include: { category: true },
    });
    if (!pet) {
      throw this.notFound();
    }
    return pet;
  }

  private resolveBirthDate(
    dto: Pick<CreatePetDto, 'birthDate' | 'ageInMonths'>,
    today: string,
  ): Date | null | undefined {
    if (dto.birthDate && dto.ageInMonths !== undefined) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        'Send either birthDate or ageInMonths, not both',
        { errors: [{ field: 'ageInMonths', messages: ['cannot be combined with birthDate'] }] },
      );
    }
    if (dto.ageInMonths !== undefined) {
      const approximate = DateTime.fromISO(today, { zone: 'utc' }).minus({
        months: dto.ageInMonths,
      });
      return toDbDate(approximate.toISODate()!);
    }
    if (dto.birthDate) {
      if (dto.birthDate > today) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          'birthDate cannot be in the future',
          {
            errors: [{ field: 'birthDate', messages: ['birthDate cannot be in the future'] }],
          },
        );
      }
      return toDbDate(dto.birthDate);
    }
    return dto.birthDate === null ? null : undefined;
  }

  private async assertCategory(categoryId: string): Promise<void> {
    const category = await this.prisma.petCategory.findFirst({
      where: { id: categoryId, isActive: true },
      select: { id: true },
    });
    if (!category) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'PET_CATEGORY_NOT_FOUND',
        'Unknown pet category',
        {
          field: 'categoryId',
        },
      );
    }
  }

  private notFound(): AppException {
    return new AppException(HttpStatus.NOT_FOUND, 'PET_NOT_FOUND', 'Pet not found');
  }
}
