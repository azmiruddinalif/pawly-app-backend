import { Injectable } from '@nestjs/common';
import {
  BookingStatus,
  FilePurpose,
  OrderStatus,
  Prisma,
  type Review,
  ReviewStatus,
  ReviewTarget,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FilesService } from '../files/files.service';
import {
  type AdminReviewDto,
  type AdminReviewQueryDto,
  type CreateProductReviewDto,
  type CreateSellerReviewDto,
  type CreateVetReviewDto,
  type ModerateReviewDto,
  type RatingSummaryDto,
  type ReviewDto,
  type ReviewPageDto,
  type ReviewQueryDto,
  type UpdateReviewDto,
} from './dto/review.dto';

/** Reports at which a review is hidden pending moderation. */
const AUTO_FLAG_REPORTS = 3;
const EDIT_WINDOW_MS = 30 * 86_400_000;

export function maskName(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Pawly user';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/**
 * Reviews for vets (after a completed booking), products (after delivery) and sellers (per order).
 * Ratings on the target are recomputed from PUBLISHED reviews on every change (KAN-126).
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}

  // ─── Write ───────────────────────────────────────────────────────────────

  async reviewVet(userId: string, dto: CreateVetReviewDto): Promise<ReviewDto> {
    const booking = await this.prisma.booking.findUnique({ where: { id: dto.bookingId } });
    if (!booking || booking.userId !== userId)
      throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    if (booking.status !== BookingStatus.COMPLETED)
      throw badRequest(
        'NOT_REVIEWABLE',
        'You can review a vet after the consultation is completed',
      );
    return this.create(userId, dto, {
      target: ReviewTarget.VET,
      vetProfileId: booking.vetProfileId,
      bookingId: booking.id,
    });
  }

  async reviewProduct(userId: string, dto: CreateProductReviewDto): Promise<ReviewDto> {
    const item = await this.prisma.orderItem.findUnique({
      where: { id: dto.orderItemId },
      include: { order: true },
    });
    if (!item || item.order.userId !== userId)
      throw notFound('ORDER_ITEM_NOT_FOUND', 'Order item not found');
    if (item.order.status !== OrderStatus.DELIVERED)
      throw badRequest('NOT_REVIEWABLE', 'You can review a product after it is delivered');
    return this.create(userId, dto, {
      target: ReviewTarget.PRODUCT,
      productId: item.productId,
      orderItemId: item.id,
      orderId: item.orderId,
    });
  }

  async reviewSeller(userId: string, dto: CreateSellerReviewDto): Promise<ReviewDto> {
    const order = await this.prisma.order.findUnique({ where: { id: dto.orderId } });
    if (!order || order.userId !== userId) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (order.status !== OrderStatus.DELIVERED)
      throw badRequest('NOT_REVIEWABLE', 'You can review a seller after the order is delivered');
    return this.create(userId, dto, {
      target: ReviewTarget.SELLER,
      sellerId: order.sellerId,
      orderId: order.id,
    });
  }

  private async create(
    userId: string,
    dto: { rating: number; text?: string; photoFileIds?: string[] },
    link: Pick<
      Prisma.ReviewUncheckedCreateInput,
      'target' | 'vetProfileId' | 'productId' | 'sellerId' | 'bookingId' | 'orderItemId' | 'orderId'
    >,
  ): Promise<ReviewDto> {
    const photoUrls = await this.photoUrls(userId, dto.photoFileIds);
    try {
      const review = await this.prisma.review.create({
        data: { ...link, authorUserId: userId, rating: dto.rating, text: dto.text, photoUrls },
      });
      await this.recompute(review);
      return (await this.toDtos([review], userId))[0];
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('ALREADY_REVIEWED', 'You have already reviewed this');
      }
      throw error;
    }
  }

  async update(userId: string, reviewId: string, dto: UpdateReviewDto): Promise<ReviewDto> {
    const review = await this.own(userId, reviewId);
    if (Date.now() - review.createdAt.getTime() > EDIT_WINDOW_MS)
      throw badRequest('EDIT_WINDOW_CLOSED', 'Reviews can be edited for 30 days');
    const updated = await this.prisma.review.update({
      where: { id: review.id },
      data: {
        rating: dto.rating,
        text: dto.text,
        photoUrls: dto.photoFileIds ? await this.photoUrls(userId, dto.photoFileIds) : undefined,
      },
    });
    await this.recompute(updated);
    return (await this.toDtos([updated], userId))[0];
  }

  async remove(userId: string, reviewId: string): Promise<void> {
    const review = await this.own(userId, reviewId);
    await this.prisma.$transaction([
      this.prisma.reviewReport.deleteMany({ where: { reviewId: review.id } }),
      this.prisma.review.delete({ where: { id: review.id } }),
    ]);
    await this.recompute(review);
  }

  /** The vet, or a member of the seller (for product and seller reviews), replies once (can edit). */
  async reply(userId: string, reviewId: string, reply: string): Promise<ReviewDto> {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    if (!(await this.canReply(userId, review)))
      throw forbidden('NOT_ALLOWED', 'Only the reviewed vet or seller can reply');
    const updated = await this.prisma.review.update({
      where: { id: review.id },
      data: { reply, repliedAt: new Date() },
    });
    return (await this.toDtos([updated], userId))[0];
  }

  async report(userId: string, reviewId: string, reason: string): Promise<void> {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review || review.status === ReviewStatus.HIDDEN)
      throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    if (review.authorUserId === userId)
      throw badRequest('OWN_REVIEW', 'You cannot report your own review');
    try {
      await this.prisma.reviewReport.create({ data: { reviewId, reporterUserId: userId, reason } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return;
      throw error;
    }
    const updated = await this.prisma.review.update({
      where: { id: reviewId },
      data: { reportCount: { increment: 1 } },
    });
    if (updated.reportCount >= AUTO_FLAG_REPORTS && updated.status === ReviewStatus.PUBLISHED) {
      const flagged = await this.prisma.review.update({
        where: { id: reviewId },
        data: { status: ReviewStatus.FLAGGED },
      });
      await this.recompute(flagged);
    }
  }

  // ─── Read ────────────────────────────────────────────────────────────────

  async listFor(
    target: ReviewTarget,
    targetId: string,
    query: ReviewQueryDto,
    viewerId: string | null,
  ): Promise<ReviewPageDto> {
    const where: Prisma.ReviewWhereInput = {
      ...this.targetWhere(target, targetId),
      status: ReviewStatus.PUBLISHED,
    };
    const [summary, total, rows] = await Promise.all([
      this.summary(where),
      this.prisma.review.count({ where: { ...where, rating: query.rating } }),
      this.prisma.review.findMany({
        where: { ...where, rating: query.rating },
        orderBy:
          query.sort === 'highest'
            ? [{ rating: 'desc' }, { createdAt: 'desc' }]
            : query.sort === 'lowest'
              ? [{ rating: 'asc' }, { createdAt: 'desc' }]
              : { createdAt: 'desc' },
        take: query.limit ?? 20,
        skip: query.offset ?? 0,
      }),
    ]);
    return { summary, total, items: await this.toDtos(rows, viewerId) };
  }

  async mine(userId: string): Promise<ReviewDto[]> {
    const rows = await this.prisma.review.findMany({
      where: { authorUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.toDtos(rows, userId);
  }

  async adminList(query: AdminReviewQueryDto): Promise<{ items: AdminReviewDto[]; total: number }> {
    const where: Prisma.ReviewWhereInput = {
      status: query.status,
      target: query.target,
      rating: query.rating,
    };
    const [total, rows] = await Promise.all([
      this.prisma.review.count({ where }),
      this.prisma.review.findMany({
        where,
        orderBy:
          query.status === ReviewStatus.FLAGGED
            ? [{ reportCount: 'desc' }, { createdAt: 'desc' }]
            : { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: await this.adminDtos(rows) };
  }

  async moderate(
    adminUserId: string,
    reviewId: string,
    dto: ModerateReviewDto,
  ): Promise<AdminReviewDto> {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    const updated = await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        status: dto.status,
        reportCount: dto.status === ReviewStatus.PUBLISHED ? 0 : undefined,
      },
    });
    if (dto.status === ReviewStatus.PUBLISHED)
      await this.prisma.reviewReport.deleteMany({ where: { reviewId } });
    await this.recompute(updated);
    await this.audit.record({
      actorUserId: adminUserId,
      action: 'review.moderate',
      entityType: 'review',
      entityId: reviewId,
      data: { from: review.status, to: dto.status, note: dto.note ?? null },
    });
    return (await this.adminDtos([updated]))[0];
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private targetWhere(target: ReviewTarget, targetId: string): Prisma.ReviewWhereInput {
    if (target === ReviewTarget.VET) return { target, vetProfileId: targetId };
    if (target === ReviewTarget.PRODUCT) return { target, productId: targetId };
    return { target, sellerId: targetId };
  }

  private async summary(where: Prisma.ReviewWhereInput): Promise<RatingSummaryDto> {
    const groups = await this.prisma.review.groupBy({
      by: ['rating'],
      where,
      _count: { _all: true },
    });
    const distribution = [0, 0, 0, 0, 0];
    for (const group of groups) distribution[group.rating - 1] = group._count._all;
    const count = distribution.reduce((sum, n) => sum + n, 0);
    const average = count
      ? Math.round((distribution.reduce((sum, n, i) => sum + n * (i + 1), 0) / count) * 10) / 10
      : 0;
    return { average, count, distribution };
  }

  /** Keeps ratingAverage / ratingCount on the vet, product or seller in sync. */
  async recompute(
    review: Pick<Review, 'target' | 'vetProfileId' | 'productId' | 'sellerId'>,
  ): Promise<void> {
    const targetId = review.vetProfileId ?? review.productId ?? review.sellerId;
    if (!targetId) return;
    const { average, count } = await this.summary({
      ...this.targetWhere(review.target, targetId),
      status: ReviewStatus.PUBLISHED,
    });
    const data = { ratingAverage: average, ratingCount: count };
    if (review.target === ReviewTarget.VET)
      await this.prisma.vetProfile.update({ where: { id: targetId }, data });
    else if (review.target === ReviewTarget.PRODUCT)
      await this.prisma.product.update({ where: { id: targetId }, data });
    else await this.prisma.seller.update({ where: { id: targetId }, data });
  }

  private async canReply(userId: string, review: Review): Promise<boolean> {
    if (review.vetProfileId) {
      return !!(await this.prisma.vetProfile.findFirst({
        where: { id: review.vetProfileId, userId },
      }));
    }
    let sellerId = review.sellerId;
    if (!sellerId && review.productId) {
      sellerId =
        (
          await this.prisma.product.findUnique({
            where: { id: review.productId },
            select: { sellerId: true },
          })
        )?.sellerId ?? null;
    }
    if (!sellerId) return false;
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
      include: { members: { where: { userId } } },
    });
    return !!seller && (seller.ownerUserId === userId || seller.members.length > 0);
  }

  private async own(userId: string, reviewId: string): Promise<Review> {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review || review.authorUserId !== userId)
      throw notFound('REVIEW_NOT_FOUND', 'Review not found');
    return review;
  }

  private async photoUrls(userId: string, fileIds: string[] | undefined): Promise<string[]> {
    const ids = await this.files.assertAttachable(userId, fileIds, [FilePurpose.REVIEW_PHOTO]);
    if (ids.length === 0) return [];
    const files = await this.prisma.fileObject.findMany({ where: { id: { in: ids } } });
    const byId = new Map(files.map((file) => [file.id, file]));
    return ids.map((id) => this.files.publicUrl(byId.get(id)!));
  }

  private async toDtos(rows: Review[], viewerId: string | null): Promise<ReviewDto[]> {
    const authors = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((row) => row.authorUserId))] } },
      select: { id: true, displayName: true, username: true },
    });
    const nameOf = new Map(
      authors.map((user) => [user.id, maskName(user.displayName ?? user.username)]),
    );
    return rows.map((row) => ({
      id: row.id,
      target: row.target,
      vetProfileId: row.vetProfileId,
      productId: row.productId,
      sellerId: row.sellerId,
      rating: row.rating,
      text: row.text,
      photoUrls: row.photoUrls,
      authorName: nameOf.get(row.authorUserId) ?? 'Pawly user',
      reply: row.reply,
      repliedAt: row.repliedAt,
      status: row.status,
      isMine: row.authorUserId === viewerId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  private async adminDtos(rows: Review[]): Promise<AdminReviewDto[]> {
    const [base, reports] = await Promise.all([
      this.toDtos(rows, null),
      this.prisma.reviewReport.findMany({
        where: { reviewId: { in: rows.map((row) => row.id) } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return base.map((dto, index) => ({
      ...dto,
      authorUserId: rows[index].authorUserId,
      reportCount: rows[index].reportCount,
      reports: reports
        .filter((r) => r.reviewId === dto.id)
        .map((r) => ({
          reason: r.reason,
          reporterUserId: r.reporterUserId,
          createdAt: r.createdAt,
        })),
    }));
  }
}
