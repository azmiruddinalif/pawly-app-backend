export const FILE_STORAGE = Symbol('FILE_STORAGE');

export interface StoredFile {
  key: string;
  url: string;
}

/** Simple public-file API used for images uploaded through the API (pet photos, avatars). */
export interface FileStorage {
  save(
    folder: string,
    content: Buffer,
    extension: string,
    contentType?: string,
  ): Promise<StoredFile>;
  /** Deletes a file previously returned by `save`; unknown URLs are ignored. */
  deleteByUrl(url: string): Promise<void>;
}
