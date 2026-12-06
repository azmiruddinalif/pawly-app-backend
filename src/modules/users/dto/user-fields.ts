import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsISO31661Alpha2,
  IsPhoneNumber,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = Transform(({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value,
);
const trimLower = Transform(({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value,
);
const trimUpper = Transform(({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value,
);

export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._]{1,28})[a-z0-9]$/;

export const UsernameField = (): PropertyDecorator =>
  applyDecorators(
    trimLower,
    IsString(),
    Matches(USERNAME_PATTERN, {
      message:
        'username must be 3-30 characters: letters, numbers, dots or underscores, not starting or ending with a dot/underscore',
    }),
  );

/** Normalises Bangladeshi local numbers (01XXXXXXXXX / 8801…) to E.164 and strips separators. */
export function normalizePhone(value: string): string {
  const compact = value.replace(/[\s()-]/g, '');
  if (/^01\d{9}$/.test(compact)) return `+88${compact}`;
  if (/^8801\d{9}$/.test(compact)) return `+${compact}`;
  return compact;
}

const phoneTransform = Transform(({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizePhone(value) : value,
);

export const PhoneField = (): PropertyDecorator =>
  applyDecorators(
    phoneTransform,
    IsPhoneNumber(undefined, {
      message:
        'phone must be a valid international number including country code (e.g. +8801712345678)',
    }),
  );

export const PasswordField = (): PropertyDecorator =>
  applyDecorators(
    IsString(),
    MinLength(8),
    MaxLength(128),
    Matches(/(?=.*[A-Za-z])(?=.*\d)/, {
      message: '$property must contain at least one letter and one number',
    }),
  );

export const CountryField = (): PropertyDecorator =>
  applyDecorators(
    trimUpper,
    IsISO31661Alpha2({ message: 'country must be an ISO 3166-1 alpha-2 code (e.g. BD, US)' }),
  );

export const StateField = (): PropertyDecorator =>
  applyDecorators(trim, IsString(), Length(1, 100));

export const DisplayNameField = (): PropertyDecorator =>
  applyDecorators(trim, IsString(), Length(1, 100));

export const EmailTransform = trimLower;
