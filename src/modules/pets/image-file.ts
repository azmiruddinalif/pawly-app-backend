import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/exceptions/app.exception';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Detects the image type from its magic bytes; the client-declared MIME type is not trusted. */
export function detectImageExtension(content: Buffer): 'jpg' | 'png' | 'webp' {
  if (content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff) {
    return 'jpg';
  }
  if (
    content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    content.subarray(0, 4).toString('latin1') === 'RIFF' &&
    content.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  throw new AppException(
    HttpStatus.BAD_REQUEST,
    'UNSUPPORTED_IMAGE',
    'Image must be a JPEG, PNG or WebP file',
  );
}
