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

export interface SslCommerzConfig {
  storeId?: string;
  storePassword?: string;
  sandbox: boolean;
}

type SslBody = Record<string, string | undefined>;

/** SSLCommerz hosted checkout (cards, mobile banking, net banking) with server-side validation. */
export class SslCommerzGateway implements PaymentGateway {
  readonly provider = PaymentProvider.SSLCOMMERZ;

  constructor(private readonly config: SslCommerzConfig) {}

  private get baseUrl(): string {
    return this.config.sandbox
      ? 'https://sandbox.sslcommerz.com'
      : 'https://securepay.sslcommerz.com';
  }

  isConfigured(): boolean {
    return !!(this.config.storeId && this.config.storePassword);
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const form = new URLSearchParams({
      store_id: this.config.storeId!,
      store_passwd: this.config.storePassword!,
      total_amount: toMajor(input.payment.amountMinor),
      currency: input.payment.currency,
      tran_id: input.payment.id,
      success_url: `${input.callbackUrl}/success`,
      fail_url: `${input.callbackUrl}/fail`,
      cancel_url: `${input.callbackUrl}/cancel`,
      ipn_url: `${new URL(input.callbackUrl).origin}/api/v1/webhooks/payments/sslcommerz`,
      cus_name: input.customer.name.slice(0, 50) || 'Pawly customer',
      cus_email: input.customer.email ?? 'noreply@pawly.app',
      cus_phone: input.customer.phone ?? '01700000000',
      cus_add1: 'Bangladesh',
      cus_city: 'Dhaka',
      cus_country: 'Bangladesh',
      shipping_method: 'NO',
      product_name: input.description.slice(0, 100),
      product_category: input.payment.purpose.toLowerCase(),
      product_profile: input.payment.purpose === 'ORDER' ? 'physical-goods' : 'non-physical-goods',
      value_a: input.payment.id,
    });
    const { body } = await fetchJson<SslBody>(`${this.baseUrl}/gwprocess/v4/api.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (body.status !== 'SUCCESS' || !body.GatewayPageURL) {
      throw new GatewayError(this.provider, body.failedreason ?? 'Could not start checkout', body);
    }
    return { providerRef: body.sessionkey ?? null, checkoutUrl: body.GatewayPageURL };
  }

  async verify(payment: Payment, params: Record<string, string>): Promise<VerifyResult> {
    if (params.outcome === 'cancel' || params.status === 'CANCELLED')
      return { status: 'CANCELED', reason: 'Canceled by customer', raw: params };
    const valId = params.val_id;
    let body: SslBody;
    if (valId) {
      const query = new URLSearchParams({
        val_id: valId,
        store_id: this.config.storeId!,
        store_passwd: this.config.storePassword!,
        format: 'json',
      });
      body = (
        await fetchJson<SslBody>(
          `${this.baseUrl}/validator/api/validationserverAPI.php?${query.toString()}`,
        )
      ).body;
    } else {
      const query = new URLSearchParams({
        tran_id: payment.id,
        store_id: this.config.storeId!,
        store_passwd: this.config.storePassword!,
        format: 'json',
      });
      const result = (
        await fetchJson<{ element?: SslBody[] } & SslBody>(
          `${this.baseUrl}/validator/api/merchantTransIDvalidationAPI.php?${query.toString()}`,
        )
      ).body;
      body =
        result.element?.find(
          (element) => element.status === 'VALID' || element.status === 'VALIDATED',
        ) ??
        result.element?.[0] ??
        result;
    }
    if ((body.status === 'VALID' || body.status === 'VALIDATED') && body.tran_id === payment.id) {
      return {
        status: 'SUCCEEDED',
        providerTrxId: body.bank_tran_id ?? null,
        paidMinor: body.amount ? toMinor(body.amount) : null,
        raw: body,
      };
    }
    if (
      params.outcome === 'fail' ||
      body.status === 'FAILED' ||
      body.status === 'INVALID_TRANSACTION'
    ) {
      return { status: 'FAILED', reason: body.error ?? 'Payment failed', raw: body };
    }
    return { status: 'PENDING', raw: body };
  }

  async refund(
    payment: Payment,
    amountMinor: number,
    refundId: string,
    reason: string,
  ): Promise<RefundResult> {
    const query = new URLSearchParams({
      bank_tran_id: payment.providerTrxId ?? '',
      refund_amount: toMajor(amountMinor),
      refund_remarks: reason.slice(0, 255) || 'Refund',
      refe_id: refundId,
      store_id: this.config.storeId!,
      store_passwd: this.config.storePassword!,
      format: 'json',
    });
    const { body } = await fetchJson<SslBody>(
      `${this.baseUrl}/validator/api/merchantTransIDvalidationAPI.php?${query.toString()}`,
    );
    if (body.APIConnect === 'DONE' && body.status === 'success') {
      // SSLCommerz processes refunds asynchronously; the reference lets ops track it.
      return { status: 'PENDING', providerRef: body.refund_ref_id ?? null, raw: body };
    }
    return { status: 'FAILED', reason: body.errorReason ?? 'Refund request failed', raw: body };
  }
}
