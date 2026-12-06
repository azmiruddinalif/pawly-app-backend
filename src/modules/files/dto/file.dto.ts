import { FilePurpose, FileStatus, FileVisibility } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { CLIENT_UPLOAD_PURPOSES } from '../file-policy';

export class CreateUploadDto {
  /** What the file is for; decides visibility, allowed types and size. */
  @IsEnum(CLIENT_UPLOAD_PURPOSES, {
    message: `purpose must be one of ${CLIENT_UPLOAD_PURPOSES.join(', ')}`,
  })
  purpose!: FilePurpose;

  /** @example "image/jpeg" */
  @IsString()
  @Matches(/^[\w.+-]+\/[\w.+-]+$/)
  contentType!: string;

  /** @example 245678 */
  @IsInt()
  @Min(1)
  sizeBytes!: number;

  /** @example "lab-report.pdf" */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;
}

export class UploadTicketDto {
  fileId!: string;
  /** PUT the raw bytes here with `headers`, then call POST /files/{fileId}/complete. */
  uploadUrl!: string;
  method!: 'PUT';
  headers!: Record<string, string>;
  expiresAt!: Date;
}

export class FileDto {
  id!: string;
  purpose!: FilePurpose;
  visibility!: FileVisibility;
  status!: FileStatus;
  contentType!: string;
  sizeBytes!: number;
  fileName!: string | null;
  /** Permanent URL for PUBLIC files; short-lived signed URL for PRIVATE files. */
  url!: string | null;
  createdAt!: Date;
}
