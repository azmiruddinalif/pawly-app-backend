import { applyDecorators, type HttpStatus, type Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';

export class ErrorResponseDto {
  @ApiProperty({ example: false })
  success!: false;

  @ApiProperty({ example: 400 })
  statusCode!: number;

  @ApiProperty({ example: 'VALIDATION_FAILED', description: 'Stable machine-readable error code' })
  error!: string;

  @ApiProperty({ example: 'Validation failed' })
  message!: string;

  @ApiPropertyOptional({ description: 'Structured error details, present for some error codes' })
  data?: unknown;
}

interface EnvelopedResponseOptions {
  status: HttpStatus;
  description: string;
  message: string;
  /** `data` is an array of `model`. */
  isArray?: boolean;
}

export function ApiEnvelopedResponse<TModel extends Type<unknown>>(
  model: TModel,
  { status, description, message, isArray = false }: EnvelopedResponseOptions,
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status,
      description,
      schema: {
        type: 'object',
        required: ['success', 'message', 'data'],
        properties: {
          success: { type: 'boolean', example: true },
          message: { type: 'string', example: message },
          data: isArray
            ? { type: 'array', items: { $ref: getSchemaPath(model) } }
            : { $ref: getSchemaPath(model) },
        },
      },
    }),
  );
}

export function ApiErrorResponse(
  status: HttpStatus,
  description: string,
): MethodDecorator & ClassDecorator {
  return ApiResponse({ status, description, type: ErrorResponseDto });
}

/** A success envelope whose `data` is `null` (commands with nothing to return). */
export function ApiEmptyEnvelopedResponse({
  status,
  description,
  message,
}: Omit<EnvelopedResponseOptions, 'isArray'>): MethodDecorator & ClassDecorator {
  return ApiResponse({
    status,
    description,
    schema: {
      type: 'object',
      required: ['success', 'message', 'data'],
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: message },
        data: { type: 'object', nullable: true, example: null },
      },
    },
  });
}
