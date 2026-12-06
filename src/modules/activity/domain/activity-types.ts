import { ActivityType } from '@prisma/client';

export interface ActivityTypeMeta {
  label: string;
  labelBn: string;
  emoji: string;
  /** Default unit for `quantity` when the client sends none. */
  unit: string | null;
  /** Logs with a duration (endedAt) */
  timed: boolean;
}

export const ACTIVITY_TYPE_META: Record<ActivityType, ActivityTypeMeta> = {
  [ActivityType.MEAL]: { label: 'Meal', labelBn: 'খাবার', emoji: '🍖', unit: 'g', timed: false },
  [ActivityType.WATER]: { label: 'Water', labelBn: 'পানি', emoji: '💧', unit: 'ml', timed: false },
  [ActivityType.PEE]: { label: 'Pee', labelBn: 'প্রস্রাব', emoji: '💦', unit: null, timed: false },
  [ActivityType.POTTY]: {
    label: 'Poop',
    labelBn: 'পায়খানা',
    emoji: '💩',
    unit: null,
    timed: false,
  },
  [ActivityType.LITTER]: {
    label: 'Litter box',
    labelBn: 'লিটার বক্স',
    emoji: '🧹',
    unit: null,
    timed: false,
  },
  [ActivityType.SLEEP]: { label: 'Sleep', labelBn: 'ঘুম', emoji: '😴', unit: 'min', timed: true },
  [ActivityType.PLAY]: { label: 'Play', labelBn: 'খেলা', emoji: '🎾', unit: 'min', timed: true },
  [ActivityType.WALK]: { label: 'Walk', labelBn: 'হাঁটা', emoji: '🦮', unit: 'min', timed: true },
  [ActivityType.WEIGHT]: { label: 'Weight', labelBn: 'ওজন', emoji: '⚖️', unit: 'kg', timed: false },
  [ActivityType.MEDICINE]: {
    label: 'Medicine',
    labelBn: 'ওষুধ',
    emoji: '💊',
    unit: null,
    timed: false,
  },
  [ActivityType.GROOMING]: {
    label: 'Grooming',
    labelBn: 'গ্রুমিং',
    emoji: '✂️',
    unit: null,
    timed: false,
  },
  [ActivityType.WATER_CHANGE]: {
    label: 'Water change',
    labelBn: 'পানি পরিবর্তন',
    emoji: '🪣',
    unit: null,
    timed: false,
  },
  [ActivityType.SYMPTOM]: {
    label: 'Symptom',
    labelBn: 'উপসর্গ',
    emoji: '🤒',
    unit: null,
    timed: false,
  },
  [ActivityType.OTHER]: {
    label: 'Other',
    labelBn: 'অন্যান্য',
    emoji: '🐾',
    unit: null,
    timed: false,
  },
};

/** Minutes for timed logs: endedAt − occurredAt, else quantity when it is in minutes. */
export function durationMinutes(log: {
  occurredAt: Date;
  endedAt: Date | null;
  quantity: number | null;
  unit: string | null;
}): number | null {
  if (log.endedAt)
    return Math.max(0, Math.round((log.endedAt.getTime() - log.occurredAt.getTime()) / 60_000));
  if (log.quantity !== null && log.unit === 'min') return log.quantity;
  if (log.quantity !== null && log.unit === 'h') return log.quantity * 60;
  return null;
}
