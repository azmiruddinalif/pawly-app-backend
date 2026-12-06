import { HttpStatus, Injectable } from '@nestjs/common';
import { type Pet, type Prisma, type Routine, RoutineFrequency, RoutineType } from '@prisma/client';
import { AppException } from '../../common/exceptions/app.exception';
import { fromDbDate, todayIn, toDbDate } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { PetsService } from '../pets/pets.service';
import { UsersService } from '../users/users.service';
import { describeSchedule } from './domain/routine-occurrences';
import { ROUTINE_TYPE_META, routineEmoji } from './domain/routine-types';
import {
  type CreateRoutineDto,
  type RoutineDto,
  type RoutineTypeDto,
  type UpdateRoutineDto,
} from './dto/routine.dto';
import { ruleOf } from './routine-rule';

type RoutineWithPet = Routine & { pet: Pick<Pet, 'id' | 'name' | 'imageUrl'> };

const PET_SUMMARY = { select: { id: true, name: true, imageUrl: true } } as const;

function invalid(field: string, message: string): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', message, {
    errors: [{ field, messages: [message] }],
  });
}

export function toRoutineDto(routine: RoutineWithPet): RoutineDto {
  return {
    id: routine.id,
    pet: routine.pet,
    title: routine.title,
    type: routine.type,
    emoji: routineEmoji(routine.type, routine.emoji),
    notes: routine.notes,
    frequency: routine.frequency,
    daysOfWeek: routine.daysOfWeek,
    times: [...routine.times].sort(),
    timezone: routine.timezone,
    startDate: fromDbDate(routine.startDate),
    endDate: routine.endDate ? fromDbDate(routine.endDate) : null,
    remindersEnabled: routine.remindersEnabled,
    reminderMinutesBefore: routine.reminderMinutesBefore,
    isActive: routine.isActive,
    scheduleLabel: describeSchedule(ruleOf(routine)),
    createdAt: routine.createdAt,
    updatedAt: routine.updatedAt,
  };
}

@Injectable()
export class RoutinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly users: UsersService,
  ) {}

  listTypes(): RoutineTypeDto[] {
    return Object.values(RoutineType).map((type) => ({ type, ...ROUTINE_TYPE_META[type] }));
  }

  async create(workspaceId: string, userId: string, dto: CreateRoutineDto): Promise<RoutineDto> {
    await this.pets.findOrFail(workspaceId, dto.petId);
    const timezone = dto.timezone ?? (await this.users.getTimezone(userId));
    const startDate = dto.startDate ?? todayIn(timezone);
    const daysOfWeek = dto.frequency === RoutineFrequency.WEEKLY ? (dto.daysOfWeek ?? []) : [];
    const endDate = dto.frequency === RoutineFrequency.ONCE ? null : (dto.endDate ?? null);
    this.validateSchedule(dto.frequency, daysOfWeek, startDate, endDate);

    const routine = await this.prisma.routine.create({
      data: {
        workspaceId,
        petId: dto.petId,
        createdByUserId: userId,
        title: dto.title,
        type: dto.type,
        emoji: dto.emoji,
        notes: dto.notes,
        frequency: dto.frequency,
        daysOfWeek,
        times: [...dto.times].sort(),
        timezone,
        startDate: toDbDate(startDate),
        endDate: endDate ? toDbDate(endDate) : null,
        remindersEnabled: dto.remindersEnabled ?? true,
        reminderMinutesBefore: dto.reminderMinutesBefore ?? 0,
      },
      include: { pet: PET_SUMMARY },
    });
    return toRoutineDto(routine);
  }

  async list(
    workspaceId: string,
    filters: { petId?: string; includeInactive?: boolean },
  ): Promise<RoutineDto[]> {
    const routines = await this.prisma.routine.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        petId: filters.petId,
        isActive: filters.includeInactive ? undefined : true,
        pet: { deletedAt: null },
      },
      include: { pet: PET_SUMMARY },
      orderBy: [{ createdAt: 'asc' }],
    });
    return routines.map(toRoutineDto);
  }

  async get(workspaceId: string, routineId: string): Promise<RoutineDto> {
    return toRoutineDto(await this.findOrFail(workspaceId, routineId));
  }

  async update(workspaceId: string, routineId: string, dto: UpdateRoutineDto): Promise<RoutineDto> {
    const current = await this.findOrFail(workspaceId, routineId);

    const frequency = dto.frequency ?? current.frequency;
    const daysOfWeek =
      frequency === RoutineFrequency.WEEKLY ? (dto.daysOfWeek ?? current.daysOfWeek) : [];
    const startDate = dto.startDate ?? fromDbDate(current.startDate);
    const endDate =
      frequency === RoutineFrequency.ONCE
        ? null
        : dto.endDate !== undefined
          ? dto.endDate
          : current.endDate
            ? fromDbDate(current.endDate)
            : null;
    this.validateSchedule(frequency, daysOfWeek, startDate, endDate);

    const data: Prisma.RoutineUpdateInput = {
      title: dto.title,
      type: dto.type,
      emoji: dto.emoji,
      notes: dto.notes,
      frequency,
      daysOfWeek,
      times: dto.times ? [...dto.times].sort() : undefined,
      timezone: dto.timezone,
      startDate: toDbDate(startDate),
      endDate: endDate ? toDbDate(endDate) : null,
      remindersEnabled: dto.remindersEnabled,
      reminderMinutesBefore: dto.reminderMinutesBefore,
      isActive: dto.isActive,
    };
    const routine = await this.prisma.routine.update({
      where: { id: routineId },
      data,
      include: { pet: PET_SUMMARY },
    });
    return toRoutineDto(routine);
  }

  /** Soft delete: past logs stay visible in the activity history. */
  async remove(workspaceId: string, routineId: string): Promise<void> {
    await this.findOrFail(workspaceId, routineId);
    await this.prisma.routine.update({
      where: { id: routineId },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  async findOrFail(workspaceId: string, routineId: string): Promise<RoutineWithPet> {
    const routine = await this.prisma.routine.findFirst({
      where: { id: routineId, workspaceId, deletedAt: null, pet: { deletedAt: null } },
      include: { pet: PET_SUMMARY },
    });
    if (!routine) {
      throw new AppException(HttpStatus.NOT_FOUND, 'ROUTINE_NOT_FOUND', 'Routine not found');
    }
    return routine;
  }

  private validateSchedule(
    frequency: RoutineFrequency,
    daysOfWeek: number[],
    startDate: string,
    endDate: string | null,
  ): void {
    if (frequency === RoutineFrequency.WEEKLY && daysOfWeek.length === 0) {
      throw invalid('daysOfWeek', 'daysOfWeek is required for WEEKLY routines');
    }
    if (endDate && endDate < startDate) {
      throw invalid('endDate', 'endDate must be on or after startDate');
    }
  }
}
