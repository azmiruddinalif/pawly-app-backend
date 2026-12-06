import { Injectable } from '@nestjs/common';
import { type Prisma, VerificationStatus } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import {
  type AccessGrantDto,
  type AccessLogDto,
  type CreateAccessGrantDto,
} from './dto/health-v2.dto';
import { PetsService } from './pets.service';

const DAY_MS = 86_400_000;
const DEFAULT_GRANT_DAYS = 30;

const activeGrantWhere = (now: Date): Prisma.VetAccessGrantWhereInput => ({
  revokedAt: null,
  startsAt: { lte: now },
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

/**
 * Consent for medical records (KAN-120): vets and clinics read a pet's records only while the pet
 * parent's grant is active (explicit, or created with a booking). Every read is logged and the pet
 * parent can see who looked.
 */
@Injectable()
export class MedicalAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly audit: AuditService,
  ) {}

  async listGrants(workspaceId: string, petId: string): Promise<AccessGrantDto[]> {
    await this.pets.findOrFail(workspaceId, petId);
    const grants = await this.prisma.vetAccessGrant.findMany({
      where: { petId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return this.toDtos(grants);
  }

  async grant(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: CreateAccessGrantDto,
  ): Promise<AccessGrantDto> {
    await this.pets.findOrFail(workspaceId, petId);
    if (!dto.vetProfileId === !dto.clinicId) {
      throw badRequest('GRANT_TARGET_REQUIRED', 'Give exactly one of vetProfileId or clinicId');
    }
    if (dto.vetProfileId) {
      const vet = await this.prisma.vetProfile.findFirst({
        where: { id: dto.vetProfileId, status: VerificationStatus.APPROVED },
      });
      if (!vet) throw notFound('VET_NOT_FOUND', 'Vet not found');
    }
    if (dto.clinicId) {
      const clinic = await this.prisma.clinic.findFirst({
        where: { id: dto.clinicId, status: VerificationStatus.APPROVED },
      });
      if (!clinic) throw notFound('CLINIC_NOT_FOUND', 'Clinic not found');
    }
    const grant = await this.prisma.vetAccessGrant.create({
      data: {
        petId,
        vetProfileId: dto.vetProfileId,
        clinicId: dto.clinicId,
        grantedByUserId: userId,
        expiresAt: new Date(Date.now() + (dto.days ?? DEFAULT_GRANT_DAYS) * DAY_MS),
      },
    });
    await this.audit.record({
      actorUserId: userId,
      action: 'medical.grant.create',
      entityType: 'pet',
      entityId: petId,
      data: { grantId: grant.id },
    });
    return (await this.toDtos([grant]))[0];
  }

  /** Booking-linked consent: lasts until a week after the appointment. */
  async grantForBooking(
    petId: string,
    userId: string,
    vetProfileId: string,
    bookingId: string,
    endsAt: Date,
  ): Promise<void> {
    const existing = await this.prisma.vetAccessGrant.findFirst({
      where: { bookingId, revokedAt: null },
    });
    if (existing) return;
    await this.prisma.vetAccessGrant.create({
      data: {
        petId,
        vetProfileId,
        bookingId,
        grantedByUserId: userId,
        expiresAt: new Date(endsAt.getTime() + 7 * DAY_MS),
      },
    });
  }

  async revoke(workspaceId: string, userId: string, petId: string, grantId: string): Promise<void> {
    await this.pets.findOrFail(workspaceId, petId);
    const result = await this.prisma.vetAccessGrant.updateMany({
      where: { id: grantId, petId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw notFound('GRANT_NOT_FOUND', 'Access grant not found');
    await this.audit.record({
      actorUserId: userId,
      action: 'medical.grant.revoke',
      entityType: 'pet',
      entityId: petId,
      data: { grantId },
    });
  }

  async accessLogs(workspaceId: string, petId: string): Promise<AccessLogDto[]> {
    await this.pets.findOrFail(workspaceId, petId);
    const logs = await this.prisma.medicalAccessLog.findMany({
      where: { petId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(logs.map((log) => log.actorUserId))] } },
      select: { id: true, displayName: true, username: true },
    });
    const byId = new Map(users.map((user) => [user.id, user.displayName ?? user.username]));
    return logs.map((log) => ({
      id: log.id,
      actorUserId: log.actorUserId,
      actorName: byId.get(log.actorUserId) ?? null,
      action: log.action,
      grantId: log.grantId,
      createdAt: log.createdAt,
    }));
  }

  /**
   * For vet/clinic endpoints: throws unless the user (as an approved vet or a clinic member) holds
   * an active grant for the pet. Records the access either way it succeeds.
   */
  async assertAccess(
    actorUserId: string,
    petId: string,
    action: string,
  ): Promise<{ grantId: string; vetProfileId: string | null }> {
    const now = new Date();
    const [vet, clinicIds] = await Promise.all([
      this.prisma.vetProfile.findFirst({
        where: { userId: actorUserId, status: VerificationStatus.APPROVED },
        select: { id: true },
      }),
      this.prisma.clinicMember.findMany({
        where: { userId: actorUserId },
        select: { clinicId: true },
      }),
    ]);
    const targets: Prisma.VetAccessGrantWhereInput[] = [];
    if (vet) targets.push({ vetProfileId: vet.id });
    if (clinicIds.length) targets.push({ clinicId: { in: clinicIds.map((row) => row.clinicId) } });
    if (targets.length === 0)
      throw forbidden('MEDICAL_ACCESS_DENIED', 'You do not have access to this pet’s records');

    const grant = await this.prisma.vetAccessGrant.findFirst({
      where: { petId, AND: [activeGrantWhere(now), { OR: targets }] },
      orderBy: { createdAt: 'desc' },
    });
    if (!grant)
      throw forbidden(
        'MEDICAL_ACCESS_DENIED',
        'The pet parent has not shared these records with you',
      );

    await this.prisma.medicalAccessLog.create({
      data: { petId, actorUserId, grantId: grant.id, action },
    });
    return { grantId: grant.id, vetProfileId: vet?.id ?? null };
  }

  private async toDtos(
    grants: Prisma.VetAccessGrantGetPayload<object>[],
  ): Promise<AccessGrantDto[]> {
    const vetIds = [
      ...new Set(grants.map((grant) => grant.vetProfileId).filter((id): id is string => !!id)),
    ];
    const clinicIds = [
      ...new Set(grants.map((grant) => grant.clinicId).filter((id): id is string => !!id)),
    ];
    const [vets, clinics] = await Promise.all([
      this.prisma.vetProfile.findMany({
        where: { id: { in: vetIds } },
        include: { user: { select: { displayName: true, username: true } } },
      }),
      this.prisma.clinic.findMany({
        where: { id: { in: clinicIds } },
        select: { id: true, name: true },
      }),
    ]);
    const vetName = new Map(vets.map((vet) => [vet.id, vet.user.displayName ?? vet.user.username]));
    const clinicName = new Map(clinics.map((clinic) => [clinic.id, clinic.name]));
    const now = Date.now();
    return grants.map((grant) => ({
      id: grant.id,
      vetProfileId: grant.vetProfileId,
      vetName: grant.vetProfileId ? (vetName.get(grant.vetProfileId) ?? null) : null,
      clinicId: grant.clinicId,
      clinicName: grant.clinicId ? (clinicName.get(grant.clinicId) ?? null) : null,
      bookingId: grant.bookingId,
      startsAt: grant.startsAt,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      active:
        !grant.revokedAt &&
        grant.startsAt.getTime() <= now &&
        (!grant.expiresAt || grant.expiresAt.getTime() > now),
      createdAt: grant.createdAt,
    }));
  }
}
