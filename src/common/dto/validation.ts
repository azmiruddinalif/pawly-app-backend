import { Transform } from 'class-transformer';
import { ValidateIf } from 'class-validator';

/**
 * For PATCH bodies: the field may be omitted, but if present it must be valid and not null.
 * (`@IsOptional()` would also accept `null`, which cannot clear a required column.)
 */
export const IfPresent = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value !== undefined);

export const Trim = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
