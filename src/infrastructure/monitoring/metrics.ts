import { Injectable, type NestMiddleware, type OnModuleInit } from '@nestjs/common';
import { type NextFunction, type Request, type Response } from 'express';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'pawly_' });

export const httpDuration = new Histogram({
  name: 'pawly_http_request_duration_seconds',
  help: 'HTTP request latency',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5],
  registers: [registry],
});

export const httpErrors = new Counter({
  name: 'pawly_http_errors_total',
  help: 'HTTP responses with status >= 500',
  labelNames: ['method', 'route'] as const,
  registers: [registry],
});

/** Records request rate, latency and error rate per route template (not per raw URL). */
@Injectable()
export class MetricsMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const end = httpDuration.startTimer();
    response.on('finish', () => {
      const route = (request.route as { path?: string } | undefined)?.path ?? 'unmatched';
      const labels = {
        method: request.method,
        route: `${request.baseUrl}${route}`,
        status: String(response.statusCode),
      };
      end(labels);
      if (response.statusCode >= 500)
        httpErrors.inc({ method: labels.method, route: labels.route });
    });
    next();
  }
}

@Injectable()
export class QueueMetrics implements OnModuleInit {
  constructor(private readonly queue: QueueService) {}

  onModuleInit(): void {
    const queue = this.queue;
    new Gauge({
      name: 'pawly_queue_jobs',
      help: 'Background jobs by state',
      labelNames: ['state'] as const,
      registers: [registry],
      async collect() {
        const counts = await queue.counts();
        for (const [state, value] of Object.entries(counts)) this.set({ state }, value);
      },
    });
  }
}

/** Database load, read at scrape time: connections by state and a round-trip ping. */
@Injectable()
export class DatabaseMetrics implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit(): void {
    const prisma = this.prisma;
    new Gauge({
      name: 'pawly_db_connections',
      help: 'Connections to the application database by state (pg_stat_activity)',
      labelNames: ['state'] as const,
      registers: [registry],
      async collect() {
        this.reset();
        const rows = await prisma.$queryRaw<{ state: string | null; count: bigint }[]>`
          SELECT state, count(*) AS count FROM pg_stat_activity
          WHERE datname = current_database() GROUP BY state`;
        for (const row of rows) this.set({ state: row.state ?? 'unknown' }, Number(row.count));
      },
    });
    new Gauge({
      name: 'pawly_db_ping_seconds',
      help: 'Round-trip time of SELECT 1 to the database',
      registers: [registry],
      async collect() {
        const started = process.hrtime.bigint();
        await prisma.$queryRaw`SELECT 1`;
        this.set(Number(process.hrtime.bigint() - started) / 1e9);
      },
    });
  }
}
