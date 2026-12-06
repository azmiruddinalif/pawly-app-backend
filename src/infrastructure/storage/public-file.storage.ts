import { randomUUID } from 'node:crypto';
import { FileVisibility } from '@prisma/client';
import { type FileStorage, type StoredFile } from './file-storage';
import { type ObjectStorage } from './object-storage';

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  pdf: 'application/pdf',
};

export class PublicFileStorage implements FileStorage {
  constructor(private readonly storage: ObjectStorage) {}

  async save(
    folder: string,
    content: Buffer,
    extension: string,
    contentType?: string,
  ): Promise<StoredFile> {
    const key = `${folder}/${randomUUID()}.${extension}`;
    await this.storage.put(
      FileVisibility.PUBLIC,
      key,
      content,
      contentType ?? CONTENT_TYPES[extension] ?? 'application/octet-stream',
    );
    return { key, url: this.storage.publicUrl(key) };
  }

  async deleteByUrl(url: string): Promise<void> {
    const key = this.storage.keyFromPublicUrl(url);
    if (key) await this.storage.delete(FileVisibility.PUBLIC, key);
  }
}
