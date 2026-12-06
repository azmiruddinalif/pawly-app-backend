import { type FileVisibility } from '@prisma/client';

export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

export interface PresignedUpload {
  url: string;
  method: 'PUT';
  /** Headers the client must send with the upload. */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface ObjectInfo {
  sizeBytes: number;
  contentType?: string;
}

/**
 * Object storage with two areas: PUBLIC (served directly / via CDN, random unguessable keys) and
 * PRIVATE (medical, KYC, exports: only reachable through short-lived signed URLs).
 */
export interface ObjectStorage {
  put(visibility: FileVisibility, key: string, body: Buffer, contentType: string): Promise<void>;
  get(visibility: FileVisibility, key: string): Promise<Buffer>;
  head(visibility: FileVisibility, key: string): Promise<ObjectInfo | null>;
  delete(visibility: FileVisibility, key: string): Promise<void>;
  /** Permanent URL of a PUBLIC object. */
  publicUrl(key: string): string;
  /** Reverse of `publicUrl`; undefined for URLs this storage did not produce. */
  keyFromPublicUrl(url: string): string | undefined;
  presignUpload(
    visibility: FileVisibility,
    key: string,
    contentType: string,
    expiresSeconds: number,
  ): Promise<PresignedUpload>;
  presignDownload(
    visibility: FileVisibility,
    key: string,
    expiresSeconds: number,
    fileName?: string,
  ): Promise<string>;
}
