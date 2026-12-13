import { type ModuleMetadata, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { PaymentProvider } from '@prisma/client';
import { type AppConfigService } from '../config/environment';
import { PrismaService } from '../database/prisma/prisma.service';
import { REDIS_CLIENT } from '../infrastructure/cache/redis.module';
import { MAIL_SENDER, type MailSender } from '../infrastructure/mail/mail-sender';
import { SMS_SENDER } from '../infrastructure/messaging/messaging.tokens';
import { type SmsSender } from '../infrastructure/messaging/sms-sender';
import { PUSH_SENDER, type PushSender } from '../infrastructure/push/push-sender';
import { FILE_STORAGE, type FileStorage } from '../infrastructure/storage/file-storage';
import { OBJECT_STORAGE, type ObjectStorage } from '../infrastructure/storage/object-storage';
import { type PaymentGateway } from '../modules/payments/gateways/payment-gateway';
import { mockPrisma, type PrismaMock } from './prisma-mock';

type Mocked<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? jest.Mock : T[K] };

export function mockSms(): Mocked<SmsSender> {
  return {
    send: jest.fn().mockResolvedValue({ accepted: true, providerRef: 'sms-1' }),
  } as Mocked<SmsSender>;
}

export function mockMail(): Mocked<MailSender> {
  return { send: jest.fn().mockResolvedValue(undefined) };
}

export function mockPush(): Mocked<PushSender> {
  return {
    send: jest.fn().mockResolvedValue({ delivered: 1, invalidTokens: [] }),
  } as Mocked<PushSender>;
}

export function mockFileStorage(): Mocked<FileStorage> {
  return {
    save: jest.fn().mockResolvedValue({ url: 'http://files.test/image.jpg', key: 'image.jpg' }),
    deleteByUrl: jest.fn().mockResolvedValue(undefined),
  };
}

export function mockObjectStorage(): Mocked<ObjectStorage> {
  return {
    put: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(Buffer.from('')),
    head: jest.fn().mockResolvedValue(null),
    delete: jest.fn().mockResolvedValue(undefined),
    publicUrl: jest.fn((key: string) => `http://files.test/${key}`),
    keyFromPublicUrl: jest.fn((url: string) => url.split('/').pop()),
  } as unknown as Mocked<ObjectStorage>;
}

/** A payment gateway that succeeds by default; override `verify` / `refund` per test. */
export function mockGateway(
  provider: PaymentProvider = PaymentProvider.MOCK,
): Mocked<PaymentGateway> {
  return {
    provider,
    isConfigured: jest.fn().mockReturnValue(true),
    createCheckout: jest
      .fn()
      .mockResolvedValue({ providerRef: 'ref-1', checkoutUrl: 'http://pay.test/checkout' }),
    verify: jest.fn().mockResolvedValue({ status: 'SUCCEEDED', providerTrxId: 'TRX1', raw: {} }),
    refund: jest.fn().mockResolvedValue({ status: 'SUCCEEDED', providerRef: 'refund-1', raw: {} }),
  };
}

export function mockRedis(): Record<string, jest.Mock> {
  const store = new Map<string, string>();
  return {
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    del: jest.fn((key: string) => Promise.resolve(store.delete(key) ? 1 : 0)),
    incr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(60),
  };
}

/** ConfigService double backed by a plain object (`config.get('TRIAL_DAYS')`). */
export function mockConfig(values: Record<string, unknown> = {}): AppConfigService {
  return { get: jest.fn((key: string) => values[key]) } as unknown as AppConfigService;
}

export interface UnitModule {
  module: TestingModule;
  prisma: PrismaMock;
  get<T>(token: unknown): T;
}

/**
 * Nest testing module for a unit under test: Prisma, Redis, config and every outbound provider
 * (SMS, mail, push, storage) are doubles. Pass extra providers or overrides in `providers`.
 */
export async function buildModule(
  metadata: ModuleMetadata & { config?: Record<string, unknown> },
): Promise<UnitModule> {
  const prisma = mockPrisma();
  const defaults: Provider[] = [
    { provide: PrismaService, useValue: prisma },
    { provide: REDIS_CLIENT, useValue: mockRedis() },
    { provide: ConfigService, useValue: mockConfig(metadata.config) },
    { provide: SMS_SENDER, useValue: mockSms() },
    { provide: MAIL_SENDER, useValue: mockMail() },
    { provide: PUSH_SENDER, useValue: mockPush() },
    { provide: FILE_STORAGE, useValue: mockFileStorage() },
    { provide: OBJECT_STORAGE, useValue: mockObjectStorage() },
  ];
  const module = await Test.createTestingModule({
    imports: metadata.imports,
    controllers: metadata.controllers,
    providers: [...defaults, ...(metadata.providers ?? [])],
  }).compile();
  return { module, prisma, get: <T>(token: unknown) => module.get<T>(token as never) };
}
