import { UserRole } from '@prisma/client';

/** Fine-grained admin permissions. SUPER_ADMIN implicitly has every permission. */
export const PERMISSIONS = [
  'users:read',
  'users:write',
  'vets:read',
  'vets:review',
  'clinics:read',
  'clinics:review',
  'sellers:read',
  'sellers:review',
  'catalog:write',
  'orders:read',
  'orders:write',
  'bookings:read',
  'bookings:write',
  'payments:read',
  'payments:refund',
  'payouts:manage',
  'subscriptions:manage',
  'promotions:manage',
  'content:write',
  'reviews:moderate',
  'support:handle',
  'settings:write',
  'analytics:read',
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ADMIN_ROLES: readonly UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.OPS,
  UserRole.SUPPORT,
  UserRole.FINANCE,
  UserRole.CONTENT,
];

const ROLE_PERMISSIONS: Partial<Record<UserRole, readonly Permission[]>> = {
  [UserRole.SUPER_ADMIN]: PERMISSIONS,
  [UserRole.OPS]: [
    'users:read',
    'users:write',
    'vets:read',
    'vets:review',
    'clinics:read',
    'clinics:review',
    'sellers:read',
    'sellers:review',
    'catalog:write',
    'orders:read',
    'orders:write',
    'bookings:read',
    'bookings:write',
    'reviews:moderate',
    'analytics:read',
    'settings:write',
  ],
  [UserRole.SUPPORT]: [
    'users:read',
    'vets:read',
    'clinics:read',
    'sellers:read',
    'orders:read',
    'bookings:read',
    'payments:read',
    'support:handle',
    'reviews:moderate',
  ],
  [UserRole.FINANCE]: [
    'payments:read',
    'payments:refund',
    'payouts:manage',
    'subscriptions:manage',
    'promotions:manage',
    'orders:read',
    'bookings:read',
    'analytics:read',
  ],
  [UserRole.CONTENT]: ['content:write', 'catalog:write', 'reviews:moderate', 'analytics:read'],
};

export function permissionsOf(roles: readonly UserRole[]): Set<Permission> {
  return new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role] ?? []));
}

export function isAdmin(roles: readonly UserRole[]): boolean {
  return roles.some((role) => ADMIN_ROLES.includes(role));
}

/** The permissions a role gives by default (what the admin panel ticks when nothing is custom). */
export function defaultPermissionsOf(roles: readonly UserRole[]): Permission[] {
  const granted = permissionsOf(roles);
  return PERMISSIONS.filter((permission) => granted.has(permission));
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * What a person may do: a Super admin always has everything; other staff have the permissions a
 * Super admin ticked for them, or else their role defaults. Unknown stored values are ignored.
 */
export function effectivePermissions(
  roles: readonly UserRole[],
  custom?: readonly string[] | null,
): Set<Permission> {
  if (roles.includes(UserRole.SUPER_ADMIN)) return new Set(PERMISSIONS);
  if (custom?.length && isAdmin(roles)) return new Set(custom.filter(isPermission));
  return permissionsOf(roles);
}

/** The stored custom permissions as the API shows them: null when the role defaults apply. */
export function customPermissionsOf(
  stored: readonly string[] | null | undefined,
): Permission[] | null {
  const valid = (stored ?? []).filter(isPermission);
  return valid.length ? PERMISSIONS.filter((permission) => valid.includes(permission)) : null;
}
