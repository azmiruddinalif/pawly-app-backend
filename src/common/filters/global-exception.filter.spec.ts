import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppException } from '../exceptions/app.exception';
import { GlobalExceptionFilter } from './global-exception.filter';

function createHost(): { host: ArgumentsHost; status: jest.Mock; json: jest.Mock } {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({ getResponse: () => ({ status }) }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

describe('GlobalExceptionFilter', () => {
  const filter = new GlobalExceptionFilter();

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('serializes an AppException with its error code and details', () => {
    const { host, status, json } = createHost();
    const details = { requiredFields: ['country', 'state'], profileCompletionRequired: true };

    filter.catch(
      new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'VETERINARY_LOCATION_REQUIRED',
        'Please provide your country and state to access veterinary services.',
        details,
      ),
      host,
    );

    expect(status).toHaveBeenCalledWith(422);
    expect(json).toHaveBeenCalledWith({
      success: false,
      statusCode: 422,
      error: 'VETERINARY_LOCATION_REQUIRED',
      message: 'Please provide your country and state to access veterinary services.',
      data: details,
    });
  });

  it('normalizes framework exceptions to status-name error codes', () => {
    const { host, json } = createHost();

    filter.catch(new NotFoundException('Pet not found'), host);

    expect(json).toHaveBeenCalledWith({
      success: false,
      statusCode: 404,
      error: 'NOT_FOUND',
      message: 'Pet not found',
    });
  });

  it('joins array messages produced by built-in pipes', () => {
    const { host, json } = createHost();

    filter.catch(new BadRequestException(['first problem', 'second problem']), host);

    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'BAD_REQUEST', message: 'first problem; second problem' }),
    );
  });

  it('hides internal error details from the client', () => {
    const { host, status, json } = createHost();

    filter.catch(new Error('connect ECONNREFUSED 10.0.0.5:5432'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      success: false,
      statusCode: 500,
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
  });

  const prismaError = (code: string): Prisma.PrismaClientKnownRequestError =>
    new Prisma.PrismaClientKnownRequestError('Prisma failure\nNo record was found', {
      code,
      clientVersion: 'test',
    });

  it('maps a missing-row Prisma error (P2025) to 404', () => {
    const { host, status, json } = createHost();
    filter.catch(prismaError('P2025'), host);
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404, error: 'NOT_FOUND' }),
    );
  });

  it('maps a unique-constraint race (P2002) to 409', () => {
    const { host, status, json } = createHost();
    filter.catch(prismaError('P2002'), host);
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 409, error: 'CONFLICT' }),
    );
  });

  it('keeps other Prisma errors as an opaque 500', () => {
    const { host, status, json } = createHost();
    filter.catch(prismaError('P1001'), host);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ error: 'INTERNAL_SERVER_ERROR' }));
  });

  it('returns body-parser client errors (payload too large) with their 4xx status', () => {
    const { host, status, json } = createHost();
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      expose: true,
      type: 'entity.too.large',
    });
    filter.catch(tooLarge, host);
    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({
      success: false,
      statusCode: 413,
      error: 'PAYLOAD_TOO_LARGE',
      message: 'request entity too large',
    });
  });

  it('does not trust a 4xx status on errors that are not marked safe to expose', () => {
    const { host, status } = createHost();
    filter.catch(Object.assign(new Error('internal'), { status: 404 }), host);
    expect(status).toHaveBeenCalledWith(500);
  });
});
