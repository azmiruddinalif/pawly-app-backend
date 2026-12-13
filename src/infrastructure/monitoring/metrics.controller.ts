import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, Inject, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { type Response } from 'express';
import { Public } from '../../common/auth/public.decorator';
import { forbidden, notFound } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { registry } from './metrics';

/** Constant-time comparison (hashing first makes the lengths equal). */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** Prometheus scrape endpoint: GET /api/metrics with `Authorization: Bearer <METRICS_TOKEN>`. */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller({ path: 'metrics', version: VERSION_NEUTRAL })
export class MetricsController {
  constructor(@Inject(ConfigService) private readonly config: AppConfigService) {}

  @Get()
  async metrics(
    @Headers('authorization') authorization: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const token = this.config.get('METRICS_TOKEN', { infer: true });
    if (!token) throw notFound('NOT_FOUND', 'Not found');
    if (!sameSecret(authorization ?? '', `Bearer ${token}`))
      throw forbidden('FORBIDDEN', 'Invalid metrics token');
    response.setHeader('Content-Type', registry.contentType);
    response.send(await registry.metrics());
  }
}
