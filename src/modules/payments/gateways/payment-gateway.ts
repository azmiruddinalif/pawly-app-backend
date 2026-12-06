import { type Payment, type PaymentProvider } from '@prisma/client';

export interface CheckoutInput {
  payment: Payment;
  /** Shown on the provider page @example "Pawly booking PB-7K2Q" */
  description: string;
  customer: { name: string; phone: string | null; email: string | null };
  /** Our callback URL the provider redirects/posts to. */
  callbackUrl: string;
}

export interface CheckoutResult {
  providerRef: string | null;
  checkoutUrl: string;
}

export type GatewayStatus = 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'PENDING';

export interface VerifyResult {
  status: GatewayStatus;
  providerTrxId?: string | null;
  /** Amount the provider says was paid (minor units), used to reject tampered amounts. */
  paidMinor?: number | null;
  reason?: string | null;
  raw: Record<string, unknown>;
}

export interface RefundResult {
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
  providerRef?: string | null;
  reason?: string | null;
  raw: Record<string, unknown>;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  /** False when credentials are missing; the provider is hidden from clients. */
  isConfigured(): boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  /** Confirms the payment with the provider (server-to-server); never trust callback params alone. */
  verify(payment: Payment, params: Record<string, string>): Promise<VerifyResult>;
  refund(
    payment: Payment,
    amountMinor: number,
    refundId: string,
    reason: string,
  ): Promise<RefundResult>;
}

export const PAYMENT_GATEWAYS = Symbol('PAYMENT_GATEWAYS');

export const toMajor = (minor: number): string => (minor / 100).toFixed(2);
export const toMinor = (major: string | number): number => Math.round(Number(major) * 100);

export class GatewayError extends Error {
  constructor(
    readonly provider: PaymentProvider,
    message: string,
    readonly details?: unknown,
  ) {
    super(`${provider}: ${message}`);
  }
}

/** fetch with a timeout and JSON parsing; providers sometimes answer slowly. */
export async function fetchJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<{ status: number; body: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 30_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 2000) };
    }
    return { status: response.status, body: body as T };
  } finally {
    clearTimeout(timer);
  }
}
