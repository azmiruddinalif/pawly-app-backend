import { Injectable } from '@nestjs/common';
import {
  type Chamber,
  ConsultMode,
  FilePurpose,
  Prisma,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
  type VetProfile,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { fromDbDate, toDbDate } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { ruleError } from './domain/slots';
import {
  type AdminVetDto,
  type AdminVetQueryDto,
  type ApplyVetDto,
  type AvailabilityRuleDto,
  type ChamberInputDto,
  type LeaveDto,
  type LeaveInputDto,
  type MyVetProfileDto,
  type SetAvailabilityDto,
  type UpdateChamberDto,
  type UpdateVetDto,
  type VetChamberDto,
  type VetReviewDecisionDto,
} from './dto/vet.dto';
import { VetDirectoryService } from './vet-directory.service';

const VET_PLAN_CODE = 'VET_INDEPENDENT_MONTHLY';
const DAY_MS = 86_400_000;

type VetWithUser = VetProfile & {
  user: {
    displayName: string | null;
    username: string;
    email: string | null;
    phone: string | null;
  };
};

/** Vet onboarding and verification (KAN-122), chambers with PostGIS location, availability and leave. */
@Injectable()
export class VetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly directory: VetDirectoryService,
  ) {}

  // ─── Onboarding ──────────────────────────────────────────────────────────

  async apply(userId: string, dto: ApplyVetDto): Promise<MyVetProfileDto> {
    const existing = await this.prisma.vetProfile.findUnique({ where: { userId } });
    if (existing)
      throw conflict('VET_PROFILE_EXISTS', 'You already have a vet profile; update it instead');
    const documentFileIds = await this.files.assertAttachable(userId, dto.documentFileIds, [
      FilePurpose.VET_DOCUMENT,
    ]);
    if (documentFileIds.length === 0)
      throw badRequest('DOCUMENTS_REQUIRED', 'Upload your BVC registration certificate');
    const photoUrl = await this.photoUrl(userId, dto.photoFileId);

    try {
      const vet = await this.prisma.vetProfile.create({
        data: {
          userId,
          registrationNumber: dto.registrationNumber.toUpperCase(),
          qualification: dto.qualification,
          specialities: dto.specialities,
          speciesTreated: dto.speciesTreated.map((code) => code.toUpperCase()),
          languages: dto.languages,
          bio: dto.bio,
          yearsOfExperience: dto.yearsOfExperience,
          chatFeeMinor: dto.chatFeeMinor,
          visitFeeMinor: dto.visitFeeMinor,
          externalBookingUrl: dto.externalBookingUrl,
          documentFileIds,
          photoUrl,
          status: VerificationStatus.SUBMITTED,
          verificationEvents: {
            create: { status: VerificationStatus.SUBMITTED, actorUserId: userId },
          },
        },
      });
      await this.audit.record({
        actorUserId: userId,
        action: 'vet.apply',
        entityType: 'vet',
        entityId: vet.id,
      });
      return this.myProfile(userId);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('REGISTRATION_IN_USE', 'This registration number is already registered');
      }
      throw error;
    }
  }

  async update(userId: string, dto: UpdateVetDto): Promise<MyVetProfileDto> {
    const vet = await this.requireOwnProfile(userId);
    const documentFileIds = dto.documentFileIds
      ? await this.files.assertAttachable(userId, dto.documentFileIds, [FilePurpose.VET_DOCUMENT])
      : undefined;
    const credentialsChanged =
      (dto.registrationNumber && dto.registrationNumber.toUpperCase() !== vet.registrationNumber) ||
      documentFileIds !== undefined;
    // Rejected applicants resubmit by editing; approved vets changing credentials go back to review.
    const resubmit =
      vet.status === VerificationStatus.REJECTED ||
      (credentialsChanged && vet.status === VerificationStatus.APPROVED);
    const nextStatus = resubmit ? VerificationStatus.SUBMITTED : undefined;

    await this.prisma.vetProfile.update({
      where: { id: vet.id },
      data: {
        registrationNumber: dto.registrationNumber?.toUpperCase(),
        qualification: dto.qualification,
        specialities: dto.specialities,
        speciesTreated: dto.speciesTreated?.map((code) => code.toUpperCase()),
        languages: dto.languages,
        bio: dto.bio,
        yearsOfExperience: dto.yearsOfExperience,
        chatFeeMinor: dto.chatFeeMinor,
        visitFeeMinor: dto.visitFeeMinor,
        externalBookingUrl: dto.externalBookingUrl,
        isAcceptingBookings: dto.isAcceptingBookings,
        documentFileIds,
        photoUrl: dto.photoFileId ? await this.photoUrl(userId, dto.photoFileId) : undefined,
        status: nextStatus,
        rejectionReason: nextStatus ? null : undefined,
        verificationEvents: nextStatus
          ? { create: { status: nextStatus, actorUserId: userId, reason: 'Resubmitted' } }
          : undefined,
      },
    });
    return this.myProfile(userId);
  }

  async myProfile(userId: string): Promise<MyVetProfileDto> {
    const vet = await this.requireOwnProfile(userId);
    const [detail, documents, subscription] = await Promise.all([
      this.directory.detail(vet.id, { includeUnapproved: true }),
      this.files.describe(vet.documentFileIds),
      this.prisma.subscription.findUnique({ where: { vetProfileId: vet.id } }),
    ]);
    return {
      ...detail,
      status: vet.status,
      rejectionReason: vet.rejectionReason,
      isAcceptingBookings: vet.isAcceptingBookings,
      documents,
      subscriptionActive: this.subscriptionActive(subscription),
    };
  }

  // ─── Admin review ────────────────────────────────────────────────────────

  async adminList(query: AdminVetQueryDto): Promise<AdminVetDto[]> {
    const vets = await this.prisma.vetProfile.findMany({
      where: {
        status: query.status,
        ...(query.q
          ? {
              OR: [
                { registrationNumber: { contains: query.q, mode: 'insensitive' } },
                { user: { displayName: { contains: query.q, mode: 'insensitive' } } },
                { user: { phone: { contains: query.q } } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
      select: { id: true },
    });
    return Promise.all(vets.map((vet) => this.adminGet(vet.id)));
  }

  async adminGet(vetProfileId: string): Promise<AdminVetDto> {
    const vet = await this.prisma.vetProfile.findUnique({
      where: { id: vetProfileId },
      include: {
        user: { select: { displayName: true, username: true, email: true, phone: true } },
        verificationEvents: { orderBy: { createdAt: 'desc' } },
        subscription: true,
      },
    });
    if (!vet) throw notFound('VET_NOT_FOUND', 'Vet not found');
    const [detail, documents] = await Promise.all([
      this.directory.detail(vet.id, { includeUnapproved: true }),
      this.files.describe(vet.documentFileIds),
    ]);
    return {
      ...detail,
      status: vet.status,
      rejectionReason: vet.rejectionReason,
      isAcceptingBookings: vet.isAcceptingBookings,
      documents,
      subscriptionActive: this.subscriptionActive(vet.subscription),
      userId: vet.userId,
      email: vet.user.email,
      phone: vet.user.phone,
      submittedAt: vet.createdAt,
      history: vet.verificationEvents.map((event) => ({
        status: event.status,
        reason: event.reason,
        actorUserId: event.actorUserId,
        createdAt: event.createdAt,
      })),
    };
  }

  /** Approve → VET role, 30-day plan trial, listed in search. Reject/suspend → hidden, reason sent. */
  async review(
    vetProfileId: string,
    dto: VetReviewDecisionDto,
    actorUserId: string,
  ): Promise<AdminVetDto> {
    const vet: VetWithUser | null = await this.prisma.vetProfile.findUnique({
      where: { id: vetProfileId },
      include: {
        user: { select: { displayName: true, username: true, email: true, phone: true } },
      },
    });
    if (!vet) throw notFound('VET_NOT_FOUND', 'Vet not found');
    if (
      (dto.status === VerificationStatus.REJECTED || dto.status === VerificationStatus.SUSPENDED) &&
      !dto.reason
    ) {
      throw badRequest('REASON_REQUIRED', 'Give a reason the vet can act on');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.vetProfile.update({
        where: { id: vet.id },
        data: {
          status: dto.status,
          rejectionReason: dto.status === VerificationStatus.APPROVED ? null : (dto.reason ?? null),
          reviewedByUserId: actorUserId,
          reviewedAt: new Date(),
          verificationEvents: { create: { status: dto.status, reason: dto.reason, actorUserId } },
        },
      });
      const user = await tx.user.findUniqueOrThrow({
        where: { id: vet.userId },
        select: { roles: true },
      });
      const roles = new Set(user.roles);
      if (dto.status === VerificationStatus.APPROVED) roles.add(UserRole.VET);
      if (dto.status === VerificationStatus.SUSPENDED || dto.status === VerificationStatus.REJECTED)
        roles.delete(UserRole.VET);
      await tx.user.update({ where: { id: vet.userId }, data: { roles: [...roles] } });

      if (dto.status === VerificationStatus.APPROVED) {
        const existing = await tx.subscription.findUnique({ where: { vetProfileId: vet.id } });
        if (!existing) {
          const plan = await this.subscriptions.planByCode(VET_PLAN_CODE);
          const now = new Date();
          await tx.subscription.create({
            data: {
              vetProfileId: vet.id,
              planId: plan?.id,
              status: SubscriptionStatus.TRIALING,
              trialStartedAt: now,
              trialEndsAt: new Date(now.getTime() + (plan?.trialDays || 30) * DAY_MS),
            },
          });
        }
      }
    });
    await this.audit.record({
      actorUserId,
      action: `vet.review.${dto.status.toLowerCase()}`,
      entityType: 'vet',
      entityId: vet.id,
      data: { reason: dto.reason ?? null },
    });

    const statusText = dto.status.toLowerCase().replace('_', ' ');
    const reason =
      dto.status === VerificationStatus.APPROVED
        ? 'Welcome to Pawly! Set your availability so pet parents can book you.'
        : (dto.reason ?? 'We will update you soon.');
    await this.notifications.notifyTemplate(
      [vet.userId],
      'verificationUpdate',
      { kind: 'vet', status: statusText, reason },
      {
        data: { vetProfileId: vet.id, status: dto.status },
        dedupeKey: `vet-review:${vet.id}:${dto.status}:${Date.now()}`,
      },
    );
    if (vet.user.email && dto.status !== VerificationStatus.IN_REVIEW) {
      await this.messaging
        .sendEmail(
          vet.user.email,
          'verificationResult',
          'EN',
          { kind: 'vet', status: statusText, reason },
          'vet-verification',
        )
        .catch(() => undefined);
    }
    return this.adminGet(vet.id);
  }

  // ─── Chambers ────────────────────────────────────────────────────────────

  async listChambers(userId: string): Promise<VetChamberDto[]> {
    const vet = await this.requireOwnProfile(userId);
    const chambers = await this.prisma.chamber.findMany({
      where: { vetProfileId: vet.id },
      orderBy: { createdAt: 'asc' },
    });
    return chambers.map((chamber) => this.toChamberDto(chamber));
  }

  async createChamber(userId: string, dto: ChamberInputDto): Promise<VetChamberDto> {
    const vet = await this.requireOwnProfile(userId);
    const count = await this.prisma.chamber.count({
      where: { vetProfileId: vet.id, isActive: true },
    });
    if (count >= 10) throw badRequest('CHAMBER_LIMIT', 'You can have up to 10 chambers');
    const chamber = await this.prisma.chamber.create({ data: { ...dto, vetProfileId: vet.id } });
    await this.syncLocation(chamber.id);
    return this.toChamberDto(chamber);
  }

  async updateChamber(
    userId: string,
    chamberId: string,
    dto: UpdateChamberDto,
  ): Promise<VetChamberDto> {
    const vet = await this.requireOwnProfile(userId);
    const chamber = await this.prisma.chamber.findFirst({
      where: { id: chamberId, vetProfileId: vet.id },
    });
    if (!chamber) throw notFound('CHAMBER_NOT_FOUND', 'Chamber not found');
    const updated = await this.prisma.chamber.update({ where: { id: chamberId }, data: dto });
    if (dto.latitude !== undefined || dto.longitude !== undefined)
      await this.syncLocation(chamberId);
    return this.toChamberDto(updated);
  }

  async removeChamber(userId: string, chamberId: string): Promise<void> {
    const vet = await this.requireOwnProfile(userId);
    const result = await this.prisma.chamber.updateMany({
      where: { id: chamberId, vetProfileId: vet.id },
      data: { isActive: false },
    });
    if (result.count === 0) throw notFound('CHAMBER_NOT_FOUND', 'Chamber not found');
    await this.prisma.availabilityRule.updateMany({
      where: { chamberId },
      data: { isActive: false },
    });
  }

  /** Writes the PostGIS point used by the radius search (Prisma cannot write geography). */
  async syncLocation(chamberId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE chambers
      SET location = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography
      WHERE id = ${chamberId}::uuid`;
  }

  // ─── Availability ────────────────────────────────────────────────────────

  async getAvailability(userId: string): Promise<AvailabilityRuleDto[]> {
    const vet = await this.requireOwnProfile(userId);
    const rules = await this.prisma.availabilityRule.findMany({
      where: { vetProfileId: vet.id, isActive: true },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });
    return rules.map((rule) => ({
      id: rule.id,
      mode: rule.mode,
      chamberId: rule.chamberId,
      dayOfWeek: rule.dayOfWeek,
      startTime: rule.startTime,
      endTime: rule.endTime,
      slotMinutes: rule.slotMinutes,
      timezone: rule.timezone,
    }));
  }

  async setAvailability(userId: string, dto: SetAvailabilityDto): Promise<AvailabilityRuleDto[]> {
    const vet = await this.requireOwnProfile(userId);
    const chambers = await this.prisma.chamber.findMany({
      where: {
        isActive: true,
        OR: [{ vetProfileId: vet.id }, { clinic: { members: { some: { userId, role: 'VET' } } } }],
      },
    });
    const chamberById = new Map(chambers.map((chamber) => [chamber.id, chamber]));
    for (const [index, rule] of dto.rules.entries()) {
      const error = ruleError(rule);
      if (error) throw badRequest('INVALID_AVAILABILITY', `Rule ${index + 1}: ${error}`);
      if (
        rule.mode === ConsultMode.CLINIC_VISIT &&
        (!rule.chamberId || !chamberById.has(rule.chamberId))
      ) {
        throw badRequest(
          'CHAMBER_REQUIRED',
          `Rule ${index + 1}: choose one of your chambers for clinic visits`,
        );
      }
      if (rule.mode === ConsultMode.EXTERNAL)
        throw badRequest('INVALID_MODE', 'EXTERNAL bookings use your Cal.com/Calendly link');
    }
    await this.prisma.$transaction([
      this.prisma.availabilityRule.deleteMany({ where: { vetProfileId: vet.id } }),
      this.prisma.availabilityRule.createMany({
        data: dto.rules.map((rule) => ({
          vetProfileId: vet.id,
          mode: rule.mode,
          chamberId: rule.mode === ConsultMode.CLINIC_VISIT ? rule.chamberId : null,
          dayOfWeek: rule.dayOfWeek,
          startTime: rule.startTime,
          endTime: rule.endTime,
          slotMinutes: rule.slotMinutes,
          timezone:
            rule.timezone ??
            (rule.chamberId ? chamberById.get(rule.chamberId)!.timezone : 'Asia/Dhaka'),
        })),
      }),
    ]);
    return this.getAvailability(userId);
  }

  async listLeaves(userId: string): Promise<LeaveDto[]> {
    const vet = await this.requireOwnProfile(userId);
    const leaves = await this.prisma.vetLeave.findMany({
      where: {
        vetProfileId: vet.id,
        endDate: { gte: toDbDate(new Date().toISOString().slice(0, 10)) },
      },
      orderBy: { startDate: 'asc' },
    });
    return leaves.map((leave) => ({
      id: leave.id,
      startDate: fromDbDate(leave.startDate),
      endDate: fromDbDate(leave.endDate),
      reason: leave.reason,
    }));
  }

  async addLeave(userId: string, dto: LeaveInputDto): Promise<LeaveDto[]> {
    const vet = await this.requireOwnProfile(userId);
    if (dto.endDate < dto.startDate)
      throw badRequest('INVALID_DATE_RANGE', 'endDate must be on or after startDate');
    await this.prisma.vetLeave.create({
      data: {
        vetProfileId: vet.id,
        startDate: toDbDate(dto.startDate),
        endDate: toDbDate(dto.endDate),
        reason: dto.reason,
      },
    });
    return this.listLeaves(userId);
  }

  async removeLeave(userId: string, leaveId: string): Promise<void> {
    const vet = await this.requireOwnProfile(userId);
    const result = await this.prisma.vetLeave.deleteMany({
      where: { id: leaveId, vetProfileId: vet.id },
    });
    if (result.count === 0) throw notFound('LEAVE_NOT_FOUND', 'Leave not found');
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  async requireOwnProfile(userId: string): Promise<VetProfile> {
    const vet = await this.prisma.vetProfile.findUnique({ where: { userId } });
    if (!vet) throw notFound('VET_PROFILE_NOT_FOUND', 'Create your vet profile first');
    return vet;
  }

  async requireApprovedVet(userId: string): Promise<VetProfile> {
    const vet = await this.requireOwnProfile(userId);
    if (vet.status !== VerificationStatus.APPROVED)
      throw forbidden('VET_NOT_APPROVED', 'Your vet profile is not approved yet');
    return vet;
  }

  private subscriptionActive(
    subscription: {
      status: SubscriptionStatus;
      trialEndsAt: Date | null;
      currentPeriodEnd: Date | null;
      graceEndsAt: Date | null;
    } | null,
  ): boolean {
    if (!subscription) return false;
    const now = new Date();
    switch (subscription.status) {
      case SubscriptionStatus.TRIALING:
        return !!subscription.trialEndsAt && subscription.trialEndsAt > now;
      case SubscriptionStatus.ACTIVE:
      case SubscriptionStatus.CANCELED:
        return !!subscription.currentPeriodEnd && subscription.currentPeriodEnd > now;
      case SubscriptionStatus.PAST_DUE:
        return !!subscription.graceEndsAt && subscription.graceEndsAt > now;
      default:
        return false;
    }
  }

  private async photoUrl(userId: string, fileId: string | undefined): Promise<string | undefined> {
    if (!fileId) return undefined;
    const [id] = await this.files.assertAttachable(
      userId,
      [fileId],
      [FilePurpose.AVATAR, FilePurpose.PET_PHOTO],
    );
    const file = await this.prisma.fileObject.findUniqueOrThrow({ where: { id } });
    return this.files.publicUrl(file);
  }

  private toChamberDto(chamber: Chamber): VetChamberDto {
    return {
      id: chamber.id,
      name: chamber.name,
      address: chamber.address,
      area: chamber.area,
      city: chamber.city,
      latitude: chamber.latitude,
      longitude: chamber.longitude,
      phone: chamber.phone,
      clinicId: chamber.clinicId,
      clinicName: null,
      distanceKm: null,
    };
  }
}
