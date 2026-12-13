import { type Payment, PaymentProvider, PaymentPurpose, PaymentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { type AppConfigService } from '../../src/config/environment';

/**
 * Sandbox suites call the real provider sandboxes with the app's own gateway and courier code.
 * Each provider runs only when its credentials are set AND point at a sandbox, so production keys
 * can never be exercised by accident; otherwise the suite is skipped with the reason.
 */
export function sandboxGate(
  name: string,
  required: string[],
  isSandbox: () => boolean,
): { run: boolean; reason: string } {
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) return { run: false, reason: `${name}: set ${missing.join(', ')}` };
  if (!isSandbox()) return { run: false, reason: `${name}: credentials do not point at a sandbox` };
  return { run: true, reason: '' };
}

export function describeIf(
  gate: { run: boolean; reason: string },
  title: string,
  fn: () => void,
): void {
  if (gate.run) {
    describe(title, fn);
  } else {
    describe.skip(`${title} (skipped: ${gate.reason})`, fn);
  }
}

/** ConfigService stand-in reading process.env (couriers take the config service). */
export function envConfig(): AppConfigService {
  return { get: (key: string) => process.env[key] } as unknown as AppConfigService;
}

/** A payment row as the gateways see it; nothing is written to a database. */
export function samplePayment(provider: PaymentProvider, amountMinor = 10_000): Payment {
  const now = new Date();
  return {
    id: randomUUID(),
    userId: randomUUID(),
    purpose: PaymentPurpose.BOOKING,
    referenceId: randomUUID(),
    provider,
    status: PaymentStatus.PENDING,
    amountMinor,
    currency: 'BDT',
    providerRef: null,
    providerTrxId: null,
    idempotencyKey: `sandbox:${randomUUID()}`,
    description: 'Pawly sandbox test',
    failureReason: null,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
  } as unknown as Payment;
}

export const CALLBACK_BASE = process.env.SANDBOX_CALLBACK_BASE ?? 'https://staging.pawly.test';

export const customer = {
  name: 'Pawly Sandbox',
  phone: '01700000000',
  email: 'sandbox@pawly.test',
};

export { PaymentProvider };
