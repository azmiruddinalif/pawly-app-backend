import { FilePurpose, FileVisibility } from '@prisma/client';

export interface FilePolicy {
  visibility: FileVisibility;
  contentTypes: readonly string[];
  maxMb: number;
  /** Documents are virus-scanned before they become READY. */
  scan: boolean;
}

const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/gif'] as const;
const DOCUMENTS = [...IMAGES, 'application/pdf'] as const;

export const FILE_POLICIES: Record<FilePurpose, FilePolicy> = {
  [FilePurpose.PET_PHOTO]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 5,
    scan: false,
  },
  [FilePurpose.AVATAR]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 5,
    scan: false,
  },
  [FilePurpose.ACTIVITY_PHOTO]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 5,
    scan: false,
  },
  [FilePurpose.PRODUCT_IMAGE]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 5,
    scan: false,
  },
  [FilePurpose.REVIEW_PHOTO]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 5,
    scan: false,
  },
  [FilePurpose.CONTENT_IMAGE]: {
    visibility: FileVisibility.PUBLIC,
    contentTypes: IMAGES,
    maxMb: 8,
    scan: false,
  },
  // Medical, KYC and personal files are never publicly readable.
  [FilePurpose.HEALTH_DOCUMENT]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.PRESCRIPTION]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.CONSULT_ATTACHMENT]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.VET_DOCUMENT]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.SELLER_KYC]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.SUPPORT_ATTACHMENT]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: DOCUMENTS,
    maxMb: 10,
    scan: true,
  },
  [FilePurpose.DATA_EXPORT]: {
    visibility: FileVisibility.PRIVATE,
    contentTypes: ['application/json'],
    maxMb: 200,
    scan: false,
  },
};

/** Purposes clients may upload directly (the rest are produced by the server). */
export const CLIENT_UPLOAD_PURPOSES = Object.values(FilePurpose).filter(
  (purpose) => purpose !== FilePurpose.DATA_EXPORT && purpose !== FilePurpose.PRESCRIPTION,
);

export const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'application/json': 'json',
};

/** Magic-byte sniffing so the declared content type cannot lie about the actual bytes. */
export function sniffContentType(content: Buffer): string | undefined {
  if (content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (
    content.subarray(0, 4).toString('ascii') === 'RIFF' &&
    content.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  if (content.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (
    content.subarray(4, 8).toString('ascii') === 'ftyp' &&
    /hei[cx]|mif1|msf1/.test(content.subarray(8, 12).toString('ascii'))
  )
    return 'image/heic';
  if (content.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return undefined;
}
