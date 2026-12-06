import { ApiProperty } from '@nestjs/swagger';
import { ClientApp, TicketPriority, TicketStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { FileDto } from '../../files/dto/file.dto';

export class CreateTicketDto {
  @IsEnum(ClientApp)
  app!: ClientApp;

  /** @example "Payments" */
  @Trim()
  @IsString()
  @Length(2, 50)
  category!: string;

  /** @example "Charged twice for my booking" */
  @Trim()
  @IsString()
  @Length(3, 200)
  subject!: string;

  @Trim()
  @IsString()
  @Length(5, 5000)
  body!: string;

  /** Completed uploads (purpose SUPPORT_ATTACHMENT) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];

  /** Related booking/order/payment id or number @example "PB-7K2Q9X" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  reference?: string;
}

export class TicketMessageInputDto {
  @Trim()
  @IsString()
  @Length(1, 5000)
  body!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];
}

export class UpdateTicketDto {
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  /** Staff user to assign (null via empty string unassigns) */
  @IsOptional()
  @IsUUID()
  assigneeUserId?: string;
}

export class TicketQueryDto {
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  /** Only tickets assigned to me */
  @IsOptional()
  @IsString()
  mine?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class TicketMessageDto {
  id!: string;
  authorUserId!: string | null;
  isStaff!: boolean;
  authorName!: string;
  body!: string;
  attachments!: FileDto[];
  createdAt!: Date;
}

export class TicketDto {
  id!: string;
  /** @example "ST-26120715" */
  number!: string;
  @ApiProperty({ enum: ClientApp })
  app!: ClientApp;
  category!: string;
  subject!: string;
  @ApiProperty({ enum: TicketStatus })
  status!: TicketStatus;
  @ApiProperty({ enum: TicketPriority })
  priority!: TicketPriority;
  createdAt!: Date;
  updatedAt!: Date;
  lastMessageAt!: Date | null;
}

export class TicketDetailDto extends TicketDto {
  messages!: TicketMessageDto[];
}

export class AdminTicketDto extends TicketDetailDto {
  userId!: string | null;
  email!: string | null;
  requesterName!: string | null;
  assigneeUserId!: string | null;
}
