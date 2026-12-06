import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type Chamber,
  type Clinic,
  ClinicRole,
  FilePurpose,
  type Plan,
  Prisma,
  type Subscription,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  type ChamberInputDto,
  type UpdateChamberDto,
  type VetChamberDto,
} from '../vets/dto/vet.dto';
import { VetsService } from '../vets/vets.service';
import {
  type AddClinicMemberDto,
  type AdminClinicQueryDto,
  type ApplyClinicDto,
  type ClinicDetailDto,
  type ClinicDto,
  type ClinicMemberDto,
  type ClinicReviewDecisionDto,
  type UpdateClinicDto,
} from './dto/clinic.dto';

const CLINIC_PLAN_CODE = 'CLINIC_BASIC_MONTHLY';
const DAY_MS = 86_400_000;
const DEFAULT_LIMITS = { vetSeats: 1, staffSeats: 1, chambers: 1 };

type ClinicFull = Clinic & {
  chambers: Chamber[];
  subscription: (Subscription & { plan: Plan | null }) | null;
};

/** Clinics (KAN-127): a verified practice with staff (admins, vets, receptionists), chambers and a clinic plan. */
@Injectable()
export class ClinicsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vets: VetsService,
    private readonly files: FilesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  // ─── Onboarding ──────────────────────────────────────────────────────────

  async apply(userId: string, dto: ApplyClinicDto): Promise<ClinicDetailDto> {
    const owned = await this.prisma.clinic.count({
      where: { ownerUserId: userId, deletedAt: null },
    });
    if (owned >= 3) throw badRequest('CLINIC_LIMIT', 'You can register up to 3 clinics');
    const logoUrl = dto.logoFileId ? await this.logoUrl(userId, dto.logoFileId) : undefined;
    const clinic = await this.prisma.$transaction(async (tx) => {
      const created = await tx.clinic.create({
        data: {
          ownerUserId: userId,
          name: dto.name,
          slug: this.slug(dto.name),
          phone: dto.phone,
          email: dto.email,
          about: dto.about,
          tradeLicenseNo: dto.tradeLicenseNo,
          timezone: dto.timezone,
          logoUrl,
        },
      });
      await tx.clinicMember.create({
        data: { clinicId: created.id, userId, role: ClinicRole.CLINIC_ADMIN },
      });
      return created;
    });
    await this.audit.record({
      actorUserId: userId,
      action: 'clinic.apply',
      entityType: 'clinic',
      entityId: clinic.id,
    });
    return this.detail(userId, clinic.id);
  }

  async mine(userId: string): Promise<ClinicDto[]> {
    const clinics = await this.prisma.clinic.findMany({
      where: { deletedAt: null, members: { some: { userId } } },
      include: { chambers: { where: { isActive: true } }, members: { where: { userId } } },
      orderBy: { createdAt: 'asc' },
    });
    return clinics.map((clinic) =>
      this.toDto(clinic, clinic.chambers, clinic.members[0]?.role ?? null),
    );
  }

  async detail(userId: string, clinicId: string): Promise<ClinicDetailDto> {
    const role = await this.requireRole(userId, clinicId);
    return this.detailDto(await this.full(clinicId), role);
  }

  async update(userId: string, clinicId: string, dto: UpdateClinicDto): Promise<ClinicDetailDto> {
    const role = await this.requireRole(userId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const clinic = await this.full(clinicId);
    const logoUrl = dto.logoFileId ? await this.logoUrl(userId, dto.logoFileId) : undefined;
    // Changing the trade licence sends an approved clinic back to review.
    const licenceChanged =
      dto.tradeLicenseNo !== undefined && dto.tradeLicenseNo !== clinic.tradeLicenseNo;
    await this.prisma.clinic.update({
      where: { id: clinicId },
      data: {
        name: dto.name,
        phone: dto.phone,
        email: dto.email,
        about: dto.about,
        tradeLicenseNo: dto.tradeLicenseNo,
        timezone: dto.timezone,
        logoUrl,
        status:
          licenceChanged && clinic.status === VerificationStatus.APPROVED
            ? VerificationStatus.SUBMITTED
            : undefined,
      },
    });
    return this.detailDto(await this.full(clinicId), role);
  }

  // ─── Members ─────────────────────────────────────────────────────────────

  async addMember(
    actorUserId: string,
    clinicId: string,
    dto: AddClinicMemberDto,
  ): Promise<ClinicMemberDto[]> {
    await this.requireRole(actorUserId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const clinic = await this.full(clinicId);
    const key = dto.phoneOrEmail.toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { deletedAt: null, OR: [{ phone: dto.phoneOrEmail }, { email: key }] },
    });
    if (!user)
      throw notFound(
        'USER_NOT_FOUND',
        'No Pawly account uses that phone or email. Ask them to sign up first.',
      );
    if (dto.role === ClinicRole.VET) {
      const vet = await this.prisma.vetProfile.findUnique({ where: { userId: user.id } });
      if (vet?.status !== VerificationStatus.APPROVED)
        throw badRequest('NOT_A_VET', 'Only verified vets can join as VET');
    }
    await this.assertSeat(clinic, dto.role);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.clinicMember.create({ data: { clinicId, userId: user.id, role: dto.role } });
        if (!user.roles.includes(UserRole.CLINIC_STAFF)) {
          await tx.user.update({
            where: { id: user.id },
            data: { roles: [...user.roles, UserRole.CLINIC_STAFF] },
          });
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('ALREADY_MEMBER', 'Already a member of this clinic');
      throw error;
    }
    await this.notifications
      .notifyTemplate(
        [user.id],
        'general',
        {
          title: `You joined ${clinic.name} 🏥`,
          body: `You were added as ${dto.role.toLowerCase().replace('_', ' ')}.`,
        },
        { data: { clinicId }, dedupeKey: `clinic:${clinicId}:member:${user.id}:${Date.now()}` },
      )
      .catch(() => undefined);
    await this.audit.record({
      actorUserId,
      action: 'clinic.member.add',
      entityType: 'clinic',
      entityId: clinicId,
      data: { userId: user.id, role: dto.role },
    });
    return this.members(clinicId);
  }

  async updateMember(
    actorUserId: string,
    clinicId: string,
    memberUserId: string,
    role: ClinicRole,
  ): Promise<ClinicMemberDto[]> {
    await this.requireRole(actorUserId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const clinic = await this.full(clinicId);
    const member = await this.prisma.clinicMember.findUnique({
      where: { clinicId_userId: { clinicId, userId: memberUserId } },
    });
    if (!member) throw notFound('MEMBER_NOT_FOUND', 'Member not found');
    if (memberUserId === clinic.ownerUserId && role !== ClinicRole.CLINIC_ADMIN)
      throw badRequest('OWNER_ROLE', 'The owner must stay a clinic admin');
    if (role === ClinicRole.VET) {
      const vet = await this.prisma.vetProfile.findUnique({ where: { userId: memberUserId } });
      if (vet?.status !== VerificationStatus.APPROVED)
        throw badRequest('NOT_A_VET', 'Only verified vets can have the VET role');
    }
    if (member.role !== role) await this.assertSeat(clinic, role);
    await this.prisma.clinicMember.update({
      where: { clinicId_userId: { clinicId, userId: memberUserId } },
      data: { role },
    });
    return this.members(clinicId);
  }

  async removeMember(actorUserId: string, clinicId: string, memberUserId: string): Promise<void> {
    const actorRole = await this.requireRole(actorUserId, clinicId);
    if (actorUserId !== memberUserId && actorRole !== ClinicRole.CLINIC_ADMIN)
      throw forbidden('CLINIC_ADMIN_ONLY', 'Only clinic admins can remove members');
    const clinic = await this.full(clinicId);
    if (memberUserId === clinic.ownerUserId)
      throw badRequest('OWNER_CANNOT_LEAVE', 'The clinic owner cannot be removed');
    const deleted = await this.prisma.clinicMember.deleteMany({
      where: { clinicId, userId: memberUserId },
    });
    if (deleted.count === 0) throw notFound('MEMBER_NOT_FOUND', 'Member not found');
    const remaining = await this.prisma.clinicMember.count({ where: { userId: memberUserId } });
    if (remaining === 0) {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: memberUserId },
        select: { roles: true },
      });
      await this.prisma.user.update({
        where: { id: memberUserId },
        data: { roles: user.roles.filter((r) => r !== UserRole.CLINIC_STAFF) },
      });
    }
    // Their availability at this clinic's chambers stops.
    const vet = await this.prisma.vetProfile.findUnique({
      where: { userId: memberUserId },
      select: { id: true },
    });
    if (vet) {
      await this.prisma.availabilityRule.updateMany({
        where: { vetProfileId: vet.id, chamber: { clinicId } },
        data: { isActive: false },
      });
    }
    await this.audit.record({
      actorUserId,
      action: 'clinic.member.remove',
      entityType: 'clinic',
      entityId: clinicId,
      data: { userId: memberUserId },
    });
  }

  async members(clinicId: string): Promise<ClinicMemberDto[]> {
    const rows = await this.prisma.clinicMember.findMany({
      where: { clinicId },
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            username: true,
            phone: true,
            email: true,
            vetProfile: { select: { id: true, status: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      userId: row.userId,
      name: row.user.displayName ?? row.user.username,
      phone: row.user.phone,
      email: row.user.email,
      role: row.role,
      vetProfileId:
        row.user.vetProfile?.status === VerificationStatus.APPROVED ? row.user.vetProfile.id : null,
      joinedAt: row.createdAt,
    }));
  }

  // ─── Chambers ────────────────────────────────────────────────────────────

  async createChamber(
    userId: string,
    clinicId: string,
    dto: ChamberInputDto,
  ): Promise<VetChamberDto> {
    await this.requireRole(userId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const clinic = await this.full(clinicId);
    const limit = Number(this.limits(clinic).chambers ?? DEFAULT_LIMITS.chambers);
    if (clinic.chambers.length >= limit)
      throw badRequest('CHAMBER_LIMIT', `Your clinic plan allows ${limit} location(s)`);
    const chamber = await this.prisma.chamber.create({
      data: { ...dto, clinicId, timezone: dto.timezone ?? clinic.timezone },
    });
    await this.vets.syncLocation(chamber.id);
    return this.chamberDto(chamber, clinic.name);
  }

  async updateChamber(
    userId: string,
    clinicId: string,
    chamberId: string,
    dto: UpdateChamberDto,
  ): Promise<VetChamberDto> {
    await this.requireRole(userId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const chamber = await this.prisma.chamber.findFirst({ where: { id: chamberId, clinicId } });
    if (!chamber) throw notFound('CHAMBER_NOT_FOUND', 'Chamber not found');
    const updated = await this.prisma.chamber.update({ where: { id: chamberId }, data: dto });
    if (dto.latitude !== undefined || dto.longitude !== undefined)
      await this.vets.syncLocation(chamberId);
    const clinic = await this.prisma.clinic.findUniqueOrThrow({
      where: { id: clinicId },
      select: { name: true },
    });
    return this.chamberDto(updated, clinic.name);
  }

  async removeChamber(userId: string, clinicId: string, chamberId: string): Promise<void> {
    await this.requireRole(userId, clinicId, [ClinicRole.CLINIC_ADMIN]);
    const result = await this.prisma.chamber.updateMany({
      where: { id: chamberId, clinicId },
      data: { isActive: false },
    });
    if (result.count === 0) throw notFound('CHAMBER_NOT_FOUND', 'Chamber not found');
    await this.prisma.availabilityRule.updateMany({
      where: { chamberId },
      data: { isActive: false },
    });
  }

  // ─── Admin ───────────────────────────────────────────────────────────────

  async adminList(query: AdminClinicQueryDto): Promise<ClinicDetailDto[]> {
    const clinics = await this.prisma.clinic.findMany({
      where: {
        deletedAt: null,
        status: query.status,
        ...(query.q
          ? {
              OR: [
                { name: { contains: query.q, mode: 'insensitive' } },
                { phone: { contains: query.q } },
                { tradeLicenseNo: { contains: query.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: {
        chambers: { where: { isActive: true } },
        subscription: { include: { plan: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return Promise.all(clinics.map((clinic) => this.detailDto(clinic, null)));
  }

  async adminGet(clinicId: string): Promise<ClinicDetailDto> {
    return this.detailDto(await this.full(clinicId), null);
  }

  async review(
    actorUserId: string,
    clinicId: string,
    dto: ClinicReviewDecisionDto,
  ): Promise<ClinicDetailDto> {
    const clinic = await this.full(clinicId);
    await this.prisma.$transaction(async (tx) => {
      await tx.clinic.update({ where: { id: clinicId }, data: { status: dto.status } });
      if (dto.status === VerificationStatus.APPROVED && !clinic.subscription) {
        const plan = await this.subscriptions.planByCode(CLINIC_PLAN_CODE);
        const now = new Date();
        await tx.subscription.create({
          data: {
            clinicId,
            planId: plan?.id,
            status: SubscriptionStatus.TRIALING,
            trialStartedAt: now,
            trialEndsAt: new Date(now.getTime() + (plan?.trialDays || 14) * DAY_MS),
          },
        });
      }
      if (dto.status === VerificationStatus.APPROVED) {
        const owner = await tx.user.findUniqueOrThrow({
          where: { id: clinic.ownerUserId },
          select: { roles: true },
        });
        if (!owner.roles.includes(UserRole.CLINIC_STAFF)) {
          await tx.user.update({
            where: { id: clinic.ownerUserId },
            data: { roles: [...owner.roles, UserRole.CLINIC_STAFF] },
          });
        }
      }
    });
    await this.audit.record({
      actorUserId,
      action: `clinic.review.${dto.status.toLowerCase()}`,
      entityType: 'clinic',
      entityId: clinicId,
      data: { reason: dto.reason ?? null },
    });
    await this.notifications
      .notifyTemplate(
        [clinic.ownerUserId],
        'verificationUpdate',
        {
          kind: 'clinic',
          status: dto.status.toLowerCase().replace('_', ' '),
          reason:
            dto.status === VerificationStatus.APPROVED
              ? 'Add your locations and invite your vets to start taking bookings.'
              : (dto.reason ?? 'We will update you soon.'),
        },
        {
          data: { clinicId, status: dto.status },
          dedupeKey: `clinic-review:${clinicId}:${dto.status}:${Date.now()}`,
        },
      )
      .catch(() => undefined);
    return this.adminGet(clinicId);
  }

  // ─── Access helpers ──────────────────────────────────────────────────────

  /** Throws unless the user is a member (with one of `roles`, if given). Returns their role. */
  async requireRole(userId: string, clinicId: string, roles?: ClinicRole[]): Promise<ClinicRole> {
    const member = await this.prisma.clinicMember.findUnique({
      where: { clinicId_userId: { clinicId, userId } },
    });
    if (!member) throw notFound('CLINIC_NOT_FOUND', 'Clinic not found');
    if (roles && !roles.includes(member.role))
      throw forbidden('CLINIC_ROLE_REQUIRED', `Requires role: ${roles.join(' or ')}`);
    return member.role;
  }

  async requireApproved(clinicId: string): Promise<Clinic> {
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId } });
    if (!clinic || clinic.deletedAt) throw notFound('CLINIC_NOT_FOUND', 'Clinic not found');
    if (clinic.status !== VerificationStatus.APPROVED)
      throw forbidden('CLINIC_NOT_APPROVED', 'The clinic must be approved first');
    return clinic;
  }

  private async full(clinicId: string): Promise<ClinicFull> {
    const clinic = await this.prisma.clinic.findFirst({
      where: { id: clinicId, deletedAt: null },
      include: {
        chambers: { where: { isActive: true } },
        subscription: { include: { plan: true } },
      },
    });
    if (!clinic) throw notFound('CLINIC_NOT_FOUND', 'Clinic not found');
    return clinic;
  }

  private limits(clinic: ClinicFull): Record<string, unknown> {
    const entitlements = (clinic.subscription?.plan?.entitlements ?? {}) as Record<string, unknown>;
    return this.subscriptionActive(clinic.subscription)
      ? { ...DEFAULT_LIMITS, ...entitlements }
      : { ...DEFAULT_LIMITS };
  }

  private subscriptionActive(sub: Subscription | null): boolean {
    if (!sub) return false;
    const now = Date.now();
    if (sub.status === SubscriptionStatus.TRIALING)
      return !!sub.trialEndsAt && sub.trialEndsAt.getTime() > now;
    if (sub.status === SubscriptionStatus.ACTIVE) return true;
    if (sub.status === SubscriptionStatus.CANCELED)
      return !!sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > now;
    if (sub.status === SubscriptionStatus.PAST_DUE)
      return !!sub.graceEndsAt && sub.graceEndsAt.getTime() > now;
    return false;
  }

  private async assertSeat(clinic: ClinicFull, role: ClinicRole): Promise<void> {
    const limits = this.limits(clinic);
    if (role === ClinicRole.VET) {
      const used = await this.prisma.clinicMember.count({
        where: { clinicId: clinic.id, role: ClinicRole.VET },
      });
      const max = Number(limits.vetSeats);
      if (used >= max)
        throw badRequest(
          'SEAT_LIMIT',
          `Your clinic plan allows ${max} vet(s). Upgrade to add more.`,
        );
    } else {
      const used = await this.prisma.clinicMember.count({
        where: { clinicId: clinic.id, role: { not: ClinicRole.VET } },
      });
      const max = Number(limits.staffSeats) + 1; // the owner does not use a seat
      if (used >= max)
        throw badRequest(
          'SEAT_LIMIT',
          `Your clinic plan allows ${max - 1} staff seat(s). Upgrade to add more.`,
        );
    }
  }

  private async logoUrl(userId: string, fileId: string): Promise<string> {
    const [id] = await this.files.assertAttachable(userId, [fileId], [FilePurpose.AVATAR]);
    return this.files.publicUrl(await this.prisma.fileObject.findUniqueOrThrow({ where: { id } }));
  }

  private slug(name: string): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 140) || 'clinic';
    return `${base}-${randomBytes(3).toString('hex')}`;
  }

  private chamberDto(chamber: Chamber, clinicName: string): VetChamberDto {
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
      clinicName,
      distanceKm: null,
    };
  }

  private toDto(clinic: Clinic, chambers: Chamber[], myRole: ClinicRole | null): ClinicDto {
    return {
      id: clinic.id,
      name: clinic.name,
      slug: clinic.slug,
      status: clinic.status,
      phone: clinic.phone,
      email: clinic.email,
      logoUrl: clinic.logoUrl,
      about: clinic.about,
      timezone: clinic.timezone,
      chambers: chambers.map((chamber) => this.chamberDto(chamber, clinic.name)),
      myRole,
      createdAt: clinic.createdAt,
    };
  }

  private async detailDto(clinic: ClinicFull, myRole: ClinicRole | null): Promise<ClinicDetailDto> {
    return {
      ...this.toDto(clinic, clinic.chambers, myRole),
      members: await this.members(clinic.id),
      tradeLicenseNo: clinic.tradeLicenseNo,
      subscriptionActive: this.subscriptionActive(clinic.subscription),
      limits: this.limits(clinic),
    };
  }
}
