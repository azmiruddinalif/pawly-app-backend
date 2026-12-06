import { registerDecorator, type ValidationOptions } from 'class-validator';
import { isValidLocalDate, isValidTimezone } from './local-date';

export function IsIanaTimezone(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isIanaTimezone',
      target: target.constructor,
      propertyName: propertyName as string,
      options: { message: '$property must be a valid IANA timezone (e.g. Asia/Dhaka)', ...options },
      validator: {
        validate: (value: unknown) => typeof value === 'string' && isValidTimezone(value),
      },
    });
}

export function IsLocalDate(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isLocalDate',
      target: target.constructor,
      propertyName: propertyName as string,
      options: { message: '$property must be a date in YYYY-MM-DD format', ...options },
      validator: {
        validate: (value: unknown) => typeof value === 'string' && isValidLocalDate(value),
      },
    });
}
