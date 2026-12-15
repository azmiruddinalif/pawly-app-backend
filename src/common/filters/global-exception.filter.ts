import * as Sentry from '@sentry/nestjs';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { type Response } from 'express';
import { type ApiErrorResponse } from '../http/api-response';

const INTERNAL_ERROR_MESSAGE = 'An unexpected error occurred';

/** Seconds a client should wait before retrying a 503 caused by database saturation. */
const BUSY_RETRY_AFTER_SECONDS = '2';

/**
 * Prisma codes for a saturated database: no pooled connection free in time (P2024) or a
 * transaction that could not start or ran out of time (P2028). Nothing was committed, so the
 * client can safely retry; that is a 503, not a 500 bug.
 */
const BUSY_PRISMA_CODES = new Set(['P2024', 'P2028']);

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
    const response = host.switchToHttp().getResponse<Response>();
    if (body.error === 'SERVICE_BUSY') response.setHeader('Retry-After', BUSY_RETRY_AFTER_SECONDS);
    response.status(body.statusCode).json(body);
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
    const mapped = this.fromPrismaError(exception) ?? this.fromClientHttpError(exception);
    if (mapped) return mapped;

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
   * Safety net for Prisma errors a service did not translate: a missing row (P2025, e.g. from
   * `findUniqueOrThrow` or a concurrent delete) is a 404 and a unique-constraint race (P2002)
   * is a 409, not a 500. Logged as a warning so the missing explicit check can be added.
   */
  private fromPrismaError(exception: unknown): ApiErrorResponse | null {
    if (!(exception instanceof Prisma.PrismaClientKnownRequestError)) return null;
    if (BUSY_PRISMA_CODES.has(exception.code)) {
      this.logger.warn(`Database busy (${exception.code}): ${exception.message.split('\n').pop()}`);
      return {
        success: false,
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'SERVICE_BUSY',
        message: 'The service is busy. Please try again in a moment.',
      };
    }
    const known: Record<string, [HttpStatus, string, string]> = {
      P2025: [HttpStatus.NOT_FOUND, 'NOT_FOUND', 'The requested resource was not found'],
      P2002: [HttpStatus.CONFLICT, 'CONFLICT', 'The resource already exists'],
    };
    const entry = known[exception.code];
    if (!entry) return null;
    const [statusCode, error, message] = entry;
    this.logger.warn(
      `Untranslated Prisma ${exception.code}: ${exception.message.split('\n').pop()}`,
    );
    return { success: false, statusCode, error, message };
  }

  /**
   * Middleware errors in the `http-errors` style (body-parser: payload too large, unsupported
   * charset, ...) carry a 4xx `status` and `expose: true`; they are client mistakes, not crashes.
   */
  private fromClientHttpError(exception: unknown): ApiErrorResponse | null {
    const candidate = exception as { status?: unknown; expose?: unknown; message?: unknown };
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      candidate.expose !== true ||
      typeof candidate.status !== 'number' ||
      candidate.status < 400 ||
      candidate.status > 499
    )
      return null;
    const statusCode = candidate.status;
    return {
      success: false,
      statusCode,
      error: HttpStatus[statusCode] ?? 'BAD_REQUEST',
      message: typeof candidate.message === 'string' ? candidate.message : 'Bad request',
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
