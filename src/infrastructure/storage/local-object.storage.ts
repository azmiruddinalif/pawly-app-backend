import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { FileVisibility } from '@prisma/client';
import { type ObjectInfo, type ObjectStorage, type PresignedUpload } from './object-storage';
import { type UrlSigner } from './url-signer';

export const UPLOADS_URL_PREFIX = '/uploads';
export const LOCAL_FILES_ROUTE = 'api/v1/files/local';

/**
 * Filesystem storage for local development and single-instance deployments. PUBLIC files are
 * served statically under /uploads; PRIVATE files live in a separate, never-served directory and
 * are reached through signed, expiring URLs handled by the files controller.
 */
export class LocalObjectStorage implements ObjectStorage {
  private readonly roots: Record<FileVisibility, string>;
  private readonly baseUrl: string;
  private readonly publicPrefix: string;

  constructor(
    publicDir: string,
    privateDir: string,
    baseUrl: string,
    private readonly signer: UrlSigner,
  ) {
    this.roots = { PUBLIC: resolve(publicDir), PRIVATE: resolve(privateDir) };
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.publicPrefix = `${this.baseUrl}${UPLOADS_URL_PREFIX}/`;
  }

  async put(visibility: FileVisibility, key: string, body: Buffer): Promise<void> {
    const path = this.pathFor(visibility, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  get(visibility: FileVisibility, key: string): Promise<Buffer> {
    return readFile(this.pathFor(visibility, key));
  }

  async head(visibility: FileVisibility, key: string): Promise<ObjectInfo | null> {
    try {
      const info = await stat(this.pathFor(visibility, key));
      return { sizeBytes: info.size };
    } catch {
      return null;
    }
  }

  async delete(visibility: FileVisibility, key: string): Promise<void> {
    try {
      await unlink(this.pathFor(visibility, key));
    } catch {
      // Already gone.
    }
  }

  publicUrl(key: string): string {
    return `${this.publicPrefix}${key}`;
  }

  keyFromPublicUrl(url: string): string | undefined {
    return url.startsWith(this.publicPrefix) ? url.slice(this.publicPrefix.length) : undefined;
  }

  presignUpload(
    visibility: FileVisibility,
    key: string,
    contentType: string,
    expiresSeconds: number,
  ): Promise<PresignedUpload> {
    const token = this.signer.sign(
      { op: 'put', v: visibility, key, ct: contentType },
      expiresSeconds,
    );
    return Promise.resolve({
      url: `${this.baseUrl}/${LOCAL_FILES_ROUTE}/${token}`,
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      expiresAt: new Date(Date.now() + expiresSeconds * 1000),
    });
  }

  presignDownload(
    visibility: FileVisibility,
    key: string,
    expiresSeconds: number,
    fileName?: string,
  ): Promise<string> {
    if (visibility === FileVisibility.PUBLIC) return Promise.resolve(this.publicUrl(key));
    const token = this.signer.sign({ op: 'get', v: visibility, key, fn: fileName }, expiresSeconds);
    return Promise.resolve(`${this.baseUrl}/${LOCAL_FILES_ROUTE}/${token}`);
  }

  private pathFor(visibility: FileVisibility, key: string): string {
    const root = this.roots[visibility];
    const path = normalize(join(root, key));
    if (!path.startsWith(root + sep)) {
      throw new Error('Storage key escapes the storage directory');
    }
    return path;
  }
}
