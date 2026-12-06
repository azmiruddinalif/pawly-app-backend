import { Logger } from '@nestjs/common';
import { type Payment, PaymentProvider } from '@prisma/client';
import {
  type CheckoutInput,
  type CheckoutResult,
  fetchJson,
  GatewayError,
  type PaymentGateway,
  type RefundResult,
  toMajor,
  toMinor,
  type VerifyResult,
} from './payment-gateway';

export interface BkashConfig {
  baseUrl: string;
  appKey?: string;
  appSecret?: string;
  username?: string;
  password?: string;
}

type BkashBody = Record<string, string | undefined>;

/** bKash Tokenized Checkout (create → customer approves → execute; refund API v1.2). */
export class BkashGateway implements PaymentGateway {
  readonly provider = PaymentProvider.BKASH;
  private readonly logger = new Logger(BkashGateway.name);
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: BkashConfig) {}

  isConfigured(): boolean {
    return !!(
      this.config.appKey &&
      this.config.appSecret &&
      this.config.username &&
      this.config.password
    );
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const body = await this.call('/tokenized/checkout/create', {
      mode: '0011',
      payerReference: input.customer.phone ?? input.payment.userId.slice(0, 20),
      callbackURL: input.callbackUrl,
      amount: toMajor(input.payment.amountMinor),
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: input.payment.id.replace(/-/g, '').slice(0, 30),
    });
    if (!body.paymentID || !body.bkashURL) {
      throw new GatewayError(
        this.provider,
        body.statusMessage ?? body.errorMessage ?? 'Could not create payment',
        body,
      );
    }
    return { providerRef: body.paymentID, checkoutUrl: body.bkashURL };
  }

  async verify(payment: Payment, params: Record<string, string>): Promise<VerifyResult> {
    if (params.status === 'cancel')
      return { status: 'CANCELED', reason: 'Canceled by customer', raw: params };
    if (params.status === 'failure')
      return { status: 'FAILED', reason: 'Payment failed at bKash', raw: params };

    const paymentID = payment.providerRef ?? params.paymentID;
    // Execute captures the payment; if it was already executed, query its status instead.
    let body =
      params.status === 'success'
        ? await this.call('/tokenized/checkout/execute', { paymentID })
        : {};
    if (body.transactionStatus !== 'Completed') {
      body = await this.call('/tokenized/checkout/payment/status', { paymentID });
    }
    if (body.transactionStatus === 'Completed') {
      return {
        status: 'SUCCEEDED',
        providerTrxId: body.trxID ?? null,
        paidMinor: body.amount ? toMinor(body.amount) : null,
        raw: body,
      };
    }
    if (body.transactionStatus === 'Initiated' || body.transactionStatus === 'Pending Authorized') {
      return { status: 'PENDING', raw: body };
    }
    return {
      status: 'FAILED',
      reason: body.statusMessage ?? body.transactionStatus ?? 'Not completed',
      raw: body,
    };
  }

  async refund(
    payment: Payment,
    amountMinor: number,
    refundId: string,
    reason: string,
  ): Promise<RefundResult> {
    const body = await this.call('/tokenized/checkout/payment/refund', {
      paymentID: payment.providerRef ?? undefined,
      trxID: payment.providerTrxId ?? undefined,
      amount: toMajor(amountMinor),
      sku: refundId.slice(0, 30),
      reason: reason.slice(0, 100) || 'Refund',
    });
    if (body.transactionStatus === 'Completed') {
      return { status: 'SUCCEEDED', providerRef: body.refundTrxID ?? null, raw: body };
    }
    return {
      status: 'FAILED',
      reason: body.statusMessage ?? body.errorMessage ?? 'Refund failed',
      raw: body,
    };
  }

  private async call(
    path: string,
    payload: Record<string, string | undefined>,
  ): Promise<BkashBody> {
    const token = await this.grantToken();
    const { body } = await fetchJson<BkashBody>(`${this.config.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': this.config.appKey!,
      },
      body: JSON.stringify(payload),
    });
    return body;
  }

  private async grantToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const { body } = await fetchJson<BkashBody & { expires_in?: number }>(
      `${this.config.baseUrl}/tokenized/checkout/token/grant`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          username: this.config.username!,
          password: this.config.password!,
        },
        body: JSON.stringify({ app_key: this.config.appKey, app_secret: this.config.appSecret }),
      },
    );
    if (!body.id_token) {
      this.logger.error(`bKash token grant failed: ${body.statusMessage ?? body.msg ?? 'unknown'}`);
      throw new GatewayError(this.provider, 'Authentication with bKash failed');
    }
    this.token = {
      value: body.id_token,
      expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    };
    return this.token.value;
  }
}
