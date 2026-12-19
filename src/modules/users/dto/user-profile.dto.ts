import { Language, UserRole } from '@prisma/client';

export class UserProfileDto {
  /** @example "3f1c2b9e-6a2d-4c11-9a51-2d0f6a8c7e10" */
  id!: string;
  /** Null for phone-only accounts @example "owner@example.com" */
  email!: string | null;
  /** @example "bruno_parent" */
  username!: string;
  /** E.164 phone number @example "+8801712345678" */
  phone!: string | null;
  /** @example "Alex" */
  displayName!: string | null;
  avatarUrl!: string | null;
  /** App language */
  language!: Language;
  roles!: UserRole[];
  /** ISO 3166-1 alpha-2 @example "BD" */
  country!: string | null;
  /** @example "Dhaka" */
  state!: string | null;
  /** @example "Dhaka" */
  city!: string | null;
  /** @example "Dhanmondi" */
  area!: string | null;
  latitude!: number | null;
  longitude!: number | null;
  /** IANA timezone used for routines and daily views @example "Asia/Dhaka" */
  timezone!: string;
  emailVerified!: boolean;
  phoneVerified!: boolean;
  /** False for accounts that sign in only with OTP, Google or Apple */
  hasPassword!: boolean;
  googleLinked!: boolean;
  appleLinked!: boolean;
  /** Country and state are set; required before using veterinary services */
  veterinaryLocationComplete!: boolean;
  /** Profile fields still to fill in (e.g. after social or phone sign-up) @example ["displayName"] */
  missingProfileFields!: string[];
  /** Set while an account deletion request is pending (cancelled by signing in again) */
  deletionRequestedAt!: Date | null;
  /** Staff only: admin permissions a Super admin ticked; null = the role defaults @example null */
  permissions!: string[] | null;
  createdAt!: Date;
}
