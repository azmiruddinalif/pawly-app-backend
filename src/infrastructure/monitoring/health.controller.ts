import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Controller,
  Get,
  HttpStatus,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthCheckService, type HealthCheckResult } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/auth/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { AppException } from '../../common/exceptions/app.exception';
import { ApiEnvelopedResponse, ApiErrorResponse } from '../../common/swagger/api-responses';
import { DependencyHealthIndicator } from './dependency.health';
import { LivenessDto, ReadinessDto } from './health.dto';

/** Identifies the running build; read once at start-up. */
const BUILD = {
  version: process.env.npm_package_version ?? readPackageVersion(),
  commit: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null,
};

function readPackageVersion(): string {
  try {
    return (
      JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }
    ).version;
  } catch {
    return 'unknown';
  }
}

@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly dependencies: DependencyHealthIndicator,
  ) {}

  @Get('live')
  @ResponseMessage('Service is alive')
  @ApiOperation({
    summary: 'Liveness probe',
    description: 'Reports that the process is running. Does not check external dependencies.',
  })
  @ApiEnvelopedResponse(LivenessDto, {
    status: HttpStatus.OK,
    description: 'Process is running',
    message: 'Service is alive',
  })
  liveness(): LivenessDto {
    return { status: 'ok', version: BUILD.version, commit: BUILD.commit };
  }

  @Get('ready')
  @ResponseMessage('Service is ready')
  @ApiOperation({
    summary: 'Readiness probe',
    description: 'Verifies connectivity to PostgreSQL and Redis.',
  })
  @ApiEnvelopedResponse(ReadinessDto, {
    status: HttpStatus.OK,
    description: 'All dependencies are reachable',
    message: 'Service is ready',
  })
  @ApiErrorResponse(
    HttpStatus.SERVICE_UNAVAILABLE,
    'One or more dependencies are unavailable; `data` contains the per-dependency report',
  )
  async readiness(): Promise<HealthCheckResult> {
    try {
      return await this.health.check([
        () => this.dependencies.checkDatabase(),
        () => this.dependencies.checkRedis(),
      ]);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw new AppException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'SERVICE_UNAVAILABLE',
          'One or more dependencies are unavailable',
          error.getResponse(),
        );
      }
      throw error;
    }
  }
}
