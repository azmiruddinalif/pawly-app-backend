import { type UserRole } from '@prisma/client';

/** Identity attached to every authenticated request by `JwtAuthGuard`. */
export interface AuthUser {
  userId: string;
  /** Household the session acts in. */
  workspaceId: string;
  sessionId: string;
  roles: UserRole[];
  /** The session passed two-step verification within the last 12 hours (admin routes need it). */
  mfa?: boolean;
}

export interface AccessTokenPayload {
  sub: string;
  wid: string;
  sid: string;
  roles: UserRole[];
  /** Present and true when the session passed two-step verification (see TokenService). */
  mfa?: boolean;
}

/** How long one two-step verification lasts: then admins enter a code again. */
export const MFA_SESSION_MAX_MS = 12 * 60 * 60 * 1000;

export function isMfaFresh(verifiedAt: Date | null | undefined, now = Date.now()): boolean {
  return !!verifiedAt && now - verifiedAt.getTime() < MFA_SESSION_MAX_MS;
}
