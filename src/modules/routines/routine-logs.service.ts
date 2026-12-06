import { HttpStatus, Injectable } from '@nestjs/common';
import { type RoutineLog } from '@prisma/client';
import { AppException } from '../../common/exceptions/app.exception';
import { PrismaService } from '../../database/prisma/prisma.service';
import { isOccurrence } from './domain/routine-occurrences';
import {
  type CreateRoutineLogDto,
  type RoutineLogDto,
  type UpdateRoutineLogDto,
} from './dto/routine-log.dto';
import { ruleOf } from './routine-rule';
import { RoutinesService } from './routines.service';

/** How far ahead an occurrence may be marked (e.g. feeding a bit early). */
const MAX_EARLY_LOG_MS = 12 * 60 * 60 * 1000;

function toDto(log: RoutineLog): RoutineLogDto {
  return {
    id: log.id,
    routineId: log.routineId,
    petId: log.petId,
    scheduledFor: log.scheduledFor,
    status: log.status,
    note: log.note,
    loggedAt: log.loggedAt,
    loggedByUserId: log.loggedByUserId,
  };
}

@Injectable()
export class RoutineLogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly routines: RoutinesService,
  ) {}

  /** Marks one occurrence done/skipped. Idempotent: logging it again updates the existing log. */
  async log(workspaceId: string, userId: string, dto: CreateRoutineLogDto): Promise<RoutineLogDto> {
    const routine = await this.routines.findOrFail(workspaceId, dto.routineId);
    const scheduledFor = new Date(dto.scheduledFor);

    if (!isOccurrence(ruleOf(routine), scheduledFor)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'NOT_A_SCHEDULED_OCCURRENCE',
        'scheduledFor does not match a scheduled time of this routine',
      );
    }
    if (scheduledFor.getTime() - Date.now() > MAX_EARLY_LOG_MS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'OCCURRENCE_TOO_FAR_AHEAD',
        'This routine is not due yet',
      );
    }

    const log = await this.prisma.routineLog.upsert({
      where: { routineId_scheduledFor: { routineId: routine.id, scheduledFor } },
      create: {
        workspaceId,
        routineId: routine.id,
        petId: routine.petId,
        loggedByUserId: userId,
        scheduledFor,
        status: dto.status,
        note: dto.note,
      },
      update: { status: dto.status, note: dto.note, loggedByUserId: userId, loggedAt: new Date() },
    });
    return toDto(log);
  }

  async update(
    workspaceId: string,
    logId: string,
    dto: UpdateRoutineLogDto,
  ): Promise<RoutineLogDto> {
    await this.findOrFail(workspaceId, logId);
    const log = await this.prisma.routineLog.update({
      where: { id: logId },
      data: { status: dto.status, note: dto.note },
    });
    return toDto(log);
  }

  /** Undo: the occurrence goes back to pending (or missed, once past the grace period). */
  async remove(workspaceId: string, logId: string): Promise<void> {
    await this.findOrFail(workspaceId, logId);
    await this.prisma.routineLog.delete({ where: { id: logId } });
  }

  private async findOrFail(workspaceId: string, logId: string): Promise<RoutineLog> {
    const log = await this.prisma.routineLog.findFirst({ where: { id: logId, workspaceId } });
    if (!log) {
      throw new AppException(HttpStatus.NOT_FOUND, 'ROUTINE_LOG_NOT_FOUND', 'Log entry not found');
    }
    return log;
  }
}
