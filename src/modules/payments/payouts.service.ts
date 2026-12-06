import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PayeeType, type Payout, PayoutStatus } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  type EarningsDto,
  type MarkPayoutPaidDto,
  type PayoutDto,
  type PayoutQueryDto,
} from './dto/payment.dto';
import { LedgerAccounts, LedgerService } from './ledger.service';
import { formatTaka } from './payments.service';

const PAYOUT_JOB = 'payments.payouts';
const DAY_MS = 86_400_000;

const payableAccount = (payeeType: PayeeType, payeeId: string) =>
  payeeType === PayeeType.VET
    ? LedgerAccounts.vetPayable(payeeId)
    : LedgerAccounts.sellerPayable(payeeId);

/**
 * Payouts to vets and sellers from their ledger payable balance. A daily job queues a payout every
 * `payouts.scheduleDays` once the balance reaches the minimum; finance marks it paid with the bank
 * or wallet reference, which posts Dr payable / Cr bank.
 */
@Injectable()
export class PayoutsService implements OnModuleInit {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.queue.register(PAYOUT_JOB, () => this.schedulePayouts(new Date()), { cron: '0 2 * * *' });
  }

  async schedulePayouts(now: Date): Promise<number> {
    const { scheduleDays, minimumMinor } = await this.settings.get('payouts');
    const balances = [
      ...(await this.ledger.balances('vet:')).map((row) => ({ ...row, payeeType: PayeeType.VET })),
      ...(await this.ledger.balances('seller:')).map((row) => ({
        ...row,
        payeeType: PayeeType.SELLER,
      })),
    ].filter((row) => row.code.endsWith(':payable'));

    let created = 0;
    for (const row of balances) {
      const payeeId = row.code.split(':')[1];
      const [last, pending] = await Promise.all([
        this.prisma.payout.findFirst({
          where: { payeeType: row.payeeType, payeeId },
          orderBy: { periodEnd: 'desc' },
        }),
        this.prisma.payout.aggregate({
          where: {
            payeeType: row.payeeType,
            payeeId,
            status: { in: [PayoutStatus.PENDING, PayoutStatus.PROCESSING] },
          },
          _sum: { amountMinor: true },
        }),
      ]);
      if (last && now.getTime() - last.periodEnd.getTime() < scheduleDays * DAY_MS - 3_600_000)
        continue;
      const available = row.balanceMinor - (pending._sum.amountMinor ?? 0);
      if (available < minimumMinor) continue;

      await this.prisma.payout.create({
        data: {
          payeeType: row.payeeType,
          payeeId,
          amountMinor: available,
          periodStart: last?.periodEnd ?? new Date(now.getTime() - scheduleDays * DAY_MS),
          periodEnd: now,
        },
      });
      created += 1;
    }
    if (created) this.logger.log(`Queued ${created} payouts`);
    return created;
  }

  async list(query: PayoutQueryDto): Promise<PayoutDto[]> {
    const payouts = await this.prisma.payout.findMany({
      where: { status: query.status, payeeType: query.payeeType },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.toDtos(payouts);
  }

  async markProcessing(payoutId: string, actorUserId: string): Promise<PayoutDto> {
    const payout = await this.findOrFail(payoutId);
    if (payout.status !== PayoutStatus.PENDING)
      throw badRequest('PAYOUT_NOT_PENDING', 'Only pending payouts can be processed');
    const updated = await this.prisma.payout.update({
      where: { id: payoutId },
      data: { status: PayoutStatus.PROCESSING },
    });
    await this.audit.record({
      actorUserId,
      action: 'payout.processing',
      entityType: 'payout',
      entityId: payoutId,
    });
    return (await this.toDtos([updated]))[0];
  }

  async markPaid(
    payoutId: string,
    dto: MarkPayoutPaidDto,
    actorUserId: string,
  ): Promise<PayoutDto> {
    const payout = await this.findOrFail(payoutId);
    if (payout.status === PayoutStatus.PAID) return (await this.toDtos([payout]))[0];
    if (payout.status === PayoutStatus.FAILED)
      throw badRequest('PAYOUT_FAILED', 'This payout was marked failed');
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.ledger.post(
        {
          kind: 'payout',
          referenceType: 'payout',
          referenceId: payout.id,
          idempotencyKey: `payout:${payout.id}:paid`,
          memo: `${dto.method} ${dto.reference}`,
          lines: [
            {
              account: payableAccount(payout.payeeType, payout.payeeId),
              debitMinor: payout.amountMinor,
            },
            { account: LedgerAccounts.bank, creditMinor: payout.amountMinor },
          ],
        },
        tx,
      );
      return tx.payout.update({
        where: { id: payoutId },
        data: {
          status: PayoutStatus.PAID,
          method: dto.method,
          reference: dto.reference,
          note: dto.note,
          paidAt: new Date(),
        },
      });
    });
    await this.audit.record({
      actorUserId,
      action: 'payout.paid',
      entityType: 'payout',
      entityId: payoutId,
      data: { reference: dto.reference },
    });
    await this.notifyPayee(updated, 'paid');
    return (await this.toDtos([updated]))[0];
  }

  async markFailed(payoutId: string, note: string, actorUserId: string): Promise<PayoutDto> {
    const payout = await this.findOrFail(payoutId);
    if (payout.status === PayoutStatus.PAID)
      throw badRequest('PAYOUT_ALREADY_PAID', 'This payout is already paid');
    const updated = await this.prisma.payout.update({
      where: { id: payoutId },
      data: { status: PayoutStatus.FAILED, note },
    });
    await this.audit.record({
      actorUserId,
      action: 'payout.failed',
      entityType: 'payout',
      entityId: payoutId,
      data: { note },
    });
    await this.notifyPayee(updated, 'on hold — please check your payout details');
    return (await this.toDtos([updated]))[0];
  }

  /** Vet / seller dashboard: balance, queued and paid amounts, recent payouts. */
  async earnings(payeeType: PayeeType, payeeId: string): Promise<EarningsDto> {
    const [balance, payouts] = await Promise.all([
      this.ledger.balance(payableAccount(payeeType, payeeId)),
      this.prisma.payout.findMany({
        where: { payeeType, payeeId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    const pending = payouts
      .filter(
        (payout) =>
          payout.status === PayoutStatus.PENDING || payout.status === PayoutStatus.PROCESSING,
      )
      .reduce((sum, payout) => sum + payout.amountMinor, 0);
    const paid = await this.prisma.payout.aggregate({
      where: { payeeType, payeeId, status: PayoutStatus.PAID },
      _sum: { amountMinor: true },
    });
    return {
      balanceMinor: balance,
      pendingPayoutMinor: pending,
      paidOutMinor: paid._sum.amountMinor ?? 0,
      currency: 'BDT',
      payouts: await this.toDtos(payouts),
    };
  }

  private async notifyPayee(payout: Payout, status: string): Promise<void> {
    const userIds =
      payout.payeeType === PayeeType.VET
        ? (
            await this.prisma.vetProfile.findMany({
              where: { id: payout.payeeId },
              select: { userId: true },
            })
          ).map((row) => row.userId)
        : (
            await this.prisma.sellerMember.findMany({
              where: { sellerId: payout.payeeId },
              select: { userId: true },
            })
          ).map((row) => row.userId);
    if (userIds.length === 0) return;
    await this.notifications.notifyTemplate(
      userIds,
      'payoutUpdate',
      { status, amount: formatTaka(payout.amountMinor) },
      { data: { payoutId: payout.id }, dedupeKey: `payout:${payout.id}:${payout.status}` },
    );
  }

  private async findOrFail(payoutId: string): Promise<Payout> {
    const payout = await this.prisma.payout.findUnique({ where: { id: payoutId } });
    if (!payout) throw notFound('PAYOUT_NOT_FOUND', 'Payout not found');
    return payout;
  }

  private async toDtos(payouts: Payout[]): Promise<PayoutDto[]> {
    const vetIds = payouts
      .filter((payout) => payout.payeeType === PayeeType.VET)
      .map((payout) => payout.payeeId);
    const sellerIds = payouts
      .filter((payout) => payout.payeeType === PayeeType.SELLER)
      .map((payout) => payout.payeeId);
    const [vets, sellers] = await Promise.all([
      this.prisma.vetProfile.findMany({
        where: { id: { in: vetIds } },
        include: { user: { select: { displayName: true, username: true } } },
      }),
      this.prisma.seller.findMany({
        where: { id: { in: sellerIds } },
        select: { id: true, storeName: true },
      }),
    ]);
    const names = new Map<string, string>([
      ...vets.map((vet) => [vet.id, vet.user.displayName ?? vet.user.username] as [string, string]),
      ...sellers.map((seller) => [seller.id, seller.storeName] as [string, string]),
    ]);
    return payouts.map((payout) => ({
      id: payout.id,
      payeeType: payout.payeeType,
      payeeId: payout.payeeId,
      payeeName: names.get(payout.payeeId) ?? null,
      amountMinor: payout.amountMinor,
      currency: payout.currency,
      periodStart: payout.periodStart,
      periodEnd: payout.periodEnd,
      status: payout.status,
      method: payout.method,
      reference: payout.reference,
      note: payout.note,
      paidAt: payout.paidAt,
      createdAt: payout.createdAt,
    }));
  }
}
