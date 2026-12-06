import { HttpStatus } from '@nestjs/common';
import { AppException } from './app.exception';

export const notFound = (code: string, message: string): AppException =>
  new AppException(HttpStatus.NOT_FOUND, code, message);

export const badRequest = (code: string, message: string, details?: unknown): AppException =>
  new AppException(HttpStatus.BAD_REQUEST, code, message, details);

export const conflict = (code: string, message: string, details?: unknown): AppException =>
  new AppException(HttpStatus.CONFLICT, code, message, details);

export const forbidden = (code: string, message: string): AppException =>
  new AppException(HttpStatus.FORBIDDEN, code, message);

export const unavailable = (code: string, message: string): AppException =>
  new AppException(HttpStatus.SERVICE_UNAVAILABLE, code, message);
