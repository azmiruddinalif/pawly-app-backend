import { HttpException, type HttpStatus } from '@nestjs/common';

/**
 * Base exception for business errors that the client is expected to handle programmatically.
 * `errorCode` is a stable machine-readable identifier (e.g. `VETERINARY_LOCATION_REQUIRED`);
 * `details` is serialized as the `data` field of the error response.
 */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly errorCode: string,
    message: string,
    readonly details?: unknown,
  ) {
    super({ error: errorCode, message, data: details }, status);
  }
}
