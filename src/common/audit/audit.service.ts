import { Injectable, Logger } from '@nestjs/common';
import { type Prisma, type UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma/prisma.service';

export interface AuditEntry {
  actorUserId?: string | null;
  actorRoles?: UserRole[];
  action: string;
  entityType?: string;
  entityId?: string;
  data?: Prisma.InputJsonValue;
  ipAddress?: string;
}

const REDACTED_KEYS = /password|token|secret|otp|nid|account|captcha/i;

/** Removes credentials and personal identifiers before they reach the audit log. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      REDACTED_KEYS.test(key) ? '[redacted]' : redact(item, depth + 1),
    ]),
  );
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorUserId: entry.actorUserId ?? null,
          actorRoles: entry.actorRoles ?? [],
          action: entry.action.slice(0, 100),
          entityType: entry.entityType?.slice(0, 50),
          entityId: entry.entityId?.slice(0, 64),
          data:
            entry.data === undefined ? undefined : (redact(entry.data) as Prisma.InputJsonValue),
          ipAddress: entry.ipAddress?.slice(0, 64),
        },
      });
    } catch (error) {
      // Auditing must never break the action itself, but a failure is an operational alert.
      this.logger.error(`Audit write failed for ${entry.action}: ${(error as Error).message}`);
    }
  }
}
