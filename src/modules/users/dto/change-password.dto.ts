import { IsOptional, IsString } from 'class-validator';
import { PasswordField } from './user-fields';

export class ChangePasswordDto {
  /** Required when the account already has a password; omit for Google-only accounts setting one */
  @IsOptional()
  @IsString()
  currentPassword?: string;

  /** At least 8 characters with a letter and a number @example "N3w-secret-pass" */
  @PasswordField()
  newPassword!: string;

  /** @example "N3w-secret-pass" */
  @IsString()
  confirmPassword!: string;
}
