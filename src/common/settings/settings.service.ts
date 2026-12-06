import { Injectable } from '@nestjs/common';
import { type Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma/prisma.service';

export interface PlatformSettings {
  maintenance: { enabled: boolean; message: string | null };
  commission: { consultPercent: number; shopPercent: number };
  delivery: { insideDhakaMinor: number; outsideDhakaMinor: number; freeOverMinor: number };
  booking: {
    holdMinutes: number;
    cancelFreeHours: number;
    rescheduleMinHours: number;
    reminderMinutesBefore: number[];
  };
  payouts: { scheduleDays: number; minimumMinor: number };
  referral: { rewardPlanCode: string; rewardDays: number; maxRewardsPerUser: number };
  sms: { dailyLimitPerNumber: number; dailyLimitTotal: number; costAlertSegments: number };
  support: { phone: string | null; email: string | null };
}

const DEFAULTS: PlatformSettings = {
  maintenance: { enabled: false, message: null },
  commission: { consultPercent: 15, shopPercent: 10 },
  delivery: { insideDhakaMinor: 6000, outsideDhakaMinor: 12000, freeOverMinor: 200000 },
  booking: {
    holdMinutes: 15,
    cancelFreeHours: 6,
    rescheduleMinHours: 3,
    reminderMinutesBefore: [1440, 60],
  },
  payouts: { scheduleDays: 7, minimumMinor: 50000 },
  referral: { rewardPlanCode: 'PET_PLUS_MONTHLY', rewardDays: 30, maxRewardsPerUser: 12 },
  sms: { dailyLimitPerNumber: 10, dailyLimitTotal: 5000, costAlertSegments: 4000 },
  support: { phone: null, email: 'support@pawly.com.bd' },
};

const CACHE_MS = 30_000;

/** Platform settings stored in `system_settings`, editable from the Admin Panel, cached briefly. */
@Injectable()
export class SettingsService {
  private cache = new Map<string, { value: unknown; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async get<K extends keyof PlatformSettings>(key: K): Promise<PlatformSettings[K]> {
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) {
      return cached.value as PlatformSettings[K];
    }
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    const value = {
      ...DEFAULTS[key],
      ...((row?.value as object | null) ?? {}),
    };
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }

  async all(): Promise<Record<string, unknown>> {
    const rows = await this.prisma.systemSetting.findMany();
    const result: Record<string, unknown> = { ...DEFAULTS };
    for (const row of rows) {
      result[row.key] = {
        ...((DEFAULTS as unknown as Record<string, object>)[row.key] ?? {}),
        ...(row.value as object),
      };
    }
    return result;
  }

  async set(key: string, value: Prisma.InputJsonValue, userId?: string): Promise<void> {
    await this.prisma.systemSetting.upsert({
      where: { key },
      create: { key, value, updatedByUserId: userId },
      update: { value, updatedByUserId: userId },
    });
    this.cache.delete(key);
  }
}
