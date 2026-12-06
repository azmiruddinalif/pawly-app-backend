import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Job, type JobsOptions, Queue, Worker } from 'bullmq';
import { type AppConfigService, NodeEnvironment } from '../../config/environment';

export const JOBS_QUEUE = 'pawly-jobs';

export type JobHandler<T = unknown> = (data: T, job: Job) => Promise<unknown>;

export interface JobSchedule {
  /** Repeat every N milliseconds … */
  everyMs?: number;
  /** … or on a cron pattern (UTC). */
  cron?: string;
}

/**
 * BullMQ on Redis for background and recurring jobs. Modules register named handlers (and optional
 * schedules) in `onModuleInit`; one worker per instance processes them. Scheduled jobs are
 * de-duplicated by BullMQ across instances, so every schedule fires once per tick cluster-wide.
 */
@Injectable()
export class QueueService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(QueueService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private readonly schedules = new Map<string, JobSchedule>();
  private readonly connection: {
    host: string;
    port: number;
    password?: string;
    db: number;
    maxRetriesPerRequest: null;
  };
  private readonly enabled: boolean;
  private queue?: Queue;
  private worker?: Worker;

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.connection = {
      host: config.get('REDIS_HOST', { infer: true }),
      port: config.get('REDIS_PORT', { infer: true }),
      password: config.get('REDIS_PASSWORD', { infer: true }) || undefined,
      db: config.get('REDIS_DB', { infer: true }),
      maxRetriesPerRequest: null,
    };
    this.enabled =
      config.get('NOTIFICATION_SCHEDULER_ENABLED', { infer: true }) &&
      config.get('NODE_ENV', { infer: true }) !== NodeEnvironment.Test;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  register<T>(name: string, handler: JobHandler<T>, schedule?: JobSchedule): void {
    this.handlers.set(name, handler as JobHandler);
    if (schedule) this.schedules.set(name, schedule);
  }

  /** Adds a job. Without a running worker (tests) the handler runs inline instead. */
  async enqueue<T>(name: string, data: T, options: JobsOptions = {}): Promise<void> {
    if (!this.queue) {
      const handler = this.handlers.get(name);
      if (handler && !options.delay) {
        await handler(data, { name, data } as Job);
      }
      return;
    }
    await this.queue.add(name, data, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
      ...options,
    });
  }

  /** Runs a registered handler now (admin "run job" and tests). */
  async runNow(name: string, data: unknown = {}): Promise<unknown> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`Unknown job ${name}`);
    return handler(data, { name, data } as Job);
  }

  async counts(): Promise<Record<string, number>> {
    return this.queue ? this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed') : {};
  }

  jobNames(): { name: string; schedule?: JobSchedule }[] {
    return [...this.handlers.keys()]
      .sort()
      .map((name) => ({ name, schedule: this.schedules.get(name) }));
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.enabled) {
      this.logger.log('Background jobs disabled (jobs run inline)');
      return;
    }
    this.queue = new Queue(JOBS_QUEUE, { connection: this.connection });
    for (const [name, schedule] of this.schedules) {
      await this.queue.upsertJobScheduler(
        name,
        schedule.cron ? { pattern: schedule.cron } : { every: schedule.everyMs! },
        { name, data: {}, opts: { removeOnComplete: 100, removeOnFail: 500 } },
      );
    }
    this.worker = new Worker(
      JOBS_QUEUE,
      async (job) => {
        const handler = this.handlers.get(job.name);
        if (!handler) throw new Error(`No handler registered for job ${job.name}`);
        return handler(job.data, job);
      },
      { connection: this.connection, concurrency: 5 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.error(`Job ${job?.name} (${job?.id}) failed: ${error.message}`),
    );
    this.logger.log(
      `Background jobs started: ${this.schedules.size} schedules, ${this.handlers.size} handlers`,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
