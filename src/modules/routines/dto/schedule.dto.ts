import { RoutineType } from '@prisma/client';

export enum OccurrenceStatus {
  DONE = 'DONE',
  SKIPPED = 'SKIPPED',
  /** Past the grace period with no log */
  MISSED = 'MISSED',
  /** Time has come, still within the grace period */
  DUE = 'DUE',
  UPCOMING = 'UPCOMING',
}

export const STATUS_EMOJI: Record<OccurrenceStatus, string> = {
  [OccurrenceStatus.DONE]: '✅',
  [OccurrenceStatus.SKIPPED]: '⏭️',
  [OccurrenceStatus.MISSED]: '😿',
  [OccurrenceStatus.DUE]: '⏰',
  [OccurrenceStatus.UPCOMING]: '🕒',
};

export class ScheduleEntryDto {
  routineId!: string;
  /** Present once the occurrence was logged; use it to update/undo the log */
  logId!: string | null;
  petId!: string;
  /** @example "Bruno" */
  petName!: string;
  petImageUrl!: string | null;
  /** @example "Morning walk" */
  title!: string;
  type!: RoutineType;
  /** Routine emoji @example "🦮" */
  emoji!: string;
  /** Pass to `POST /routine-logs` @example "2026-12-06T02:00:00.000Z" */
  scheduledFor!: Date;
  /** Local time in the user's timezone @example "08:00" */
  localTime!: string;
  status!: OccurrenceStatus;
  /** ✅ done, ⏭️ skipped, 😿 missed, ⏰ due, 🕒 upcoming @example "✅" */
  statusEmoji!: string;
  note!: string | null;
  loggedAt!: Date | null;
}

export class DaySummaryDto {
  total!: number;
  done!: number;
  skipped!: number;
  missed!: number;
  due!: number;
  upcoming!: number;
  /** done / total, 0-100 @example 50 */
  completionPercent!: number;
  /** 🌟 all done, 😿 something missed, 👍 progress, 🕒 nothing yet, null with no routines @example "👍" */
  emoji!: string | null;
}
