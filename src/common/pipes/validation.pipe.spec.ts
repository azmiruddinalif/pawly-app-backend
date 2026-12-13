import { Type } from 'class-transformer';
import { IsEmail, IsString, MinLength, ValidateNested } from 'class-validator';
import { AppException } from '../exceptions/app.exception';
import { createValidationPipe, findNulByte, VALIDATION_FAILED } from './validation.pipe';

class AddressDto {
  @IsString()
  @MinLength(2)
  city!: string;
}

class ProfileDto {
  @IsEmail()
  email!: string;

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;
}

async function validate(payload: unknown): Promise<unknown> {
  return createValidationPipe().transform(payload, { type: 'body', metatype: ProfileDto });
}

describe('createValidationPipe', () => {
  it('reports nested field errors with dotted paths', async () => {
    const error = await validate({ email: 'not-an-email', address: { city: 'X' } }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppException);
    const exception = error as AppException;
    expect(exception.getStatus()).toBe(400);
    expect(exception.errorCode).toBe(VALIDATION_FAILED);
    expect(exception.details).toEqual({
      errors: [
        { field: 'email', messages: ['email must be an email'] },
        { field: 'address.city', messages: ['city must be longer than or equal to 2 characters'] },
      ],
    });
  });

  it('rejects properties that are not declared on the DTO', async () => {
    const error = (await validate({
      email: 'owner@pawly.app',
      address: { city: 'Dhaka' },
      role: 'admin',
    }).catch((caught: unknown) => caught)) as AppException;

    expect(error.details).toEqual({
      errors: [{ field: 'role', messages: ['property role should not exist'] }],
    });
  });

  it('returns a transformed DTO instance for a valid payload', async () => {
    const result = await validate({ email: 'owner@pawly.app', address: { city: 'Dhaka' } });

    expect(result).toBeInstanceOf(ProfileDto);
    expect((result as ProfileDto).address).toBeInstanceOf(AddressDto);
  });
});

describe('NUL byte rejection', () => {
  const pipe = createValidationPipe();

  it('finds NUL bytes in nested strings and keys', () => {
    expect(findNulByte({ a: 'ok', b: { c: 'x\u0000y' } })).toBe('b.c');
    expect(findNulByte({ ['k\u0000']: 1 })).toBe('k\u0000');
    expect(findNulByte(['fine', 'also fine'])).toBeNull();
  });

  it('rejects a query containing a NUL byte with VALIDATION_FAILED', async () => {
    await expect(
      pipe.transform({ placement: '\u0000' }, { type: 'query', metatype: Object, data: undefined }),
    ).rejects.toMatchObject({ response: { error: 'VALIDATION_FAILED' } });
  });

  it('leaves clean values to normal validation', async () => {
    await expect(
      pipe.transform('abc', { type: 'param', metatype: String, data: 'id' }),
    ).resolves.toBe('abc');
  });
});
