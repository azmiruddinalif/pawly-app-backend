import * as Sentry from '@sentry/nestjs';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { type Response } from 'express';
import { type ApiErrorResponse } from '../http/api-response';

const INTERNAL_ERROR_MESSAGE = 'An unexpected error occurred';

interface HttpExceptionBody {
  message?: string | string[];
  error?: string;
  data?: unknown;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const body =
      exception instanceof HttpException
        ? this.fromHttpException(exception)
        : this.fromUnhandledError(exception);

    if (host.getType() === 'ws') {
      host
        .switchToWs()
        .getClient<{ emit: (event: string, payload: unknown) => void }>()
        .emit('exception', body);
      return;
    }
    host.switchToHttp().getResponse<Response>().status(body.statusCode).json(body);
  }

  private fromHttpException(exception: HttpException): ApiErrorResponse {
    const statusCode = exception.getStatus();
    const payload = exception.getResponse();
    const body: HttpExceptionBody = typeof payload === 'string' ? { message: payload } : payload;

    if (statusCode >= 500) {
      this.logger.error(exception.message, exception.stack);
      Sentry.captureException(exception);
    }

    const response: ApiErrorResponse = {
      success: false,
      statusCode,
      error: this.resolveErrorCode(statusCode, body.error),
      message: this.resolveMessage(body.message, exception.message),
    };
    if (body.data !== undefined) {
      response.data = body.data;
    }
    return response;
  }

  private fromUnhandledError(exception: unknown): ApiErrorResponse {
    const error = exception instanceof Error ? exception : new Error(String(exception));
    this.logger.error(error.message, error.stack);
    Sentry.captureException(error);

    // Internal details are logged only; the client never sees driver or stack information.
    return {
      success: false,
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: HttpStatus[HttpStatus.INTERNAL_SERVER_ERROR],
      message: INTERNAL_ERROR_MESSAGE,
    };
  }

  /**
   * Error codes are always machine-readable constants. Framework exceptions carry a
   * human-readable `error` ("Bad Request"), so those are normalized to the status name.
   */
  private resolveErrorCode(statusCode: number, error: string | undefined): string {
    if (error && /^[A-Z][A-Z0-9_]*$/.test(error)) {
      return error;
    }
    return HttpStatus[statusCode] ?? 'ERROR';
  }

  private resolveMessage(message: string | string[] | undefined, fallback: string): string {
    if (Array.isArray(message)) {
      return message.join('; ');
    }
    return message ?? fallback;
  }
}
