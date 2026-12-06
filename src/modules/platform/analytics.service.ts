import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  BookingStatus,
  OrderStatus,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  ReviewStatus,
  SubscriptionStatus,
  TicketStatus,
  VerificationStatus,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { badRequest } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import {
  type AnalyticsBatchDto,
  type MetricPointDto,
  type MetricQueryDto,
  type OverviewDto,
} from './dto/admin.dto';

const ZONE = 'Asia/Dhaka';
const AGGREGATE_JOB = 'analytics.daily-aggregates';
const MAX_EVENT_AGE_MS = 7 * 86_400_000;
const RETENTION_DAYS = 180;

const PAID: PaymentStatus[] = [
  PaymentStatus.SUCCEEDED,
  PaymentStatus.PARTIALLY_REFUNDED,
  PaymentStatus.REFUNDED,
];

/** Product analytics (KAN-132): event ingestion from all apps, nightly daily_metrics, admin KPIs. */
@Injectable()
export class AnalyticsService implements OnModuleInit {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    // 00:30 Dhaka = 18:30 UTC: aggregate the day that just ended.
    this.queue.register<{ date?: string }>(
      AGGREGATE_JOB,
      (data) => this.aggregate(data?.date ?? this.yesterday()),
      { cron: '30 18 * * *' },
    );
  }

  async ingest(batch: AnalyticsBatchDto, userId: string | null): Promise<{ accepted: number }> {
    const now = Date.now();
    const rows: Prisma.AnalyticsEventCreateManyInput[] = batch.events.map((event) => {
      const at = event.occurredAt?.getTime() ?? now;
      const occurredAt = new Date(Math.min(now, Math.max(now - MAX_EVENT_AGE_MS, at)));
      const properties =
        event.properties && JSON.stringify(event.properties).length <= 4000
          ? (event.properties as Prisma.InputJsonValue)
          : undefined;
      return {
        name: event.name,
        userId,
        anonymousId: event.anonymousId,
        app: batch.app,
        platform: batch.platform,
        appVersion: batch.appVersion,
        properties,
        occurredAt,
      };
    });
    await this.prisma.analyticsEvent.createMany({ data: rows });
    if (userId)
      await this.prisma.user
        .update({ where: { id: userId }, data: { lastSeenAt: new Date() } })
        .catch(() => undefined);
    return { accepted: rows.length };
  }

  /** Computes and upserts every metric for one Dhaka-local day. Safe to re-run. */
  async aggregate(date: string): Promise<number> {
    const start = DateTime.fromISO(date, { zone: ZONE }).startOf('day');
    if (!start.isValid) throw badRequest('INVALID_DATE', 'Use YYYY-MM-DD');
    const from = start.toJSDate();
    const to = start.plus({ days: 1 }).toJSDate();
    const range = { gte: from, lt: to };

    const [
      newUsers,
      activeRows,
      activeByApp,
      eventsByName,
      petsAdded,
      logsCreated,
      bookingsCreated,
      bookingsCompleted,
      ordersPlaced,
      ordersDelivered,
      payments,
      activeSubs,
      trialing,
      tickets,
    ] = await Promise.all([
      this.prisma.user.count({ where: { createdAt: range } }),
      this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(DISTINCT user_id)::bigint AS count FROM (
          SELECT user_id FROM analytics_events WHERE occurred_at >= ${from} AND occurred_at < ${to} AND user_id IS NOT NULL
          UNION SELECT id AS user_id FROM users WHERE last_seen_at >= ${from} AND last_seen_at < ${to}
        ) active`,
      this.prisma.$queryRaw<{ app: string; count: bigint }[]>`
        SELECT app::text AS app, COUNT(DISTINCT COALESCE(user_id::text, anonymous_id))::bigint AS count
        FROM analytics_events WHERE occurred_at >= ${from} AND occurred_at < ${to} GROUP BY app`,
      this.prisma.analyticsEvent.groupBy({
        by: ['name'],
        where: { occurredAt: range },
        _count: { _all: true },
      }),
      this.prisma.pet.count({ where: { createdAt: range } }),
      this.prisma.activityLog.count({ where: { createdAt: range } }),
      this.prisma.booking.count({
        where: { createdAt: range, status: { not: BookingStatus.EXPIRED } },
      }),
      this.prisma.booking.count({ where: { updatedAt: range, status: BookingStatus.COMPLETED } }),
      this.prisma.order.count({
        where: {
          createdAt: range,
          NOT: { status: OrderStatus.CANCELLED, paidAt: null, isCashOnDelivery: false },
        },
      }),
      this.prisma.order.count({ where: { deliveredAt: range } }),
      this.prisma.payment.groupBy({
        by: ['purpose'],
        where: { succeededAt: range, status: { in: PAID } },
        _sum: { amountMinor: true },
        _count: { _all: true },
      }),
      this.prisma.subscription.count({ where: { status: SubscriptionStatus.ACTIVE } }),
      this.prisma.subscription.count({ where: { status: SubscriptionStatus.TRIALING } }),
      this.prisma.supportTicket.count({ where: { createdAt: range } }),
    ]);

    const metrics: { metric: string; dimension?: string; value: number }[] = [
      { metric: 'new_users', value: newUsers },
      { metric: 'active_users', value: Number(activeRows[0]?.count ?? 0) },
      ...activeByApp.map((row) => ({
        metric: 'active_users',
        dimension: row.app,
        value: Number(row.count),
      })),
      ...eventsByName.map((row) => ({
        metric: 'events',
        dimension: row.name,
        value: row._count._all,
      })),
      { metric: 'pets_added', value: petsAdded },
      { metric: 'activity_logs', value: logsCreated },
      { metric: 'bookings_created', value: bookingsCreated },
      { metric: 'bookings_completed', value: bookingsCompleted },
      { metric: 'orders_placed', value: ordersPlaced },
      { metric: 'orders_delivered', value: ordersDelivered },
      { metric: 'subscriptions_active', value: activeSubs },
      { metric: 'subscriptions_trialing', value: trialing },
      { metric: 'support_tickets', value: tickets },
      {
        metric: 'revenue_minor',
        value: payments.reduce((sum, row) => sum + (row._sum.amountMinor ?? 0), 0),
      },
      ...payments.map((row) => ({
        metric: 'revenue_minor',
        dimension: row.purpose,
        value: row._sum.amountMinor ?? 0,
      })),
      ...payments.map((row) => ({
        metric: 'payments',
        dimension: row.purpose,
        value: row._count._all,
      })),
    ];
    for (const purpose of Object.values(PaymentPurpose)) {
      if (!payments.some((row) => row.purpose === purpose))
        metrics.push({ metric: 'revenue_minor', dimension: purpose, value: 0 });
    }

    const day = new Date(`${date}T00:00:00.000Z`);
    await this.prisma.$transaction(
      metrics.map((m) =>
        this.prisma.dailyMetric.upsert({
          where: {
            date_metric_dimension: { date: day, metric: m.metric, dimension: m.dimension ?? '' },
          },
          create: { date: day, metric: m.metric, dimension: m.dimension ?? '', value: m.value },
          update: { value: m.value },
        }),
      ),
    );
    // Raw events are kept for 180 days; daily metrics forever.
    const cutoff = DateTime.now().minus({ days: RETENTION_DAYS }).toJSDate();
    const purged = await this.prisma.analyticsEvent.deleteMany({
      where: { occurredAt: { lt: cutoff } },
    });
    this.logger.log(
      `Aggregated ${metrics.length} metrics for ${date}; purged ${purged.count} old events`,
    );
    return metrics.length;
  }

  async series(query: MetricQueryDto): Promise<MetricPointDto[]> {
    const rows = await this.prisma.dailyMetric.findMany({
      where: {
        metric: query.metric,
        dimension: query.dimension ?? '',
        date: {
          gte: new Date(`${query.from}T00:00:00.000Z`),
          lte: new Date(`${query.to}T00:00:00.000Z`),
        },
      },
      orderBy: { date: 'asc' },
    });
    return rows.map((row) => ({
      date: row.date.toISOString().slice(0, 10),
      dimension: row.dimension,
      value: row.value,
    }));
  }

  async metricNames(): Promise<string[]> {
    const rows = await this.prisma.dailyMetric.findMany({
      distinct: ['metric'],
      select: { metric: true },
      orderBy: { metric: 'asc' },
    });
    return rows.map((row) => row.metric);
  }

  /** Live KPIs for the admin dashboard. */
  async overview(): Promise<OverviewDto> {
    const today = DateTime.now().setZone(ZONE).startOf('day').toJSDate();
    const now = new Date();
    const count = <T>(promise: Promise<T>) => promise;
    const [
      users,
      newToday,
      activeToday,
      pets,
      subs,
      vets,
      sellers,
      clinics,
      bookingsToday,
      upcoming,
      ordersToday,
      awaiting,
      revenue,
      openTickets,
      flagged,
    ] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.user.count({ where: { createdAt: { gte: today } } }),
      this.prisma.user.count({ where: { lastSeenAt: { gte: today } } }),
      this.prisma.pet.count({ where: { deletedAt: null } }),
      this.prisma.subscription.groupBy({
        by: ['status'],
        where: { workspaceId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.vetProfile.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.seller.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.clinic.groupBy({
        by: ['status'],
        where: { deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.booking.count({
        where: { createdAt: { gte: today }, status: { not: BookingStatus.EXPIRED } },
      }),
      this.prisma.booking.count({
        where: { startsAt: { gte: now }, status: BookingStatus.CONFIRMED },
      }),
      this.prisma.order.count({ where: { createdAt: { gte: today } } }),
      this.prisma.order.count({
        where: {
          OR: [
            { status: OrderStatus.PAID },
            { status: OrderStatus.PLACED, isCashOnDelivery: true },
          ],
        },
      }),
      this.prisma.payment.aggregate({
        where: { succeededAt: { gte: today }, status: { in: PAID } },
        _sum: { amountMinor: true },
      }),
      count(
        this.prisma.supportTicket.count({
          where: { status: { in: [TicketStatus.OPEN, TicketStatus.PENDING] } },
        }),
      ),
      this.prisma.review.count({ where: { status: ReviewStatus.FLAGGED } }),
    ]);
    const by = <S extends string>(rows: { status: S; _count: { _all: number } }[], status: S) =>
      rows.find((row) => row.status === status)?._count._all ?? 0;
    const pending = (rows: { status: VerificationStatus; _count: { _all: number } }[]) =>
      by(rows, VerificationStatus.SUBMITTED) + by(rows, VerificationStatus.IN_REVIEW);
    return {
      users: { total: users, newToday, activeToday },
      pets,
      subscriptions: {
        trialing: by(subs, SubscriptionStatus.TRIALING),
        active: by(subs, SubscriptionStatus.ACTIVE),
        pastDue: by(subs, SubscriptionStatus.PAST_DUE),
      },
      vets: { approved: by(vets, VerificationStatus.APPROVED), pending: pending(vets) },
      sellers: { approved: by(sellers, VerificationStatus.APPROVED), pending: pending(sellers) },
      clinics: { approved: by(clinics, VerificationStatus.APPROVED), pending: pending(clinics) },
      bookings: { today: bookingsToday, upcoming },
      orders: { today: ordersToday, awaitingAction: awaiting },
      revenueTodayMinor: revenue._sum.amountMinor ?? 0,
      openTickets,
      flaggedReviews: flagged,
    };
  }

  private yesterday(): string {
    return DateTime.now().setZone(ZONE).minus({ days: 1 }).toISODate()!;
  }
}
