import { ApiProperty } from '@nestjs/swagger';

const DEPENDENCY_STATUS_EXAMPLE = { database: { status: 'up' }, redis: { status: 'up' } };

export class LivenessDto {
  @ApiProperty({ example: 'ok' })
  status!: 'ok';

  /** package.json version of the running build */
  @ApiProperty({ example: '0.1.0' })
  version!: string;

  /** Git commit of the running build (RENDER_GIT_COMMIT or GIT_COMMIT), for deploy checks */
  @ApiProperty({ type: String, nullable: true, example: '4f1c2ab' })
  commit!: string | null;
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
