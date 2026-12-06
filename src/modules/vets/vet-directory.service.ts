import { Injectable } from '@nestjs/common';
import {
  type Chamber,
  ConsultMode,
  Prisma,
  ReviewStatus,
  VerificationStatus,
  type VetProfile,
} from '@prisma/client';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { fromDbDate, todayIn } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { generateSlots, type Slot } from './domain/slots';
import {
  type SlotQueryDto,
  type VetChamberDto,
  type VetDetailDto,
  type VetSearchQueryDto,
  type VetSearchResultDto,
  type VetSummaryDto,
} from './dto/vet.dto';

/** Minimum notice before a slot can be booked. */
const MIN_LEAD_MS = 30 * 60_000;
const DEFAULT_RADIUS_KM = 10;

/** SQL condition: the vet (alias v) has an active Independent plan, trial or grace, or belongs to a clinic that does. */
const ACTIVE_PLAN_SQL = Prisma.sql`(
  EXISTS (
    SELECT 1 FROM subscriptions s WHERE s.vet_profile_id = v.id AND (
      (s.status = 'TRIALING' AND s.trial_ends_at > now())
      OR (s.status IN ('ACTIVE','CANCELED') AND s.current_period_end > now())
      OR (s.status = 'PAST_DUE' AND s.grace_ends_at > now())
    )
  )
  OR EXISTS (
    SELECT 1 FROM clinic_members cm JOIN subscriptions s ON s.clinic_id = cm.clinic_id
    WHERE cm.user_id = v.user_id AND cm.role = 'VET' AND (
      (s.status = 'TRIALING' AND s.trial_ends_at > now())
      OR (s.status IN ('ACTIVE','CANCELED') AND s.current_period_end > now())
      OR (s.status = 'PAST_DUE' AND s.grace_ends_at > now())
    )
  )
)`;

interface SearchRow {
  id: string;
  distance_m: number | null;
  total: bigint;
}

type VetWithRelations = VetProfile & {
  user: { displayName: string | null; username: string };
  availability: Array<{ mode: ConsultMode; isActive: boolean }>;
};

/** Find a vet (KAN-123): PostGIS radius search with filters, public profiles and bookable slots. */
@Injectable()
export class VetDirectoryService {
  constructor(private readonly prisma: PrismaService) {}

