import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type AppVersionPolicy, type FeatureFlag, Prisma, type ClientApp } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import {
  type AppConfigDto,
  type AppConfigQueryDto,
  type FeatureFlagDto,
  type FeatureFlagInputDto,
  type VersionPolicyDto,
  type VersionPolicyInputDto,
} from './dto/app-config.dto';

const CACHE_MS = 15_000;
/** Settings that admins may edit through the generic settings endpoint. */
export const EDITABLE_SETTINGS = [
  'maintenance',
  'commission',
  'delivery',
  'booking',
  'payouts',
  'referral',
  'sms',
  'support',
] as const;

/** Compares "1.10.0" > "1.9.3". */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** Stable 0–99 bucket per flag and subject, so a rollout does not flicker between requests. */
export function rolloutBucket(flagKey: string, subject: string): number {
  return createHash('sha256').update(`${flagKey}:${subject}`).digest().readUInt32BE(0) % 100;
}

export function flagEnabled(
  flag: Pick<FeatureFlag, 'key' | 'enabled' | 'apps' | 'rolloutPercent'>,
  app: ClientApp | undefined,
  subject: string | undefined,
): boolean {
  if (!flag.enabled) return false;
  if (flag.apps.length > 0 && (!app || !flag.apps.includes(app))) return false;
  if (flag.rolloutPercent >= 100) return true;
  if (flag.rolloutPercent <= 0 || !subject) return false;
  return rolloutBucket(flag.key, subject) < flag.rolloutPercent;
}

