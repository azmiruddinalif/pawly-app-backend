import { ApiProperty } from '@nestjs/swagger';

const DEPENDENCY_STATUS_EXAMPLE = { database: { status: 'up' }, redis: { status: 'up' } };

export class LivenessDto {
  @ApiProperty({ example: 'ok' })
  status!: 'ok';
}

export class ReadinessDto {
  @ApiProperty({ enum: ['ok', 'error', 'shutting_down'], example: 'ok' })
  status!: string;

  @ApiProperty({ type: 'object', additionalProperties: true, example: DEPENDENCY_STATUS_EXAMPLE })
  info!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true, example: {} })
  error!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true, example: DEPENDENCY_STATUS_EXAMPLE })
  details!: Record<string, unknown>;
}
