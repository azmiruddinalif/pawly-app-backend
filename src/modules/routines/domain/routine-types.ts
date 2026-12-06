import { RoutineType } from '@prisma/client';

export const ROUTINE_TYPE_META: Record<RoutineType, { label: string; emoji: string }> = {
  [RoutineType.FEEDING]: { label: 'Feeding', emoji: '🍖' },
  [RoutineType.WALK]: { label: 'Walk', emoji: '🦮' },
  [RoutineType.MEDICATION]: { label: 'Medication', emoji: '💊' },
  [RoutineType.GROOMING]: { label: 'Grooming', emoji: '✂️' },
  [RoutineType.BATH]: { label: 'Bath', emoji: '🛁' },
  [RoutineType.PLAY]: { label: 'Play', emoji: '🎾' },
  [RoutineType.TRAINING]: { label: 'Training', emoji: '🎓' },
  [RoutineType.VET_VISIT]: { label: 'Vet visit', emoji: '🩺' },
  [RoutineType.WATER]: { label: 'Fresh water', emoji: '💧' },
  [RoutineType.LITTER]: { label: 'Litter box', emoji: '🧹' },
  [RoutineType.WATER_CHANGE]: { label: 'Water change', emoji: '🪣' },
  [RoutineType.SLEEP]: { label: 'Sleep', emoji: '😴' },
  [RoutineType.OTHER]: { label: 'Other', emoji: '🐾' },
};

export function routineEmoji(type: RoutineType, custom: string | null): string {
  return custom ?? ROUTINE_TYPE_META[type].emoji;
}
