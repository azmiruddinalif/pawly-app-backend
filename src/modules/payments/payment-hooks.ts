import { Injectable } from '@nestjs/common';
import { type Payment, type PaymentPurpose, type Prisma, type Refund } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

/**
 * What a payment is for (booking, order, subscription) decides what happens when it settles.
 * Each owning module registers a handler at startup, so the payments module never imports them.
 */
export interface PaymentPurposeHandler {
  /** Human label for receipts and notifications @example "Consultation with Dr. Nusrat" */
  describe(payment: Payment): Promise<string>;
  /** Runs inside the settlement transaction: confirm the entity and post the capture to the ledger. */
  onSucceeded(payment: Payment, tx: Tx): Promise<void>;
  /** Payment failed, was canceled or expired: release holds/reservations. */
  onFailed(payment: Payment): Promise<void>;
  /** Optional follow-up after a refund succeeded (e.g. cancel an order). */
  onRefunded?(payment: Payment, refund: Refund, tx: Tx): Promise<void>;
}

@Injectable()
export class PaymentHooks {
  private readonly handlers = new Map<PaymentPurpose, PaymentPurposeHandler>();

  register(purpose: PaymentPurpose, handler: PaymentPurposeHandler): void {
    this.handlers.set(purpose, handler);
  }

  get(purpose: PaymentPurpose): PaymentPurposeHandler | undefined {
    return this.handlers.get(purpose);
  }
}

/** Ledger idempotency key of a payment's capture posting (refunds reverse it). */
export const captureKey = (paymentId: string): string => `payment:${paymentId}:capture`;
