import { WorkspaceRole } from '@prisma/client';
import { IsString, Length, Matches } from 'class-validator';
import { Trim } from '../../../common/dto/validation';

export class HouseholdSummaryDto {
  id!: string;
  /** @example "Alex's pets" */
  name!: string;
  role!: WorkspaceRole;
  petCount!: number;
  memberCount!: number;
  /** The household this session acts in */
  isCurrent!: boolean;
}

export class HouseholdMemberDto {
  userId!: string;
  displayName!: string | null;
  username!: string;
  avatarUrl!: string | null;
  role!: WorkspaceRole;
  joinedAt!: Date;
}

export class HouseholdDetailDto extends HouseholdSummaryDto {
  ownerUserId!: string;
  members!: HouseholdMemberDto[];
}

export class RenameHouseholdDto {
  /** @example "The Rahman family" */
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;
}

export class CreateInviteDto {
  /** Email, phone (+880…) or Pawly username of the family member @example "+8801712345678" */
  @Trim()
  @IsString()
  @Length(3, 255)
  contact!: string;
}

export class InviteDto {
  id!: string;
  contact!: string;
  /** Share this code; the invitee enters it in "Join a household". Only shown when created. @example "K7Q2M9XD" */
  code!: string | null;
  expiresAt!: Date;
  acceptedAt!: Date | null;
  createdAt!: Date;
}

export class JoinHouseholdDto {
  /** @example "K7Q2M9XD" */
  @Trim()
  @IsString()
  @Matches(/^[A-Za-z0-9]{8}$/, { message: 'code must be 8 letters or digits' })
  code!: string;
}
