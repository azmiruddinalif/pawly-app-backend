import { type UserRole } from '@prisma/client';

/** Identity attached to every authenticated request by `JwtAuthGuard`. */
export interface AuthUser {
  userId: string;
  /** Household the session acts in. */
  workspaceId: string;
  sessionId: string;
  roles: UserRole[];
}

export interface AccessTokenPayload {
  sub: string;
  wid: string;
  sid: string;
  roles: UserRole[];
}