  async search(query: VetSearchQueryDto): Promise<VetSearchResultDto> {
    const hasPoint = query.lat !== undefined && query.lng !== undefined;
    if (query.mode === ConsultMode.CLINIC_VISIT && !hasPoint) {
      throw badRequest('LOCATION_REQUIRED', 'Share your location to find chambers nearby');
    }
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const radiusM = (query.radiusKm ?? DEFAULT_RADIUS_KM) * 1000;
    const point = hasPoint
      ? Prisma.sql`ST_SetSRID(ST_MakePoint(${query.lng}, ${query.lat}), 4326)::geography`
      : null;
    const geoFilter = point && query.mode !== ConsultMode.CHAT;

    const conditions: Prisma.Sql[] = [
      Prisma.sql`v.status = 'APPROVED'`,
      Prisma.sql`v.is_accepting_bookings = true`,
      ACTIVE_PLAN_SQL,
    ];
    if (query.species)
      conditions.push(Prisma.sql`${query.species.toUpperCase()} = ANY(v.species_treated)`);
    if (query.speciality) {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM unnest(v.specialities) sp WHERE sp ILIKE ${`%${query.speciality}%`})`,
      );
    }
    if (query.language) {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM unnest(v.languages) lg WHERE lg ILIKE ${query.language})`,
      );
    }
    if (query.q) {
      const like = `%${query.q}%`;
      conditions.push(
        Prisma.sql`(u.display_name ILIKE ${like} OR v.qualification ILIKE ${like} OR v.bio ILIKE ${like})`,
      );
    }
    if (query.mode && query.mode !== ConsultMode.EXTERNAL) {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM availability_rules ar WHERE ar.vet_profile_id = v.id AND ar.is_active AND ar.mode = ${query.mode}::"ConsultMode")`,
      );
    }
    if (query.mode === ConsultMode.EXTERNAL)
      conditions.push(Prisma.sql`v.external_booking_url IS NOT NULL`);
    if (query.maxFeeMinor !== undefined) {
      const feeColumn =
        query.mode === ConsultMode.CLINIC_VISIT
          ? Prisma.sql`v.visit_fee_minor`
          : Prisma.sql`v.chat_fee_minor`;
      conditions.push(Prisma.sql`COALESCE(${feeColumn}, 0) <= ${query.maxFeeMinor}`);
    }
    if (geoFilter) conditions.push(Prisma.sql`ST_DWithin(c.location, ${point}, ${radiusM})`);

    const distance = point
      ? Prisma.sql`MIN(ST_Distance(c.location, ${point}))`
      : Prisma.sql`NULL::float8`;
    const sort = query.sort ?? (point ? 'distance' : 'rating');
    const orderBy =
      sort === 'distance' && point
        ? Prisma.sql`distance_m ASC NULLS LAST, v.rating_average DESC`
        : sort === 'fee'
          ? Prisma.sql`COALESCE(${query.mode === ConsultMode.CLINIC_VISIT ? Prisma.sql`v.visit_fee_minor` : Prisma.sql`v.chat_fee_minor`}, 0) ASC`
          : Prisma.sql`v.rating_average DESC, v.rating_count DESC`;

    const rows = await this.prisma.$queryRaw<SearchRow[]>`
      SELECT v.id, ${distance} AS distance_m, COUNT(*) OVER() AS total
      FROM vet_profiles v
      JOIN users u ON u.id = v.user_id AND u.deleted_at IS NULL AND u.is_suspended = false
      ${geoFilter ? Prisma.sql`JOIN` : Prisma.sql`LEFT JOIN`} chambers c ON c.is_active AND c.location IS NOT NULL AND (
        c.vet_profile_id = v.id
        OR c.clinic_id IN (SELECT cm.clinic_id FROM clinic_members cm WHERE cm.user_id = v.user_id AND cm.role = 'VET')
      )
      WHERE ${Prisma.join(conditions, ' AND ')}
      GROUP BY v.id
      ORDER BY ${orderBy}
      LIMIT ${limit} OFFSET ${offset}`;

    const vets = await this.load(rows.map((row) => row.id));
    const byId = new Map(vets.map((vet) => [vet.id, vet]));
    const nextSlots = await this.nextAvailable(rows.map((row) => row.id));
    const items = rows
      .map((row) => {
        const vet = byId.get(row.id);
        if (!vet) return null;
        return this.toSummary(
          vet,
          row.distance_m === null ? null : Math.round(row.distance_m / 100) / 10,
          nextSlots.get(vet.id) ?? null,
        );
      })
      .filter((item): item is VetSummaryDto => item !== null);
    return { items, total: rows.length ? Number(rows[0].total) : 0 };
  }

  async detail(
    vetProfileId: string,
    options: { includeUnapproved?: boolean } = {},
  ): Promise<VetDetailDto> {
    const [vet] = await this.load([vetProfileId]);
    if (!vet || (!options.includeUnapproved && vet.status !== VerificationStatus.APPROVED)) {
      throw notFound('VET_NOT_FOUND', 'Vet not found');
    }
    const [chambers, reviews, next] = await Promise.all([
      this.prisma.chamber.findMany({
        where: {
          isActive: true,
          OR: [
            { vetProfileId: vet.id },
            { clinic: { members: { some: { userId: vet.userId, role: 'VET' } } } },
          ],
        },
        include: { clinic: { select: { name: true } } },
      }),
      this.prisma.review.findMany({
        where: { vetProfileId: vet.id, status: ReviewStatus.PUBLISHED },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.nextAvailable([vet.id]),
    ]);
    const authors = await this.prisma.user.findMany({
      where: { id: { in: reviews.map((review) => review.authorUserId) } },
      select: { id: true, displayName: true, username: true },
    });
    const authorName = new Map(
      authors.map((author) => [author.id, author.displayName ?? author.username]),
    );
    return {
      ...this.toSummary(vet, null, next.get(vet.id) ?? null),
      bio: vet.bio,
      registrationNumber: vet.registrationNumber,
      chambers: chambers.map((chamber) => this.toChamberDto(chamber, chamber.clinic?.name ?? null)),
      recentReviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        text: review.text,
        authorName: this.maskName(authorName.get(review.authorUserId) ?? 'Pet parent'),
        reply: review.reply,
        createdAt: review.createdAt,
      })),
    };
  }

  /** Bookable slots for the next `days` days (default 7) from the vet's weekly rules. */
  async slots(vetProfileId: string, query: SlotQueryDto, now = new Date()): Promise<Slot[]> {
    const vet = await this.prisma.vetProfile.findFirst({
      where: { id: vetProfileId, status: VerificationStatus.APPROVED },
    });
    if (!vet) throw notFound('VET_NOT_FOUND', 'Vet not found');
    if (!vet.isAcceptingBookings) return [];
    const rules = await this.prisma.availabilityRule.findMany({
      where: {
        vetProfileId,
        isActive: true,
        mode: query.mode ?? { in: [ConsultMode.CHAT, ConsultMode.CLINIC_VISIT] },
        chamberId: query.chamberId,
      },
    });
    if (rules.length === 0) return [];
    const timezone = rules[0].timezone;
    const from = query.from ?? todayIn(timezone, now);
    const days = query.days ?? 7;
    const windowStart = new Date(new Date(`${from}T00:00:00Z`).getTime() - 86_400_000);
    const windowEnd = new Date(windowStart.getTime() + (days + 2) * 86_400_000);
    const [leaves, taken] = await Promise.all([
      this.prisma.vetLeave.findMany({ where: { vetProfileId } }),
      this.prisma.bookingSlot.findMany({
        where: { vetProfileId, startsAt: { gte: windowStart, lt: windowEnd } },
        select: { startsAt: true },
      }),
    ]);
    return generateSlots(
      rules,
      leaves.map((leave) => ({
        startDate: fromDbDate(leave.startDate),
        endDate: fromDbDate(leave.endDate),
      })),
      new Set(taken.map((slot) => slot.startsAt.getTime())),
      from,
      days,
      new Date(now.getTime() + MIN_LEAD_MS),
    );
  }

  /** The slot a booking asks for, if it is still free; used by the booking service. */
  async findSlot(
    vetProfileId: string,
    mode: ConsultMode,
    startsAt: Date,
    chamberId?: string,
  ): Promise<Slot | null> {
    const timezone =
      (await this.prisma.availabilityRule.findFirst({ where: { vetProfileId } }))?.timezone ??
      'Asia/Dhaka';
    const localDate = todayIn(timezone, startsAt);
    const slots = await this.slots(vetProfileId, { from: localDate, days: 1, mode, chamberId });
    return slots.find((slot) => slot.startsAt.getTime() === startsAt.getTime()) ?? null;
  }

  /** First free slot in the next 7 days for many vets with three queries in total. */
  private async nextAvailable(vetIds: string[], now = new Date()): Promise<Map<string, Date>> {
    const result = new Map<string, Date>();
    if (vetIds.length === 0) return result;
    const windowEnd = new Date(now.getTime() + 9 * 86_400_000);
    const [rules, leaves, taken] = await Promise.all([
      this.prisma.availabilityRule.findMany({
        where: {
          vetProfileId: { in: vetIds },
          isActive: true,
          mode: { in: [ConsultMode.CHAT, ConsultMode.CLINIC_VISIT] },
        },
      }),
      this.prisma.vetLeave.findMany({ where: { vetProfileId: { in: vetIds } } }),
      this.prisma.bookingSlot.findMany({
        where: { vetProfileId: { in: vetIds }, startsAt: { gte: now, lt: windowEnd } },
        select: { vetProfileId: true, startsAt: true },
      }),
    ]);
    for (const id of vetIds) {
      const own = rules.filter((rule) => rule.vetProfileId === id);
      if (own.length === 0) continue;
      const slots = generateSlots(
        own,
        leaves
          .filter((leave) => leave.vetProfileId === id)
          .map((leave) => ({
            startDate: fromDbDate(leave.startDate),
            endDate: fromDbDate(leave.endDate),
          })),
        new Set(
          taken.filter((slot) => slot.vetProfileId === id).map((slot) => slot.startsAt.getTime()),
        ),
        todayIn(own[0].timezone, now),
        7,
        new Date(now.getTime() + MIN_LEAD_MS),
      );
      if (slots[0]) result.set(id, slots[0].startsAt);
    }
    return result;
  }

  private load(ids: string[]): Promise<VetWithRelations[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.vetProfile.findMany({
      where: { id: { in: ids } },
      include: {
        user: { select: { displayName: true, username: true } },
        availability: { where: { isActive: true }, select: { mode: true, isActive: true } },
      },
    });
  }

  private toSummary(
    vet: VetWithRelations,
    distanceKm: number | null,
    nextAvailableAt: Date | null,
  ): VetSummaryDto {
    const modes = new Set(vet.availability.map((rule) => rule.mode));
    if (vet.externalBookingUrl) modes.add(ConsultMode.EXTERNAL);
    return {
      id: vet.id,
      name: vet.user.displayName ?? vet.user.username,
      photoUrl: vet.photoUrl,
      qualification: vet.qualification,
      specialities: vet.specialities,
      speciesTreated: vet.speciesTreated,
      languages: vet.languages,
      yearsOfExperience: vet.yearsOfExperience,
      chatFeeMinor: vet.chatFeeMinor,
      visitFeeMinor: vet.visitFeeMinor,
      currency: vet.currency,
      ratingAverage: Math.round(vet.ratingAverage * 10) / 10,
      ratingCount: vet.ratingCount,
      modes: [...modes],
      externalBookingUrl: vet.externalBookingUrl,
      distanceKm,
      nextAvailableAt,
    };
  }

  private toChamberDto(chamber: Chamber, clinicName: string | null): VetChamberDto {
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

  /** "Rahim Uddin" → "Rahim U." for public reviews. */
  private maskName(name: string): string {
    const [first, ...rest] = name.trim().split(/\s+/);
    return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
  }
}
