import { type ExecutionContext } from '@nestjs/common';
import { type UserRole } from '@prisma/client';
import { type AuthUser } from '../common/auth/auth-user';

export interface HttpContextOptions {
  /** Metadata set on the route handler, e.g. `{ [ROLES_KEY]: ['VET'] }`. */
  metadata?: Record<string, unknown>;
  user?: Partial<AuthUser> & { roles?: UserRole[] };
  headers?: Record<string, string>;
  path?: string;
  type?: 'http' | 'ws' | 'rpc';
}

/** Builds an ExecutionContext for guard and interceptor tests. */
export function httpContext(options: HttpContextOptions = {}): ExecutionContext & {
  request: Record<string, unknown>;
} {
  const handler = (): void => undefined;
  class Controller {}
  for (const [key, value] of Object.entries(options.metadata ?? {})) {
    Reflect.defineMetadata(key, value, handler);
  }
  const request: Record<string, unknown> = {
    headers: options.headers ?? {},
    path: options.path ?? '/api/v1/test',
    user: options.user
      ? {
          userId: 'user-1',
          workspaceId: 'ws-1',
          sessionId: 'session-1',
          roles: [],
          ...options.user,
        }
      : undefined,
  };
  return {
    request,
    getType: () => options.type ?? 'http',
    getHandler: () => handler,
    getClass: () => Controller,
    getArgs: () => [request],
    getArgByIndex: (index: number) => [request][index],
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    switchToRpc: () => {
      throw new Error('not rpc');
    },
    switchToWs: () => {
      throw new Error('not ws');
    },
  } as unknown as ExecutionContext & { request: Record<string, unknown> };
}
