import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type FileObject, type FilePurpose, FileStatus, FileVisibility } from '@prisma/client';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infrastructure/storage/object-storage';
import { VIRUS_SCANNER, type VirusScanner } from '../../infrastructure/storage/virus-scanner';
import { type CreateUploadDto, type FileDto, type UploadTicketDto } from './dto/file.dto';
import { EXTENSIONS, FILE_POLICIES, sniffContentType } from './file-policy';

const UPLOAD_URL_TTL_SECONDS = 15 * 60;
const DOWNLOAD_URL_TTL_SECONDS = 10 * 60;

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
  ) {}

  /** Step 1 of a direct upload: reserves a file and returns a presigned PUT URL. */
  async createUpload(userId: string, dto: CreateUploadDto): Promise<UploadTicketDto> {
    const policy = FILE_POLICIES[dto.purpose];
    this.assertAllowed(dto.purpose, dto.contentType, dto.sizeBytes);

    const key = `${dto.purpose.toLowerCase()}/${userId}/${randomUUID()}.${EXTENSIONS[dto.contentType] ?? 'bin'}`;
    const file = await this.prisma.fileObject.create({
      data: {
        ownerUserId: userId,
        purpose: dto.purpose,
        visibility: policy.visibility,
        key,
        contentType: dto.contentType,
        sizeBytes: dto.sizeBytes,
        fileName: dto.fileName,
      },
    });
    const upload = await this.storage.presignUpload(
      policy.visibility,
      key,
      dto.contentType,
      UPLOAD_URL_TTL_SECONDS,
    );
    return {
      fileId: file.id,
      uploadUrl: upload.url,
      method: upload.method,
      headers: upload.headers,
      expiresAt: upload.expiresAt,
    };
  }

  /** Step 2: verifies the uploaded bytes (size, real type, virus scan) and marks the file READY. */
  async complete(userId: string, fileId: string): Promise<FileDto> {
    const file = await this.prisma.fileObject.findFirst({
      where: { id: fileId, ownerUserId: userId, deletedAt: null },
    });
    if (!file) throw notFound('FILE_NOT_FOUND', 'File not found');
    if (file.status !== FileStatus.PENDING) return this.toDto(file);

    const policy = FILE_POLICIES[file.purpose];
    const info = await this.storage.head(file.visibility, file.key);
    if (!info)
      throw badRequest('FILE_NOT_UPLOADED', 'Upload the file to uploadUrl before completing it');
    if (info.sizeBytes > policy.maxMb * 1024 * 1024) {
      await this.reject(file, 'too large');
      throw badRequest(
        'FILE_TOO_LARGE',
        `Files for ${file.purpose} must be at most ${policy.maxMb} MB`,
      );
    }

    const content = await this.storage.get(file.visibility, file.key);
    const actualType = sniffContentType(content);
    if (!actualType || !policy.contentTypes.includes(actualType)) {
      await this.reject(file, `content is ${actualType ?? 'unknown'}`);
      throw badRequest('FILE_TYPE_NOT_ALLOWED', `Allowed types: ${policy.contentTypes.join(', ')}`);
    }

    let scanResult: string | undefined;
    if (policy.scan && this.scanner.enabled) {
      const result = await this.scanner.scan(content);
      if (!result.clean) {
        await this.storage.delete(file.visibility, file.key);
        await this.prisma.fileObject.update({
          where: { id: file.id },
          data: { status: FileStatus.QUARANTINED, scanResult: result.signature?.slice(0, 255) },
        });
        this.logger.warn(`Quarantined file ${file.id}: ${result.signature}`);
        throw badRequest('FILE_INFECTED', 'The file failed the security scan and was removed');
      }
      scanResult = 'clean';
    }

    const updated = await this.prisma.fileObject.update({
      where: { id: file.id },
      data: {
        status: FileStatus.READY,
        sizeBytes: info.sizeBytes,
        contentType: actualType,
        scanResult,
      },
    });
    return this.toDto(updated);
  }

  /** Server-side upload (multipart endpoints, generated PDFs and exports). */
  async storeBuffer(
    ownerUserId: string | null,
    purpose: FilePurpose,
    content: Buffer,
    contentType: string,
    fileName?: string,
  ): Promise<FileObject> {
    const policy = FILE_POLICIES[purpose];
    const key = `${purpose.toLowerCase()}/${ownerUserId ?? 'system'}/${randomUUID()}.${EXTENSIONS[contentType] ?? 'bin'}`;
    await this.storage.put(policy.visibility, key, content, contentType);
    return this.prisma.fileObject.create({
      data: {
        ownerUserId,
        purpose,
        visibility: policy.visibility,
        key,
        contentType,
        sizeBytes: content.length,
        fileName,
        status: FileStatus.READY,
      },
    });
  }

  async getForOwner(userId: string, fileId: string): Promise<FileDto> {
    const file = await this.prisma.fileObject.findFirst({
      where: { id: fileId, ownerUserId: userId, deletedAt: null },
    });
    if (!file) throw notFound('FILE_NOT_FOUND', 'File not found');
    return this.toDto(file);
  }

  async deleteForOwner(userId: string, fileId: string): Promise<void> {
    const file = await this.prisma.fileObject.findFirst({
      where: { id: fileId, ownerUserId: userId, deletedAt: null },
    });
    if (!file) throw notFound('FILE_NOT_FOUND', 'File not found');
    await this.storage.delete(file.visibility, file.key);
    await this.prisma.fileObject.update({
      where: { id: file.id },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * Validates that files can be attached to an entity: they exist, are READY, belong to the user
   * and have an expected purpose. Returns their ids in input order.
   */
  async assertAttachable(
    userId: string,
    fileIds: string[] | undefined,
    purposes: FilePurpose[],
  ): Promise<string[]> {
    if (!fileIds?.length) return [];
    const unique = [...new Set(fileIds)];
    const files = await this.prisma.fileObject.findMany({
      where: {
        id: { in: unique },
        ownerUserId: userId,
        deletedAt: null,
        status: FileStatus.READY,
        purpose: { in: purposes },
      },
      select: { id: true },
    });
    if (files.length !== unique.length) {
      throw badRequest(
        'FILE_NOT_ATTACHABLE',
        `Every attachment must be a completed upload of type ${purposes.join(' or ')}`,
      );
    }
    return unique;
  }

  /** Signed URLs for files the caller has already been authorised to see. */
  async describe(fileIds: string[]): Promise<FileDto[]> {
    if (fileIds.length === 0) return [];
    const files = await this.prisma.fileObject.findMany({
      where: { id: { in: fileIds }, deletedAt: null },
    });
    const byId = new Map(files.map((file) => [file.id, file]));
    const ordered = fileIds.map((id) => byId.get(id)).filter((file): file is FileObject => !!file);
    return Promise.all(ordered.map((file) => this.toDto(file)));
  }

  async downloadUrl(file: FileObject): Promise<string> {
    return this.storage.presignDownload(
      file.visibility,
      file.key,
      DOWNLOAD_URL_TTL_SECONDS,
      file.fileName ?? undefined,
    );
  }

  publicUrl(file: FileObject): string {
    if (file.visibility !== FileVisibility.PUBLIC) {
      throw new Error('Only public files have a permanent URL');
    }
    return this.storage.publicUrl(file.key);
  }

  private assertAllowed(purpose: FilePurpose, contentType: string, sizeBytes: number): void {
    const policy = FILE_POLICIES[purpose];
    if (!policy.contentTypes.includes(contentType)) {
      throw badRequest(
        'FILE_TYPE_NOT_ALLOWED',
        `Allowed types for ${purpose}: ${policy.contentTypes.join(', ')}`,
      );
    }
    if (sizeBytes > policy.maxMb * 1024 * 1024) {
      throw badRequest('FILE_TOO_LARGE', `Files for ${purpose} must be at most ${policy.maxMb} MB`);
    }
  }

  private async reject(file: FileObject, reason: string): Promise<void> {
    await this.storage.delete(file.visibility, file.key);
    await this.prisma.fileObject.update({
      where: { id: file.id },
      data: { deletedAt: new Date(), scanResult: `rejected: ${reason}`.slice(0, 255) },
    });
  }

  private async toDto(file: FileObject): Promise<FileDto> {
    return {
      id: file.id,
      purpose: file.purpose,
      visibility: file.visibility,
      status: file.status,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      fileName: file.fileName,
      url: file.status === FileStatus.READY ? await this.downloadUrl(file) : null,
      createdAt: file.createdAt,
    };
  }
}
