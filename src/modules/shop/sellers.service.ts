import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  FilePurpose,
  ProductStatus,
  Prisma,
  type Seller,
  SellerRole,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/exceptions/errors';
import { FieldCipher } from '../../common/security/field-cipher';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  type AddSellerMemberDto,
  type AdminSellerDto,
  type AdminSellerQueryDto,
  type ApplySellerDto,
  type MySellerDto,
  type SellerMemberDto,
  type SellerPublicDto,
  type SellerReviewDecisionDto,
  type UpdateSellerDto,
} from './dto/seller.dto';

const mask = (value: string | null): string | null => (value ? `••••${value.slice(-4)}` : null);

/** Sellers (KAN-128): onboarding with KYC (encrypted at rest), admin verification and team members. */
@Injectable()
export class SellersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly files: FilesService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async apply(userId: string, dto: ApplySellerDto): Promise<MySellerDto> {
    if (await this.prisma.seller.findFirst({ where: { ownerUserId: userId } })) {
      throw conflict('ALREADY_SELLER', 'You already have a seller account');
    }
    const kycFileIds = await this.files.assertAttachable(userId, dto.kycFileIds, [
      FilePurpose.SELLER_KYC,
    ]);
    if (kycFileIds.length === 0)
      throw badRequest('KYC_REQUIRED', 'Upload your NID (and trade licence if you have one)');
    const logoUrl = dto.logoFileId ? await this.logoUrl(userId, dto.logoFileId) : undefined;
    const seller = await this.prisma.$transaction(async (tx) => {
      const created = await tx.seller.create({
        data: {
          ownerUserId: userId,
          storeName: dto.storeName,
          slug: this.slug(dto.storeName),
          about: dto.about,
          phone: dto.phone,
          email: dto.email,
          pickupAddress: dto.pickupAddress,
          city: dto.city,
          logoUrl,
          tradeLicenseNoEnc: this.cipher.encrypt(dto.tradeLicenseNo),
          nidNumberEnc: this.cipher.encrypt(dto.nidNumber),
          kycFileIds,
          payoutMethod: dto.payoutMethod,
          payoutAccountEnc: this.cipher.encrypt(dto.payoutAccount),
          payoutAccountName: dto.payoutAccountName,
        },
      });
      await tx.sellerMember.create({
        data: { sellerId: created.id, userId, role: SellerRole.OWNER },
      });
      return created;
    });
    await this.audit.record({
      actorUserId: userId,
      action: 'seller.apply',
      entityType: 'seller',
      entityId: seller.id,
    });
    return this.mine(userId);
  }

  async mine(userId: string): Promise<MySellerDto> {
    const { seller, role } = await this.membership(userId);
    return this.myDto(seller, role);
  }

  async update(userId: string, dto: UpdateSellerDto): Promise<MySellerDto> {
    const { seller } = await this.membership(userId, [SellerRole.OWNER, SellerRole.MANAGER]);
    const kycFileIds = dto.kycFileIds
      ? await this.files.assertAttachable(userId, dto.kycFileIds, [FilePurpose.SELLER_KYC])
      : undefined;
    const logoUrl = dto.logoFileId ? await this.logoUrl(userId, dto.logoFileId) : undefined;
    const kycChanged = dto.tradeLicenseNo !== undefined || kycFileIds !== undefined;
    const payoutChanged = dto.payoutMethod !== undefined || dto.payoutAccount !== undefined;
    if (payoutChanged && seller.ownerUserId !== userId)
      throw forbidden('OWNER_ONLY', 'Only the owner can change payout details');
    await this.prisma.seller.update({
      where: { id: seller.id },
      data: {
        storeName: dto.storeName,
        about: dto.about,
        phone: dto.phone,
        email: dto.email,
        pickupAddress: dto.pickupAddress,
        city: dto.city,
        logoUrl,
        tradeLicenseNoEnc:
          dto.tradeLicenseNo !== undefined ? this.cipher.encrypt(dto.tradeLicenseNo) : undefined,
        kycFileIds,
        payoutMethod: dto.payoutMethod,
        payoutAccountEnc:
          dto.payoutAccount !== undefined ? this.cipher.encrypt(dto.payoutAccount) : undefined,
        payoutAccountName: dto.payoutAccountName,
        // Changed KYC on a rejected application re-submits it.
        status:
          kycChanged && seller.status === VerificationStatus.REJECTED
            ? VerificationStatus.SUBMITTED
            : undefined,
      },
    });
    if (payoutChanged)
      await this.audit.record({
        actorUserId: userId,
        action: 'seller.payout-details.update',
        entityType: 'seller',
        entityId: seller.id,
      });
    return this.mine(userId);
  }

  async publicProfile(sellerIdOrSlug: string): Promise<SellerPublicDto> {
    const isUuid = /^[0-9a-f-]{36}$/i.test(sellerIdOrSlug);
    const seller = await this.prisma.seller.findFirst({
      where: {
        status: VerificationStatus.APPROVED,
        ...(isUuid ? { id: sellerIdOrSlug } : { slug: sellerIdOrSlug }),
      },
    });
    if (!seller) throw notFound('SELLER_NOT_FOUND', 'Shop not found');
    return this.publicDto(seller);
  }

  // ─── Members ─────────────────────────────────────────────────────────────

  async members(userId: string): Promise<SellerMemberDto[]> {
    const { seller } = await this.membership(userId);
    return this.memberDtos(seller.id);
  }

  async addMember(userId: string, dto: AddSellerMemberDto): Promise<SellerMemberDto[]> {
    const { seller } = await this.membership(userId, [SellerRole.OWNER, SellerRole.MANAGER]);
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [{ phone: dto.phoneOrEmail }, { email: dto.phoneOrEmail.toLowerCase() }],
      },
    });
    if (!user) throw notFound('USER_NOT_FOUND', 'No Pawly account uses that phone or email');
    if ((await this.prisma.sellerMember.count({ where: { sellerId: seller.id } })) >= 10)
      throw badRequest('MEMBER_LIMIT', 'Up to 10 team members');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.sellerMember.create({
          data: { sellerId: seller.id, userId: user.id, role: dto.role },
        });
        if (
          !user.roles.includes(UserRole.SELLER) &&
          seller.status === VerificationStatus.APPROVED
        ) {
          await tx.user.update({
            where: { id: user.id },
            data: { roles: [...user.roles, UserRole.SELLER] },
          });
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('ALREADY_MEMBER', 'Already on the team');
      throw error;
    }
    return this.memberDtos(seller.id);
  }

  async removeMember(userId: string, memberUserId: string): Promise<void> {
    const { seller, role } = await this.membership(userId);
    if (memberUserId !== userId && role === SellerRole.STAFF)
      throw forbidden('NOT_ALLOWED', 'Only the owner or a manager can remove members');
    if (memberUserId === seller.ownerUserId)
      throw badRequest('OWNER_CANNOT_LEAVE', 'The owner cannot be removed');
    const deleted = await this.prisma.sellerMember.deleteMany({
      where: { sellerId: seller.id, userId: memberUserId },
    });
    if (deleted.count === 0) throw notFound('MEMBER_NOT_FOUND', 'Member not found');
    if ((await this.prisma.sellerMember.count({ where: { userId: memberUserId } })) === 0) {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: memberUserId },
        select: { roles: true },
      });
      await this.prisma.user.update({
        where: { id: memberUserId },
        data: { roles: user.roles.filter((r) => r !== UserRole.SELLER) },
      });
    }
  }

  // ─── Admin ───────────────────────────────────────────────────────────────

  async adminList(query: AdminSellerQueryDto): Promise<AdminSellerDto[]> {
    const sellers = await this.prisma.seller.findMany({
      where: {
        status: query.status,
        ...(query.q
          ? {
              OR: [
                { storeName: { contains: query.q, mode: 'insensitive' } },
                { phone: { contains: query.q } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return Promise.all(sellers.map((seller) => this.adminDto(seller)));
  }

  async adminGet(sellerId: string): Promise<AdminSellerDto> {
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId } });
    if (!seller) throw notFound('SELLER_NOT_FOUND', 'Seller not found');
    return this.adminDto(seller);
  }

  async review(
    actorUserId: string,
    sellerId: string,
    dto: SellerReviewDecisionDto,
  ): Promise<AdminSellerDto> {
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId } });
    if (!seller) throw notFound('SELLER_NOT_FOUND', 'Seller not found');
    if (
      dto.commissionPercent !== undefined &&
      (dto.commissionPercent < 0 || dto.commissionPercent > 50)
    ) {
      throw badRequest('INVALID_COMMISSION', 'Commission must be between 0 and 50%');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.seller.update({
        where: { id: sellerId },
        data: {
          status: dto.status,
          rejectionReason:
            dto.status === VerificationStatus.APPROVED ? null : (dto.reason ?? undefined),
          commissionPercent: dto.commissionPercent,
        },
      });
      const memberIds = (
        await tx.sellerMember.findMany({ where: { sellerId }, select: { userId: true } })
      ).map((m) => m.userId);
      for (const id of memberIds) {
        const user = await tx.user.findUniqueOrThrow({ where: { id }, select: { roles: true } });
        const roles = new Set(user.roles);
        if (dto.status === VerificationStatus.APPROVED) roles.add(UserRole.SELLER);
        else if (
          dto.status === VerificationStatus.SUSPENDED ||
          dto.status === VerificationStatus.REJECTED
        )
          roles.delete(UserRole.SELLER);
        await tx.user.update({ where: { id }, data: { roles: [...roles] } });
      }
      // Suspended shops disappear from the catalog.
      if (dto.status === VerificationStatus.SUSPENDED) {
        await tx.product.updateMany({
          where: { sellerId, status: ProductStatus.ACTIVE },
          data: { status: ProductStatus.DRAFT },
        });
      }
    });
    await this.audit.record({
      actorUserId,
      action: `seller.review.${dto.status.toLowerCase()}`,
      entityType: 'seller',
      entityId: sellerId,
      data: { reason: dto.reason ?? null, commissionPercent: dto.commissionPercent ?? null },
    });
    await this.notifications
      .notifyTemplate(
        [seller.ownerUserId],
        'verificationUpdate',
        {
          kind: 'seller',
          status: dto.status.toLowerCase().replace('_', ' '),
          reason:
            dto.status === VerificationStatus.APPROVED
              ? 'Add products and start selling on Pawly.'
              : (dto.reason ?? 'We will update you soon.'),
        },
        {
          data: { sellerId, status: dto.status },
          dedupeKey: `seller-review:${sellerId}:${dto.status}:${Date.now()}`,
        },
      )
      .catch(() => undefined);
    return this.adminGet(sellerId);
  }

  // ─── Access helpers ──────────────────────────────────────────────────────

  async membership(
    userId: string,
    roles?: SellerRole[],
  ): Promise<{ seller: Seller; role: SellerRole }> {
    const member = await this.prisma.sellerMember.findFirst({
      where: { userId },
      include: { seller: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!member)
      throw notFound('SELLER_NOT_FOUND', 'You do not have a seller account. Apply first.');
    if (roles && !roles.includes(member.role))
      throw forbidden('SELLER_ROLE_REQUIRED', `Requires role: ${roles.join(' or ')}`);
    return { seller: member.seller, role: member.role };
  }

  async approvedMembership(
    userId: string,
    roles?: SellerRole[],
  ): Promise<{ seller: Seller; role: SellerRole }> {
    const result = await this.membership(userId, roles);
    if (result.seller.status !== VerificationStatus.APPROVED)
      throw forbidden('SELLER_NOT_APPROVED', 'Your shop must be approved first');
    return result;
  }

  async commissionPercent(seller: Pick<Seller, 'commissionPercent'>): Promise<number> {
    if (seller.commissionPercent !== null) return Number(seller.commissionPercent);
    return (await this.settings.get('commission')).shopPercent;
  }

  // ─── Mapping ─────────────────────────────────────────────────────────────

  private async publicDto(seller: Seller): Promise<SellerPublicDto> {
    const productCount = await this.prisma.product.count({
      where: { sellerId: seller.id, status: ProductStatus.ACTIVE, deletedAt: null },
    });
    return {
      id: seller.id,
      storeName: seller.storeName,
      slug: seller.slug,
      about: seller.about,
      logoUrl: seller.logoUrl,
      city: seller.city,
      ratingAverage: seller.ratingAverage,
      ratingCount: seller.ratingCount,
      productCount,
    };
  }

  private async myDto(seller: Seller, role: SellerRole): Promise<MySellerDto> {
    return {
      ...(await this.publicDto(seller)),
      status: seller.status,
      rejectionReason: seller.rejectionReason,
      phone: seller.phone,
      email: seller.email,
      pickupAddress: seller.pickupAddress,
      tradeLicenseMasked: mask(this.cipher.decrypt(seller.tradeLicenseNoEnc)),
      nidMasked: mask(this.cipher.decrypt(seller.nidNumberEnc)),
      payoutMethod: seller.payoutMethod,
      payoutAccountMasked: mask(this.cipher.decrypt(seller.payoutAccountEnc)),
      payoutAccountName: seller.payoutAccountName,
      myRole: role,
      kycDocuments: await this.files.describe(seller.kycFileIds),
      commissionPercent: await this.commissionPercent(seller),
    };
  }

  private async adminDto(seller: Seller): Promise<AdminSellerDto> {
    return {
      ...(await this.myDto(seller, SellerRole.OWNER)),
      ownerUserId: seller.ownerUserId,
      tradeLicenseNo: this.cipher.decrypt(seller.tradeLicenseNoEnc),
      nidNumber: this.cipher.decrypt(seller.nidNumberEnc),
      payoutAccount: this.cipher.decrypt(seller.payoutAccountEnc),
      createdAt: seller.createdAt,
    };
  }

  private async memberDtos(sellerId: string): Promise<SellerMemberDto[]> {
    const rows = await this.prisma.sellerMember.findMany({
      where: { sellerId },
      include: { user: { select: { displayName: true, username: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      userId: row.userId,
      name: row.user.displayName ?? row.user.username,
      role: row.role,
      joinedAt: row.createdAt,
    }));
  }

  private async logoUrl(userId: string, fileId: string): Promise<string> {
    const [id] = await this.files.assertAttachable(
      userId,
      [fileId],
      [FilePurpose.AVATAR, FilePurpose.PRODUCT_IMAGE],
    );
    return this.files.publicUrl(await this.prisma.fileObject.findUniqueOrThrow({ where: { id } }));
  }

  private slug(name: string): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 140) || 'shop';
    return `${base}-${randomBytes(3).toString('hex')}`;
  }
}
