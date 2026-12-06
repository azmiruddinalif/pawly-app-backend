import { Injectable } from '@nestjs/common';
import { type RoutineTemplate } from '@prisma/client';
import { badRequest } from '../../common/exceptions/errors';
import { todayIn } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { ageFrom } from '../pets/pet.mapper';
import { PetsService } from '../pets/pets.service';
import { UsersService } from '../users/users.service';
import { routineEmoji } from './domain/routine-types';
import { type RoutineDto } from './dto/routine.dto';
import { type ApplyRoutineTemplatesDto, type RoutineTemplateDto } from './dto/routine-template.dto';
import { RoutinesService } from './routines.service';

/** Species- and age-based starter routines (KAN-118), e.g. puppy feeding 4×/day, adult cat litter. */
@Injectable()
export class RoutineTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly users: UsersService,
    private readonly routines: RoutinesService,
  ) {}

  async suggest(workspaceId: string, userId: string, petId: string): Promise<RoutineTemplateDto[]> {
    const { templates, added } = await this.load(workspaceId, userId, petId);
    return templates.map((template) => this.toDto(template, added.has(template.id)));
  }

  async apply(
    workspaceId: string,
    userId: string,
    dto: ApplyRoutineTemplatesDto,
  ): Promise<RoutineDto[]> {
    const { templates, added } = await this.load(workspaceId, userId, dto.petId);
    const chosen = dto.templateIds
      ? dto.templateIds.map((id) => {
          const template = templates.find((candidate) => candidate.id === id);
          if (!template)
            throw badRequest('TEMPLATE_NOT_SUGGESTED', 'Template does not apply to this pet');
          return template;
        })
      : templates;

    const created: RoutineDto[] = [];
    for (const template of chosen.filter((candidate) => !added.has(candidate.id))) {
      const routine = await this.routines.create(workspaceId, userId, {
        petId: dto.petId,
        title: template.title,
        type: template.type,
        emoji: template.emoji ?? undefined,
        notes: template.notes ?? undefined,
        frequency: template.frequency,
        daysOfWeek: template.daysOfWeek,
        times: template.times,
      });
      await this.prisma.routine.update({
        where: { id: routine.id },
        data: { templateId: template.id },
      });
      created.push(routine);
    }
    return created;
  }

  private async load(workspaceId: string, userId: string, petId: string) {
    const pet = await this.pets.findOrFail(workspaceId, petId);
    const today = todayIn(await this.users.getTimezone(userId));
    const ageMonths = pet.birthDate
      ? (() => {
          const age = ageFrom(pet.birthDate, today);
          return age.years * 12 + age.months;
        })()
      : null;

    const [candidates, existing] = await Promise.all([
      this.prisma.routineTemplate.findMany({
        where: { categoryId: pet.categoryId, isActive: true },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.routine.findMany({
        where: { petId, deletedAt: null, templateId: { not: null } },
        select: { templateId: true },
      }),
    ]);
    const templates = candidates.filter((template) => {
      if (ageMonths === null) {
        // Unknown age: offer the adult (open-ended) set.
        return template.maxAgeMonths === null;
      }
      return (
        (template.minAgeMonths ?? 0) <= ageMonths &&
        (template.maxAgeMonths === null || ageMonths <= template.maxAgeMonths)
      );
    });
    return { templates, added: new Set(existing.map((routine) => routine.templateId!)) };
  }

  private toDto(template: RoutineTemplate, alreadyAdded: boolean): RoutineTemplateDto {
    return {
      id: template.id,
      title: template.title,
      titleBn: template.titleBn,
      type: template.type,
      emoji: routineEmoji(template.type, template.emoji),
      frequency: template.frequency,
      daysOfWeek: template.daysOfWeek,
      times: template.times,
      notes: template.notes,
      alreadyAdded,
    };
  }
}
