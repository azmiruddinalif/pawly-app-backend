import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  FilePurpose,
  Language,
  Prisma,
  type SupportMessage,
  type SupportTicket,
  TicketPriority,
  TicketStatus,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { AuditService } from '../../common/audit/audit.service';
import { ADMIN_ROLES } from '../../common/auth/permissions';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  type AdminTicketDto,
  type CreateTicketDto,
  type TicketDetailDto,
  type TicketDto,
  type TicketMessageDto,
  type TicketMessageInputDto,
  type TicketQueryDto,
  type UpdateTicketDto,
} from './dto/support.dto';

type TicketWithMessages = SupportTicket & { messages: SupportMessage[] };

/** Words that bump a new ticket to HIGH priority. */
const URGENT_HINTS =
  /(charged twice|double charge|refund|money|payment|fraud|scam|emergency|bleeding|poison)/i;
const MAX_OPEN_TICKETS = 10;

/** Support tickets (KAN-131): users open tickets from any app, staff reply from the Admin Panel. */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly notifications: NotificationsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  // ─── User ────────────────────────────────────────────────────────────────

  async create(userId: string, dto: CreateTicketDto): Promise<TicketDetailDto> {
    const open = await this.prisma.supportTicket.count({
      where: { userId, status: { in: [TicketStatus.OPEN, TicketStatus.PENDING] } },
    });
    if (open >= MAX_OPEN_TICKETS)
      throw badRequest(
        'TOO_MANY_TICKETS',
        'You have many open tickets; please reply on an existing one',
      );
    const attachmentIds = await this.files.assertAttachable(userId, dto.attachmentFileIds, [
      FilePurpose.SUPPORT_ATTACHMENT,
      FilePurpose.HEALTH_DOCUMENT,
    ]);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true },
    });
    const body = dto.reference ? `${dto.body}\n\nReference: ${dto.reference}` : dto.body;
    const ticket = await this.prisma.supportTicket.create({
      data: {
        number: await this.newNumber(),
        userId,
        email: user.email,
        app: dto.app,
        category: dto.category,
        subject: dto.subject,
        priority: URGENT_HINTS.test(`${dto.subject} ${dto.body}`)
          ? TicketPriority.HIGH
          : TicketPriority.NORMAL,
        messages: { create: { authorUserId: userId, body, attachmentIds } },
      },
    });
    return this.detail(userId, ticket.id);
  }

  async list(userId: string): Promise<TicketDto[]> {
    const tickets = await this.prisma.supportTicket.findMany({
      where: { userId },
      include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return tickets.map((ticket) => this.ticketDto(ticket));
  }

  async detail(userId: string, ticketId: string): Promise<TicketDetailDto> {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    return { ...this.ticketDto(ticket), messages: await this.messageDtos(ticket.messages) };
  }

  async reply(
    userId: string,
    ticketId: string,
    dto: TicketMessageInputDto,
  ): Promise<TicketDetailDto> {
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, userId } });
    if (!ticket) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    if (ticket.status === TicketStatus.CLOSED)
      throw badRequest('TICKET_CLOSED', 'This ticket is closed; open a new one');
    const attachmentIds = await this.files.assertAttachable(userId, dto.attachmentFileIds, [
      FilePurpose.SUPPORT_ATTACHMENT,
      FilePurpose.HEALTH_DOCUMENT,
    ]);
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({
        data: { ticketId, authorUserId: userId, body: dto.body, attachmentIds },
      }),
      // A customer reply re-opens a resolved or waiting ticket.
      this.prisma.supportTicket.update({
        where: { id: ticketId },
        data: { status: TicketStatus.OPEN },
      }),
    ]);
    return this.detail(userId, ticketId);
  }

  async close(userId: string, ticketId: string): Promise<TicketDetailDto> {
    const updated = await this.prisma.supportTicket.updateMany({
      where: { id: ticketId, userId },
      data: { status: TicketStatus.CLOSED },
    });
    if (updated.count === 0) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    return this.detail(userId, ticketId);
  }

  // ─── Staff ───────────────────────────────────────────────────────────────

  async adminList(
    staffUserId: string,
    query: TicketQueryDto,
  ): Promise<{ items: AdminTicketDto[]; total: number }> {
    const where: Prisma.SupportTicketWhereInput = {
      status: query.status,
      priority: query.priority,
      app: query.app,
      assigneeUserId: query.mine === 'true' ? staffUserId : undefined,
    };
    const [total, tickets] = await Promise.all([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.findMany({
        where,
        include: { messages: { orderBy: { createdAt: 'asc' } } },
        // Urgent first, then oldest waiting.
        orderBy: [{ priority: 'desc' }, { updatedAt: 'asc' }],
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: await Promise.all(tickets.map((ticket) => this.adminDto(ticket))) };
  }

  async adminGet(ticketId: string): Promise<AdminTicketDto> {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    return this.adminDto(ticket);
  }

  async staffReply(
    staffUserId: string,
    ticketId: string,
    dto: TicketMessageInputDto,
  ): Promise<AdminTicketDto> {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    const attachmentIds = await this.files.assertAttachable(staffUserId, dto.attachmentFileIds, [
      FilePurpose.SUPPORT_ATTACHMENT,
    ]);
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({
        data: { ticketId, authorUserId: staffUserId, isStaff: true, body: dto.body, attachmentIds },
      }),
      this.prisma.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: TicketStatus.PENDING,
          assigneeUserId: ticket.assigneeUserId ?? staffUserId,
        },
      }),
    ]);
    const preview = dto.body.length > 140 ? `${dto.body.slice(0, 137)}…` : dto.body;
    if (ticket.userId) {
      await this.notifications
        .notifyTemplate(
          [ticket.userId],
          'supportReply',
          { number: ticket.number, preview },
          { data: { ticketId }, dedupeKey: `ticket:${ticketId}:${Date.now()}` },
        )
        .catch((error: Error) => this.logger.warn(`Support push failed: ${error.message}`));
    }
    if (ticket.email) {
      const user = ticket.userId
        ? await this.prisma.user.findUnique({
            where: { id: ticket.userId },
            select: { language: true },
          })
        : null;
      await this.messaging
        .sendEmail(
          ticket.email,
          'supportReply',
          user?.language ?? Language.EN,
          { subject: ticket.subject, number: ticket.number, message: dto.body },
          'support-reply',
        )
        .catch((error: Error) => this.logger.warn(`Support email failed: ${error.message}`));
    }
    await this.audit.record({
      actorUserId: staffUserId,
      action: 'support.reply',
      entityType: 'ticket',
      entityId: ticketId,
    });
    return this.adminGet(ticketId);
  }

  async update(
    staffUserId: string,
    ticketId: string,
    dto: UpdateTicketDto,
  ): Promise<AdminTicketDto> {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw notFound('TICKET_NOT_FOUND', 'Ticket not found');
    if (dto.assigneeUserId) {
      const assignee = await this.prisma.user.findUnique({
        where: { id: dto.assigneeUserId },
        select: { roles: true },
      });
      if (!assignee?.roles.some((role) => ADMIN_ROLES.includes(role)))
        throw badRequest('INVALID_ASSIGNEE', 'Tickets can be assigned to staff only');
    }
    await this.prisma.supportTicket.update({ where: { id: ticketId }, data: dto });
    await this.audit.record({
      actorUserId: staffUserId,
      action: 'support.update',
      entityType: 'ticket',
      entityId: ticketId,
      data: { ...dto },
    });
    return this.adminGet(ticketId);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private ticketDto(ticket: TicketWithMessages): TicketDto {
    const last = ticket.messages.reduce<Date | null>(
      (latest, m) => (!latest || m.createdAt > latest ? m.createdAt : latest),
      null,
    );
    return {
      id: ticket.id,
      number: ticket.number,
      app: ticket.app,
      category: ticket.category,
      subject: ticket.subject,
      status: ticket.status,
      priority: ticket.priority,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      lastMessageAt: last,
    };
  }

  private async messageDtos(messages: SupportMessage[]): Promise<TicketMessageDto[]> {
    const [files, authors] = await Promise.all([
      this.files.describe([...new Set(messages.flatMap((m) => m.attachmentIds))]),
      this.prisma.user.findMany({
        where: {
          id: {
            in: [
              ...new Set(messages.map((m) => m.authorUserId).filter((id): id is string => !!id)),
            ],
          },
        },
        select: { id: true, displayName: true, username: true },
      }),
    ]);
    const fileById = new Map(files.map((file) => [file.id, file]));
    const nameOf = new Map(authors.map((user) => [user.id, user.displayName ?? user.username]));
    return messages.map((message) => ({
      id: message.id,
      authorUserId: message.authorUserId,
      isStaff: message.isStaff,
      // Staff names are not shown to customers.
      authorName: message.isStaff
        ? 'Pawly Support'
        : message.authorUserId
          ? (nameOf.get(message.authorUserId) ?? 'You')
          : 'Guest',
      body: message.body,
      attachments: message.attachmentIds
        .map((id) => fileById.get(id))
        .filter((file): file is NonNullable<typeof file> => !!file),
      createdAt: message.createdAt,
    }));
  }

  private async adminDto(ticket: TicketWithMessages): Promise<AdminTicketDto> {
    const requester = ticket.userId
      ? await this.prisma.user.findUnique({
          where: { id: ticket.userId },
          select: { displayName: true, username: true },
        })
      : null;
    return {
      ...this.ticketDto(ticket),
      messages: await this.messageDtos(ticket.messages),
      userId: ticket.userId,
      email: ticket.email,
      requesterName: requester ? (requester.displayName ?? requester.username) : null,
      assigneeUserId: ticket.assigneeUserId,
    };
  }

  private async newNumber(): Promise<string> {
    const day = DateTime.now().setZone('Asia/Dhaka').toFormat('yyMMdd');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const number = `ST-${day}${String(randomInt(10_000)).padStart(4, '0')}`;
      if (
        !(await this.prisma.supportTicket.findUnique({ where: { number }, select: { id: true } }))
      )
        return number;
    }
    throw new Error('Could not allocate a ticket number');
  }
}
