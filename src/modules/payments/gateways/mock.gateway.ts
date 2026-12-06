import { type Payment, PaymentProvider } from '@prisma/client';
import {
  type CheckoutInput,
  type CheckoutResult,
  type PaymentGateway,
  type RefundResult,
  type VerifyResult,
} from './payment-gateway';

/**
 * Sandbox gateway for development, staging and automated tests. The checkout page lets the tester
 * choose success, failure or cancel. Disabled in production (PAYMENT_MOCK_ENABLED=false).
 */
export class MockGateway implements PaymentGateway {
  readonly provider = PaymentProvider.MOCK;

  constructor(
    private readonly enabled: boolean,
    private readonly publicBaseUrl: string,
  ) {}

  isConfigured(): boolean {
    return this.enabled;
  }

  createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    return Promise.resolve({
      providerRef: `mock_${input.payment.id}`,
      checkoutUrl: `${this.publicBaseUrl}/api/v1/payments/mock/${input.payment.id}`,
    });
  }

  verify(payment: Payment, params: Record<string, string>): Promise<VerifyResult> {
    return Promise.resolve(this.outcome(payment, params));
  }

  private outcome(payment: Payment, params: Record<string, string>): VerifyResult {
    const outcome = params.outcome;
    if (outcome === 'success') {
      return {
        status: 'SUCCEEDED',
        providerTrxId: `MOCKTRX${payment.id.slice(0, 8).toUpperCase()}`,
        paidMinor: payment.amountMinor,
        raw: params,
      };
    }
    if (outcome === 'fail')
      return { status: 'FAILED', reason: 'Declined in the mock checkout', raw: params };
    if (outcome === 'cancel')
      return { status: 'CANCELED', reason: 'Canceled in the mock checkout', raw: params };
    return { status: 'PENDING', raw: params };
  }

  refund(_payment: Payment, amountMinor: number, refundId: string): Promise<RefundResult> {
    return Promise.resolve({
      status: 'SUCCEEDED',
      providerRef: `mock_refund_${refundId}`,
      raw: { amountMinor },
    });
  }
}
