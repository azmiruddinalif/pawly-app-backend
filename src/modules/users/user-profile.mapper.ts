import { type User } from '@prisma/client';
import { customPermissionsOf } from '../../common/auth/permissions';
import { type UserProfileDto } from './dto/user-profile.dto';

export function toUserProfile(user: User): UserProfileDto {
  const missingProfileFields: string[] = [];
  if (!user.displayName) missingProfileFields.push('displayName');
  if (!user.phone) missingProfileFields.push('phone');
  if (!user.country) missingProfileFields.push('country');
  if (!user.state) missingProfileFields.push('state');

  return {
    id: user.id,
    email: user.email,
    username: user.username,
    phone: user.phone,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    language: user.language,
    roles: user.roles,
    permissions: customPermissionsOf(user.permissions),
    country: user.country,
    state: user.state,
    city: user.city,
    area: user.area,
    latitude: user.latitude,
    longitude: user.longitude,
    timezone: user.timezone,
    emailVerified: user.emailVerifiedAt !== null,
    phoneVerified: user.phoneVerifiedAt !== null,
    hasPassword: user.passwordHash !== null,
    googleLinked: user.googleId !== null,
    appleLinked: user.appleId !== null,
    veterinaryLocationComplete: Boolean(user.country && user.state),
    missingProfileFields,
    deletionRequestedAt: user.deletionRequestedAt,
    createdAt: user.createdAt,
  };
}
