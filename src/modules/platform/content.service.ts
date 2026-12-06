import { Injectable } from '@nestjs/common';
import {
  type Banner,
  type BlogPost,
  ClientApp,
  ContentStatus,
  type FaqItem,
  FilePurpose,
  type HelpArticle,
  Language,
  type Lead,
  LeadType,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { FilesService } from '../files/files.service';
import {
  type BannerDto,
  type BannerInputDto,
  type BannerQueryDto,
  type BlogPostDto,
  type BlogPostInputDto,
  type BlogPostSummaryDto,
  type BlogQueryDto,
  type ContentBlockDto,
  type ContentBlockInputDto,
  type CreateLeadDto,
  type FaqDto,
  type FaqInputDto,
  type HelpArticleDto,
  type HelpArticleInputDto,
  type HelpQueryDto,
  type LanguageQueryDto,
  type LeadDto,
  type LeadQueryDto,
  type UpdateBannerDto,
  type UpdateBlogPostDto,
  type UpdateFaqDto,
  type UpdateHelpArticleDto,
} from './dto/content.dto';

const unique = (error: unknown, message: string): never => {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
    throw conflict('SLUG_TAKEN', message);
  throw error;
};

/** Website & app content (KAN-131): content blocks, FAQ, blog, banners, help center and website leads. */
@Injectable()
export class ContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  // ─── Content blocks ──────────────────────────────────────────────────────

  async block(
    key: string,
    lang: Language = Language.EN,
    includeDrafts = false,
  ): Promise<ContentBlockDto> {
    const rows = await this.prisma.contentBlock.findMany({
      where: {
        key,
        language: { in: [lang, Language.EN] },
        status: includeDrafts ? undefined : ContentStatus.PUBLISHED,
      },
    });
    // Fall back to English when the translation is missing.
    const row =
      rows.find((r) => r.language === lang) ?? rows.find((r) => r.language === Language.EN);
    if (!row) throw notFound('CONTENT_NOT_FOUND', 'Content not found');
    return {
      key: row.key,
      language: row.language,
      title: row.title,
      body: row.body as Record<string, unknown>,
      status: row.status,
      updatedAt: row.updatedAt,
    };
  }

  async blocks(): Promise<ContentBlockDto[]> {
    const rows = await this.prisma.contentBlock.findMany({
      orderBy: [{ key: 'asc' }, { language: 'asc' }],
    });
    return rows.map((row) => ({
      key: row.key,
      language: row.language,
      title: row.title,
      body: row.body as Record<string, unknown>,
      status: row.status,
      updatedAt: row.updatedAt,
    }));
  }

  async putBlock(
    actorUserId: string,
    key: string,
    dto: ContentBlockInputDto,
  ): Promise<ContentBlockDto> {
    if (!/^[a-z0-9][a-z0-9._-]{1,99}$/.test(key))
      throw badRequest('INVALID_KEY', 'Use lowercase keys like "home.hero"');
    const language = dto.language ?? Language.EN;
    const data = {
      title: dto.title,
      body: dto.body as Prisma.InputJsonValue,
      status: dto.status ?? ContentStatus.PUBLISHED,
      updatedByUserId: actorUserId,
    };
    await this.prisma.contentBlock.upsert({
      where: { key_language: { key, language } },
      create: { key, language, ...data },
      update: data,
    });
    await this.audit.record({
      actorUserId,
      action: 'content.block.put',
      entityType: 'content_block',
      entityId: `${key}:${language}`,
    });
    return this.block(key, language, true);
  }

  // ─── FAQ ─────────────────────────────────────────────────────────────────

  async faqs(query: LanguageQueryDto, includeDrafts = false): Promise<FaqDto[]> {
    const rows = await this.prisma.faqItem.findMany({
      where: {
        app: query.app,
        language: query.lang,
        status: includeDrafts ? undefined : ContentStatus.PUBLISHED,
      },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }],
    });
    return rows.map((row) => this.faqDto(row));
  }

  async createFaq(dto: FaqInputDto): Promise<FaqDto> {
    return this.faqDto(await this.prisma.faqItem.create({ data: dto }));
  }

  async updateFaq(id: string, dto: UpdateFaqDto): Promise<FaqDto> {
    await this.exists(this.prisma.faqItem.findUnique({ where: { id } }), 'FAQ');
    return this.faqDto(await this.prisma.faqItem.update({ where: { id }, data: dto }));
  }

  async deleteFaq(id: string): Promise<void> {
    await this.exists(this.prisma.faqItem.findUnique({ where: { id } }), 'FAQ');
    await this.prisma.faqItem.delete({ where: { id } });
  }

  // ─── Blog ────────────────────────────────────────────────────────────────

  async blog(
    query: BlogQueryDto,
    includeDrafts = false,
  ): Promise<{ items: BlogPostSummaryDto[]; total: number }> {
    const where: Prisma.BlogPostWhereInput = {
      language: query.lang,
      tags: query.tag ? { has: query.tag } : undefined,
      ...(includeDrafts
        ? {}
        : { status: ContentStatus.PUBLISHED, publishedAt: { lte: new Date() } }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.blogPost.count({ where }),
      this.prisma.blogPost.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        take: query.limit ?? 12,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: rows.map((row) => this.blogSummary(row)) };
  }

  async post(slugOrId: string, includeDrafts = false): Promise<BlogPostDto> {
    const isUuid = /^[0-9a-f-]{36}$/i.test(slugOrId);
    const post = await this.prisma.blogPost.findFirst({
      where: {
        ...(isUuid ? { id: slugOrId } : { slug: slugOrId }),
        ...(includeDrafts
          ? {}
          : { status: ContentStatus.PUBLISHED, publishedAt: { lte: new Date() } }),
      },
    });
    if (!post) throw notFound('POST_NOT_FOUND', 'Post not found');
    const author = post.authorUserId
      ? await this.prisma.user.findUnique({
          where: { id: post.authorUserId },
          select: { displayName: true, username: true },
        })
      : null;
    return {
      ...this.blogSummary(post),
      body: post.body,
      authorName: author ? (author.displayName ?? author.username) : null,
      updatedAt: post.updatedAt,
    };
  }

  async createPost(actorUserId: string, dto: BlogPostInputDto): Promise<BlogPostDto> {
    const { coverFileId, ...rest } = dto;
    const coverUrl = coverFileId ? await this.publicUrl(actorUserId, coverFileId) : undefined;
    try {
      const post = await this.prisma.blogPost.create({
        data: {
          ...rest,
          coverUrl,
          authorUserId: actorUserId,
          publishedAt: dto.status === ContentStatus.PUBLISHED ? new Date() : null,
        },
      });
      return this.post(post.id, true);
    } catch (error) {
      return unique(error, 'A post with that slug exists');
    }
  }

  async updatePost(actorUserId: string, id: string, dto: UpdateBlogPostDto): Promise<BlogPostDto> {
    const post = await this.exists(this.prisma.blogPost.findUnique({ where: { id } }), 'Post');
    const { coverFileId, ...rest } = dto;
    const coverUrl = coverFileId ? await this.publicUrl(actorUserId, coverFileId) : undefined;
    try {
      await this.prisma.blogPost.update({
        where: { id },
        data: {
          ...rest,
          coverUrl,
          publishedAt:
            dto.status === ContentStatus.PUBLISHED && !post.publishedAt ? new Date() : undefined,
        },
      });
    } catch (error) {
      unique(error, 'A post with that slug exists');
    }
    return this.post(id, true);
  }

  async deletePost(id: string): Promise<void> {
    await this.exists(this.prisma.blogPost.findUnique({ where: { id } }), 'Post');
    await this.prisma.blogPost.update({ where: { id }, data: { status: ContentStatus.ARCHIVED } });
  }

  // ─── Banners ─────────────────────────────────────────────────────────────

  async banners(query: BannerQueryDto, includeInactive = false): Promise<BannerDto[]> {
    const now = new Date();
    const rows = await this.prisma.banner.findMany({
      where: {
        app: query.app,
        placement: query.placement,
        ...(includeInactive
          ? {}
          : {
              isActive: true,
              AND: [
                { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
                { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
              ],
            }),
      },
      orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }],
    });
    return rows.map((row) => this.bannerDto(row));
  }

  async createBanner(actorUserId: string, dto: BannerInputDto): Promise<BannerDto> {
    const { imageFileId, ...rest } = dto;
    const imageUrl = await this.publicUrl(actorUserId, imageFileId);
    return this.bannerDto(
      await this.prisma.banner.create({
        data: { ...rest, app: dto.app ?? ClientApp.CONSUMER, imageUrl },
      }),
    );
  }

  async updateBanner(actorUserId: string, id: string, dto: UpdateBannerDto): Promise<BannerDto> {
    await this.exists(this.prisma.banner.findUnique({ where: { id } }), 'Banner');
    const { imageFileId, ...rest } = dto;
    const imageUrl = imageFileId ? await this.publicUrl(actorUserId, imageFileId) : undefined;
    return this.bannerDto(
      await this.prisma.banner.update({ where: { id }, data: { ...rest, imageUrl } }),
    );
  }

  async deleteBanner(id: string): Promise<void> {
    await this.exists(this.prisma.banner.findUnique({ where: { id } }), 'Banner');
    await this.prisma.banner.delete({ where: { id } });
  }

  // ─── Help center ─────────────────────────────────────────────────────────

  async help(query: HelpQueryDto, includeDrafts = false): Promise<HelpArticleDto[]> {
    const rows = await this.prisma.helpArticle.findMany({
      where: {
        app: query.app,
        language: query.lang,
        category: query.category,
        status: includeDrafts ? undefined : ContentStatus.PUBLISHED,
        ...(query.q
          ? {
              OR: [
                { title: { contains: query.q, mode: 'insensitive' } },
                { body: { contains: query.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }],
      take: 200,
    });
    return rows.map((row) => this.helpDto(row));
  }

  async helpArticle(slug: string): Promise<HelpArticleDto> {
    const row = await this.prisma.helpArticle.findFirst({
      where: { slug, status: ContentStatus.PUBLISHED },
    });
    if (!row) throw notFound('ARTICLE_NOT_FOUND', 'Article not found');
    return this.helpDto(row);
  }

  async createHelp(dto: HelpArticleInputDto): Promise<HelpArticleDto> {
    try {
      return this.helpDto(await this.prisma.helpArticle.create({ data: dto }));
    } catch (error) {
      return unique(error, 'An article with that slug exists');
    }
  }

  async updateHelp(id: string, dto: UpdateHelpArticleDto): Promise<HelpArticleDto> {
    await this.exists(this.prisma.helpArticle.findUnique({ where: { id } }), 'Article');
    try {
      return this.helpDto(await this.prisma.helpArticle.update({ where: { id }, data: dto }));
    } catch (error) {
      return unique(error, 'An article with that slug exists');
    }
  }

  async deleteHelp(id: string): Promise<void> {
    await this.exists(this.prisma.helpArticle.findUnique({ where: { id } }), 'Article');
    await this.prisma.helpArticle.update({
      where: { id },
      data: { status: ContentStatus.ARCHIVED },
    });
  }

  // ─── Leads ───────────────────────────────────────────────────────────────

  async createLead(dto: CreateLeadDto, ipAddress: string | undefined): Promise<{ received: true }> {
    if (dto.website) return { received: true }; // honeypot: pretend success for bots
    const email = dto.email?.toLowerCase();
    // De-duplicate repeat submissions within a day.
    const since = new Date(Date.now() - 86_400_000);
    const duplicate = await this.prisma.lead.findFirst({
      where: {
        type: dto.type,
        createdAt: { gte: since },
        OR: [...(email ? [{ email }] : []), ...(dto.phone ? [{ phone: dto.phone }] : [])],
      },
    });
    if (duplicate) return { received: true };
    const lead = await this.prisma.lead.create({
      data: {
        type: dto.type,
        name: dto.name,
        email,
        phone: dto.phone,
        city: dto.city,
        message: dto.message,
        data: dto.data as Prisma.InputJsonValue | undefined,
        source: dto.source,
        ipAddress: ipAddress?.slice(0, 64),
      },
    });
    if (dto.type === LeadType.CONTACT || dto.type === LeadType.CLINIC) {
      const support = await this.prisma.systemSetting.findUnique({ where: { key: 'support' } });
      const to = (support?.value as { email?: string } | null)?.email ?? 'support@pawly.com.bd';
      const title = `New ${dto.type.toLowerCase()} lead: ${dto.name ?? email ?? dto.phone}`;
      const body = [
        `Type: ${dto.type}`,
        `Name: ${dto.name ?? '-'}`,
        `Email: ${email ?? '-'}`,
        `Phone: ${dto.phone ?? '-'}`,
        `City: ${dto.city ?? '-'}`,
        '',
        dto.message ?? '',
      ].join('\n');
      await this.messaging
        .sendEmail(
          to,
          'internalAlert',
          Language.EN,
          { title, body },
          `lead:${lead.type.toLowerCase()}`,
        )
        .catch(() => undefined);
    }
    return { received: true };
  }

  async leads(query: LeadQueryDto): Promise<{ items: LeadDto[]; total: number }> {
    const where: Prisma.LeadWhereInput = { type: query.type, status: query.status };
    const [total, rows] = await Promise.all([
      this.prisma.lead.count({ where }),
      this.prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: rows.map((row) => this.leadDto(row)) };
  }

  async updateLead(id: string, status: LeadDto['status']): Promise<LeadDto> {
    await this.exists(this.prisma.lead.findUnique({ where: { id } }), 'Lead');
    return this.leadDto(await this.prisma.lead.update({ where: { id }, data: { status } }));
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async exists<T>(promise: Promise<T | null>, label: string): Promise<T> {
    const row = await promise;
    if (!row) throw notFound(`${label.toUpperCase()}_NOT_FOUND`, `${label} not found`);
    return row;
  }

  private async publicUrl(userId: string, fileId: string): Promise<string> {
    const [id] = await this.files.assertAttachable(
      userId,
      [fileId],
      [FilePurpose.CONTENT_IMAGE, FilePurpose.PRODUCT_IMAGE],
    );
    return this.files.publicUrl(await this.prisma.fileObject.findUniqueOrThrow({ where: { id } }));
  }

  private faqDto(row: FaqItem): FaqDto {
    return {
      id: row.id,
      app: row.app,
      language: row.language,
      category: row.category,
      question: row.question,
      answer: row.answer,
      sortOrder: row.sortOrder,
      status: row.status,
    };
  }

  private blogSummary(row: BlogPost): BlogPostSummaryDto {
    return {
      id: row.id,
      slug: row.slug,
      language: row.language,
      title: row.title,
      excerpt: row.excerpt,
      coverUrl: row.coverUrl,
      tags: row.tags,
      status: row.status,
      publishedAt: row.publishedAt,
    };
  }

  private bannerDto(row: Banner): BannerDto {
    return {
      id: row.id,
      app: row.app,
      placement: row.placement,
      title: row.title,
      imageUrl: row.imageUrl,
      linkUrl: row.linkUrl,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      sortOrder: row.sortOrder,
      isActive: row.isActive,
    };
  }

  private helpDto(row: HelpArticle): HelpArticleDto {
    return {
      id: row.id,
      slug: row.slug,
      app: row.app,
      language: row.language,
      category: row.category,
      title: row.title,
      body: row.body,
      sortOrder: row.sortOrder,
      status: row.status,
      updatedAt: row.updatedAt,
    };
  }

  private leadDto(row: Lead): LeadDto {
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      email: row.email,
      phone: row.phone,
      city: row.city,
      message: row.message,
      data: row.data as Record<string, unknown> | null,
      source: row.source,
      status: row.status,
      createdAt: row.createdAt,
    };
  }
}
