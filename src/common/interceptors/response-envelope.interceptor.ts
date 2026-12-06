import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import { ResponseMessage } from '../decorators/response-message.decorator';
import { type ApiSuccessResponse } from '../http/api-response';

const DEFAULT_SUCCESS_MESSAGE = 'Request completed successfully';

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<unknown>,
  ): Observable<ApiSuccessResponse<unknown>> {
    const message =
      this.reflector.getAllAndOverride(ResponseMessage, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULT_SUCCESS_MESSAGE;

    // Files (PDFs, exports) are streamed as-is, never wrapped.
    return next
      .handle()
      .pipe(
        map((data) =>
          data instanceof StreamableFile
            ? (data as unknown as ApiSuccessResponse<unknown>)
            : { success: true, message, data: data ?? null },
        ),
      );
  }
}
