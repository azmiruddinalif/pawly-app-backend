import { createHash, randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { WorkspaceRole } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { normalizePhone } from '../users/dto/user-fields';
import {
  type HouseholdDetailDto,
  type HouseholdMemberDto,
  type HouseholdSummaryDto,
  type InviteDto,
} from './dto/household.dto';

const INVITE_TTL_DAYS = 7;
const DAY_MS = 86_400_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const hashInviteCode = (code: string): string =>
  createHash('sha256').update(code.trim().toUpperCase()).digest('hex');

/**
 * Family sharing (KAN-117): a household (workspace) holds pets; members share pets, routines and
 * logs. The owner invites by email, phone or username with a short code; plan entitlements cap
 * the member count.
 */
@Injectable()
export class HouseholdsService {
  private readonly logger = new Logger(HouseholdsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  async list(userId: string, currentWorkspaceId: string): Promise<HouseholdSummaryDto[]> {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: {
        workspace: {
          include: { _count: { select: { pets: { where: { deletedAt: null } }, members: true } } },
        },
      },
    });
    return memberships.map((membership) => ({
      id: membership.workspaceId,
      name: membership.workspace.name,
      role: membership.role,
      petCount: membership.workspace._count.pets,
      memberCount: membership.workspace._count.members,
      isCurrent: membership.workspaceId === currentWorkspaceId,
    }));
  }

  async detail(userId: string, workspaceId: string): Promise<HouseholdDetailDto> {
    const membership = await this.requireMembership(userId, workspaceId);
    const workspace = await this.prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      include: {
        _count: { select: { pets: { where: { deletedAt: null } } } },
        members: {
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { displayName: true, username: true, avatarUrl: true } } },
        },
      },
    });
    const members: HouseholdMemberDto[] = workspace.members.map((member) => ({
      userId: member.userId,
      displayName: member.user.displayName,
      username: member.user.username,
      avatarUrl: member.user.avatarUrl,
      role: member.role,
      joinedAt: member.createdAt,
    }));
    return {
      id: workspace.id,
      name: workspace.name,
      role: membership.role,
      petCount: workspace._count.pets,
      memberCount: members.length,
      isCurrent: true,
      ownerUserId: workspace.ownerUserId,
      members,
    };
  }

  async rename(userId: string, workspaceId: string, name: string): Promise<HouseholdDetailDto> {
    await this.requireOwner(userId, workspaceId);
    await this.prisma.workspace.update({ where: { id: workspaceId }, data: { name } });
    return this.detail(userId, workspaceId);
  }

  async createInvite(userId: string, workspaceId: string, rawContact: string): Promise<InviteDto> {
    await this.requireOwner(userId, workspaceId);
    const contact = this.normalizeContact(rawContact);
    const invitee = await this.findUserByContact(contact);
    if (invitee) {
      const already = await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: invitee.id } },
      });
      if (already) throw conflict('ALREADY_MEMBER', 'This person is already in your household');
    }
    await this.subscriptions.assertCanAddMember(workspaceId);

    const [workspace, inviter] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { name: true },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { displayName: true, username: true },
      }),
    ]);

    let code = '';
    let invite: {
      id: string;
      contact: string;
      expiresAt: Date;
      acceptedAt: Date | null;
      createdAt: Date;
    } | null = null;
    for (let attempt = 0; attempt < 5 && !invite; attempt += 1) {
      code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(
        '',
      );
      try {
        invite = await this.prisma.householdInvite.create({
          data: {
            workspaceId,
            invitedByUserId: userId,
            contact,
            codeHash: hashInviteCode(code),
            expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * DAY_MS),
          },
        });
      } catch {
        // code collision: retry
      }
    }
    if (!invite) throw new Error('Could not create a household invite');

    const vars = {
      inviter: inviter.displayName ?? inviter.username,
      household: workspace.name,
      code,
      days: INVITE_TTL_DAYS,
    };
    try {
      if (invitee) {
        await this.notifications.notifyTemplate([invitee.id], 'householdInvite', vars, {
          data: { inviteId: invite.id, code },
          dedupeKey: `household-invite:${invite.id}`,
        });
      } else if (contact.startsWith('+')) {
        await this.messaging.sendSms(
          contact,
          `${vars.inviter} invited you to "${vars.household}" on Pawly. Install the app and join with code ${code}.`,
          { purpose: 'household-invite' },
        );
      } else if (contact.includes('@')) {
        await this.messaging.sendEmail(contact, 'householdInvite', 'EN', vars, 'household-invite');
      }
    } catch (error) {
      // The code is still returned so the owner can share it another way.
      this.logger.warn(
        `Could not deliver household invite ${invite.id}: ${(error as Error).message}`,
      );
    }

    await this.audit.record({
      actorUserId: userId,
      action: 'household.invite.create',
      entityType: 'household',
      entityId: workspaceId,
      data: { inviteId: invite.id },
    });
    return { ...invite, code };
  }

  async listInvites(userId: string, workspaceId: string): Promise<InviteDto[]> {
    await this.requireOwner(userId, workspaceId);
    const invites = await this.prisma.householdInvite.findMany({
      where: { workspaceId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return invites.map((invite) => ({
      id: invite.id,
      contact: invite.contact,
      code: null,
      expiresAt: invite.expiresAt,
      acceptedAt: invite.acceptedAt,
      createdAt: invite.createdAt,
    }));
  }

  async revokeInvite(userId: string, workspaceId: string, inviteId: string): Promise<void> {
    await this.requireOwner(userId, workspaceId);
    const result = await this.prisma.householdInvite.updateMany({
      where: { id: inviteId, workspaceId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw notFound('INVITE_NOT_FOUND', 'Invite not found or already used');
  }

  async join(userId: string, code: string): Promise<HouseholdSummaryDto> {
    const invite = await this.prisma.householdInvite.findUnique({
      where: { codeHash: hashInviteCode(code) },
    });
    if (!invite || invite.revokedAt || invite.acceptedAt || invite.expiresAt <= new Date()) {
      throw badRequest('INVALID_INVITE_CODE', 'This invite code is invalid or has expired');
    }
    const existing = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } },
    });
    if (existing) throw conflict('ALREADY_MEMBER', 'You are already in this household');

    // The pending invite already counts toward the member limit, so only re-check if it lapsed.
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.householdInvite.updateMany({
        where: { id: invite.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date(), acceptedByUserId: userId },
      });
      if (claimed.count === 0)
        throw badRequest('INVALID_INVITE_CODE', 'This invite code is invalid or has expired');
      await tx.workspaceMember.create({
        data: { workspaceId: invite.workspaceId, userId, role: WorkspaceRole.MEMBER },
      });
    });

    await this.audit.record({
      actorUserId: userId,
      action: 'household.join',
      entityType: 'household',
      entityId: invite.workspaceId,
      data: { inviteId: invite.id },
    });
    const households = await this.list(userId, '');
    return households.find((household) => household.id === invite.workspaceId)!;
  }

  async removeMember(userId: string, workspaceId: string, memberUserId: string): Promise<void> {
    await this.requireOwner(userId, workspaceId);
    if (memberUserId === userId)
      throw badRequest('OWNER_CANNOT_LEAVE', 'The owner cannot be removed from their household');
    const result = await this.prisma.workspaceMember.deleteMany({
      where: { workspaceId, userId: memberUserId, role: WorkspaceRole.MEMBER },
    });
    if (result.count === 0) throw notFound('MEMBER_NOT_FOUND', 'Member not found');
    await this.revokeSessionsIn(memberUserId, workspaceId);
    await this.audit.record({
      actorUserId: userId,
      action: 'household.member.remove',
      entityType: 'household',
      entityId: workspaceId,
      data: { memberUserId },
    });
  }

  async leave(userId: string, workspaceId: string): Promise<void> {
    const membership = await this.requireMembership(userId, workspaceId);
    if (membership.role === WorkspaceRole.OWNER) {
      throw badRequest('OWNER_CANNOT_LEAVE', 'The owner cannot leave their own household');
    }
    await this.prisma.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    await this.revokeSessionsIn(userId, workspaceId);
  }

  /** Sessions acting in a household the user no longer belongs to must sign in again. */
  private async revokeSessionsIn(userId: string, workspaceId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, workspaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async requireMembership(userId: string, workspaceId: string) {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) throw notFound('HOUSEHOLD_NOT_FOUND', 'Household not found');
    return membership;
  }

  private async requireOwner(userId: string, workspaceId: string) {
    const membership = await this.requireMembership(userId, workspaceId);
    if (membership.role !== WorkspaceRole.OWNER) {
      throw forbidden('HOUSEHOLD_OWNER_ONLY', 'Only the household owner can do this');
    }
    return membership;
  }

  private normalizeContact(raw: string): string {
    const value = raw.trim();
    if (value.includes('@')) return value.toLowerCase();
    if (/^\+?[\d\s-]{8,}$/.test(value)) return normalizePhone(value);
    return value.toLowerCase();
  }

  private findUserByContact(contact: string) {
    return this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [{ email: contact }, { phone: contact }, { username: contact }],
      },
      select: { id: true },
    });
  }
}