/** App config (KAN-131): maintenance mode, force update, feature flags and editable platform settings. */
@Injectable()
export class AppConfigService {
  private flagsCache: { at: number; flags: FeatureFlag[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async config(query: AppConfigQueryDto, userId?: string): Promise<AppConfigDto> {
    const [maintenance, support, flags, policy] = await Promise.all([
      this.settings.get('maintenance'),
      this.settings.get('support'),
      this.flags(),
      query.app && query.platform
        ? this.prisma.appVersionPolicy.findUnique({
            where: { app_platform: { app: query.app, platform: query.platform } },
          })
        : Promise.resolve(null),
    ]);
    const subject = userId ?? query.installId;
    return {
      maintenance: { enabled: maintenance.enabled, message: maintenance.message },
      version: {
        minVersion: policy?.minVersion ?? null,
        latestVersion: policy?.latestVersion ?? null,
        forceUpdate: !!(
          policy &&
          query.version &&
          compareVersions(query.version, policy.minVersion) < 0
        ),
        updateAvailable: !!(
          policy &&
          query.version &&
          compareVersions(query.version, policy.latestVersion) < 0
        ),
        storeUrl: policy?.storeUrl ?? null,
      },
      flags: Object.fromEntries(
        flags.map((flag) => [flag.key, flagEnabled(flag, query.app, subject)]),
      ),
      supportPhone: support.phone,
      supportEmail: support.email,
      serverTime: new Date(),
    };
  }

  /** For server-side checks: `await appConfig.isEnabled('shop.cod', userId)`. */
  async isEnabled(key: string, subject?: string, app?: ClientApp): Promise<boolean> {
    const flag = (await this.flags()).find((row) => row.key === key);
    return flag ? flagEnabled(flag, app, subject) : false;
  }

  private async flags(): Promise<FeatureFlag[]> {
    if (this.flagsCache && Date.now() - this.flagsCache.at < CACHE_MS) return this.flagsCache.flags;
    const flags = await this.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } });
    this.flagsCache = { at: Date.now(), flags };
    return flags;
  }

  // ─── Admin: flags ────────────────────────────────────────────────────────

  async listFlags(): Promise<FeatureFlagDto[]> {
    return (await this.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } })).map((flag) =>
      this.flagDto(flag),
    );
  }

  async upsertFlag(actorUserId: string, dto: FeatureFlagInputDto): Promise<FeatureFlagDto> {
    const data = {
      description: dto.description,
      enabled: dto.enabled,
      apps: dto.apps ?? [],
      rolloutPercent: dto.rolloutPercent ?? 100,
    };
    const flag = await this.prisma.featureFlag.upsert({
      where: { key: dto.key },
      create: { key: dto.key, ...data },
      update: data,
    });
    this.flagsCache = null;
    await this.audit.record({
      actorUserId,
      action: 'feature-flag.upsert',
      entityType: 'feature_flag',
      entityId: flag.key,
      data,
    });
    return this.flagDto(flag);
  }

  async deleteFlag(actorUserId: string, key: string): Promise<void> {
    const deleted = await this.prisma.featureFlag.deleteMany({ where: { key } });
    if (deleted.count === 0) throw notFound('FLAG_NOT_FOUND', 'Feature flag not found');
    this.flagsCache = null;
    await this.audit.record({
      actorUserId,
      action: 'feature-flag.delete',
      entityType: 'feature_flag',
      entityId: key,
    });
  }

  // ─── Admin: versions ─────────────────────────────────────────────────────

  async listVersions(): Promise<VersionPolicyDto[]> {
    return (
      await this.prisma.appVersionPolicy.findMany({
        orderBy: [{ app: 'asc' }, { platform: 'asc' }],
      })
    ).map((row) => this.versionDto(row));
  }

  async upsertVersion(actorUserId: string, dto: VersionPolicyInputDto): Promise<VersionPolicyDto> {
    if (compareVersions(dto.minVersion, dto.latestVersion) > 0)
      throw badRequest('INVALID_VERSIONS', 'minVersion cannot be above latestVersion');
    const policy = await this.prisma.appVersionPolicy.upsert({
      where: { app_platform: { app: dto.app, platform: dto.platform } },
      create: dto,
      update: {
        minVersion: dto.minVersion,
        latestVersion: dto.latestVersion,
        storeUrl: dto.storeUrl,
      },
    });
    await this.audit.record({
      actorUserId,
      action: 'app-version.upsert',
      entityType: 'app_version',
      entityId: `${dto.app}:${dto.platform}`,
      data: { ...dto },
    });
    return this.versionDto(policy);
  }

  // ─── Admin: settings ─────────────────────────────────────────────────────

  allSettings(): Promise<Record<string, unknown>> {
    return this.settings.all();
  }

  async setSetting(
    actorUserId: string,
    key: string,
    value: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!(EDITABLE_SETTINGS as readonly string[]).includes(key))
      throw notFound(
        'SETTING_NOT_FOUND',
        `Unknown setting. Editable: ${EDITABLE_SETTINGS.join(', ')}`,
      );
    const current = (await this.settings.get(
      key as (typeof EDITABLE_SETTINGS)[number],
    )) as unknown as Record<string, unknown>;
    // Only known fields with the same type as the default may change.
    for (const [field, next] of Object.entries(value)) {
      if (!(field in current))
        throw badRequest('UNKNOWN_FIELD', `${key}.${field} is not a setting`);
      const expected = current[field];
      const sameType =
        expected === null ||
        next === null ||
        typeof expected === typeof next ||
        (Array.isArray(expected) && Array.isArray(next));
      if (!sameType)
        throw badRequest(
          'INVALID_SETTING',
          `${key}.${field} must be a ${Array.isArray(expected) ? 'list' : typeof expected}`,
        );
      if (typeof next === 'number' && (!Number.isFinite(next) || next < 0))
        throw badRequest('INVALID_SETTING', `${key}.${field} must be a positive number`);
    }
    const merged = { ...current, ...value };
    await this.settings.set(key, merged as Prisma.InputJsonValue, actorUserId);
    await this.audit.record({
      actorUserId,
      action: 'settings.update',
      entityType: 'setting',
      entityId: key,
      data: { before: current, after: merged } as Prisma.InputJsonValue,
    });
    return merged;
  }

  private flagDto(flag: FeatureFlag): FeatureFlagDto {
    return {
      id: flag.id,
      key: flag.key,
      description: flag.description,
      enabled: flag.enabled,
      apps: flag.apps,
      rolloutPercent: flag.rolloutPercent,
      updatedAt: flag.updatedAt,
    };
  }

  private versionDto(row: AppVersionPolicy): VersionPolicyDto {
    return {
      id: row.id,
      app: row.app,
      platform: row.platform,
      minVersion: row.minVersion,
      latestVersion: row.latestVersion,
      storeUrl: row.storeUrl,
      updatedAt: row.updatedAt,
    };
  }
}
