import {
  type ArgumentMetadata,
  HttpStatus,
  ValidationPipe,
  type ValidationError,
} from '@nestjs/common';
import { AppException } from '../exceptions/app.exception';

export const VALIDATION_FAILED = 'VALIDATION_FAILED';

export interface FieldValidationError {
  field: string;
  messages: string[];
}

export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): FieldValidationError[] {
  return errors.flatMap((error) => {
    const field = parentPath ? `${parentPath}.${error.property}` : error.property;
    const own = error.constraints ? [{ field, messages: Object.values(error.constraints) }] : [];
    return [...own, ...flattenValidationErrors(error.children ?? [], field)];
  });
}

/** Path of the first string containing a NUL byte, or null. Postgres cannot store NUL in text. */
export function findNulByte(value: unknown, path = '', depth = 0): string | null {
  if (typeof value === 'string') return value.includes('\u0000') ? path || 'value' : null;
  if (depth > 10 || value === null || typeof value !== 'object') return null;
  for (const [key, item] of Object.entries(value)) {
    if (key.includes('\u0000')) return path ? `${path}.${key}` : key;
    const found = findNulByte(item, path ? `${path}.${key}` : key, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Rejects NUL bytes in any body, query or route value before validation (found by OWASP ZAP). */
class AppValidationPipe extends ValidationPipe {
  override async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    if (metadata.type !== 'custom') {
      const field = findNulByte(value, metadata.type === 'param' ? (metadata.data ?? '') : '');
      if (field) {
        throw new AppException(HttpStatus.BAD_REQUEST, VALIDATION_FAILED, 'Validation failed', {
          errors: [{ field, messages: [`${field} must not contain NUL characters`] }],
        });
      }
    }
    return (await super.transform(value, metadata)) as unknown;
  }
}

export function createValidationPipe(): ValidationPipe {
  return new AppValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) =>
      new AppException(HttpStatus.BAD_REQUEST, VALIDATION_FAILED, 'Validation failed', {
        errors: flattenValidationErrors(errors),
      }),
  });
}
