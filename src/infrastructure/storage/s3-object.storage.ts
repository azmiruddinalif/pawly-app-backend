import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { FileVisibility } from '@prisma/client';
import { type ObjectInfo, type ObjectStorage, type PresignedUpload } from './object-storage';

export interface S3Options {
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
  publicBucket: string;
  privateBucket: string;
  /** CDN in front of the public bucket; falls back to the bucket URL. */
  cdnBaseUrl?: string;
}

/** AWS S3 or any S3-compatible service (Cloudflare R2, DigitalOcean Spaces, MinIO). */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;
  private readonly publicBase: string;

  constructor(private readonly options: S3Options) {
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle,
      credentials:
        options.accessKeyId && options.secretAccessKey
          ? { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey }
          : undefined,
    });
    const bucketUrl = options.endpoint
      ? `${options.endpoint.replace(/\/+$/, '')}/${options.publicBucket}`
      : `https://${options.publicBucket}.s3.${options.region}.amazonaws.com`;
    this.publicBase = `${(options.cdnBaseUrl ?? bucketUrl).replace(/\/+$/, '')}/`;
  }

  async put(
    visibility: FileVisibility,
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket(visibility),
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl:
          visibility === FileVisibility.PUBLIC
            ? 'public, max-age=31536000, immutable'
            : 'private, no-store',
        ServerSideEncryption: 'AES256',
      }),
    );
  }

  async get(visibility: FileVisibility, key: string): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket(visibility), Key: key }),
    );
    return Buffer.from(await response.Body!.transformToByteArray());
  }

  async head(visibility: FileVisibility, key: string): Promise<ObjectInfo | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket(visibility), Key: key }),
      );
      return { sizeBytes: response.ContentLength ?? 0, contentType: response.ContentType };
    } catch {
      return null;
    }
  }

  async delete(visibility: FileVisibility, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
  }

  publicUrl(key: string): string {
    return `${this.publicBase}${key}`;
  }

  keyFromPublicUrl(url: string): string | undefined {
    return url.startsWith(this.publicBase) ? url.slice(this.publicBase.length) : undefined;
  }

  async presignUpload(
    visibility: FileVisibility,
    key: string,
    contentType: string,
    expiresSeconds: number,
  ): Promise<PresignedUpload> {
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket(visibility),
        Key: key,
        ContentType: contentType,
        ServerSideEncryption: 'AES256',
      }),
      { expiresIn: expiresSeconds },
    );
    return {
      url,
      method: 'PUT',
      headers: { 'Content-Type': contentType, 'x-amz-server-side-encryption': 'AES256' },
      expiresAt: new Date(Date.now() + expiresSeconds * 1000),
    };
  }

  presignDownload(
    visibility: FileVisibility,
    key: string,
    expiresSeconds: number,
    fileName?: string,
  ): Promise<string> {
    if (visibility === FileVisibility.PUBLIC) return Promise.resolve(this.publicUrl(key));
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket(visibility),
        Key: key,
        ResponseContentDisposition: fileName
          ? `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"`
          : undefined,
      }),
      { expiresIn: expiresSeconds },
    );
  }

  private bucket(visibility: FileVisibility): string {
    return visibility === FileVisibility.PUBLIC
      ? this.options.publicBucket
      : this.options.privateBucket;
  }
}
