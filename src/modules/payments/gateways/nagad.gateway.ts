import { constants, privateDecrypt, publicEncrypt, randomBytes, createSign } from 'node:crypto';
import { type Payment, PaymentProvider } from '@prisma/client';
import { DateTime } from 'luxon';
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

export interface NagadConfig {
  baseUrl: string;
  merchantId?: string;
  /** Merchant RSA private key (PEM or bare base64). */
  merchantPrivateKey?: string;
  /** Nagad RSA public key (PEM or bare base64). */
  nagadPublicKey?: string;
  serverIp: string;
}

type NagadBody = Record<string, string | undefined>;

const pem = (key: string, kind: 'PRIVATE' | 'PUBLIC') =>
  key.includes('BEGIN')
    ? key.replace(/\\n/g, '\n')
    : `-----BEGIN ${kind} KEY-----\n${key.match(/.{1,64}/g)!.join('\n')}\n-----END ${kind} KEY-----`;

/** Nagad Online Payment API v-0.2.0 (initialize → complete → customer pays → verify). */
export class NagadGateway implements PaymentGateway {
  readonly provider = PaymentProvider.NAGAD;

  constructor(private readonly config: NagadConfig) {}

  isConfigured(): boolean {
    return !!(
      this.config.merchantId &&
      this.config.merchantPrivateKey &&
      this.config.nagadPublicKey
    );
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const merchantId = this.config.merchantId!;
    const orderId = input.payment.id.replace(/-/g, '').slice(0, 20);
    const datetime = DateTime.now().setZone('Asia/Dhaka').toFormat('yyyyMMddHHmmss');
    const sensitive = { merchantId, datetime, orderId, challenge: randomBytes(20).toString('hex') };

    const init = await this.post<NagadBody>(
      `/api/dfs/check-out/initialize/${merchantId}/${orderId}`,
      {
        accountNumber: input.customer.phone ?? undefined,
        dateTime: datetime,
        sensitiveData: this.encrypt(sensitive),
        signature: this.sign(sensitive),
      },
    );
    if (!init.sensitiveData)
      throw new GatewayError(this.provider, init.message ?? 'Initialize failed', init);
    const decrypted = JSON.parse(this.decrypt(init.sensitiveData)) as {
      paymentReferenceId: string;
      challenge: string;
    };

    const order = {
      merchantId,
      orderId,
      currencyCode: '050',
      amount: toMajor(input.payment.amountMinor),
      challenge: decrypted.challenge,
    };
    const complete = await this.post<NagadBody>(
      `/api/dfs/check-out/complete/${decrypted.paymentReferenceId}`,
      {
        sensitiveData: this.encrypt(order),
        signature: this.sign(order),
        merchantCallbackURL: input.callbackUrl,
        additionalMerchantInfo: { description: input.description },
      },
    );
    if (complete.status !== 'Success' || !complete.callBackUrl) {
      throw new GatewayError(this.provider, complete.message ?? 'Checkout failed', complete);
    }
    return { providerRef: decrypted.paymentReferenceId, checkoutUrl: complete.callBackUrl };
  }

  async verify(payment: Payment, params: Record<string, string>): Promise<VerifyResult> {
    const reference = params.payment_ref_id ?? payment.providerRef;
    if (!reference) return { status: 'PENDING', raw: params };
    const { body } = await fetchJson<NagadBody>(
      `${this.config.baseUrl}/api/dfs/verify/payment/${reference}`,
      {
        headers: this.headers(),
      },
    );
    if (body.status === 'Success') {
      return {
        status: 'SUCCEEDED',
        providerTrxId: body.issuerPaymentRefNo ?? null,
        paidMinor: body.amount ? toMinor(body.amount) : null,
        raw: body,
      };
    }
    if (body.status === 'Aborted' || params.status === 'Aborted')
      return { status: 'CANCELED', reason: 'Canceled by customer', raw: body };
    if (body.status === 'Initiated' || body.status === 'Ready')
      return { status: 'PENDING', raw: body };
    return {
      status: 'FAILED',
      reason: body.statusCode ?? body.status ?? 'Payment failed',
      raw: body,
    };
  }

  /** Nagad merchant refunds are processed from the merchant panel; we track them as PENDING. */
  refund(_payment: Payment, amountMinor: number): Promise<RefundResult> {
    return Promise.resolve({
      status: 'PENDING',
      reason: 'Process this refund in the Nagad merchant panel, then mark it done',
      raw: { amountMinor },
    });
  }

  private async post<T>(path: string, payload: unknown): Promise<T> {
    const { body } = await fetchJson<T>(`${this.config.baseUrl}${path}`, {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return body;
  }

  private headers(): Record<string, string> {
    return {
      'X-KM-Api-Version': 'v-0.2.0',
      'X-KM-IP-V4': this.config.serverIp,
      'X-KM-Client-Type': 'MOBILE_APP',
    };
  }

  private encrypt(data: unknown): string {
    return publicEncrypt(
      { key: pem(this.config.nagadPublicKey!, 'PUBLIC'), padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify(data)),
    ).toString('base64');
  }

  private decrypt(data: string): string {
    return privateDecrypt(
      {
        key: pem(this.config.merchantPrivateKey!, 'PRIVATE'),
        padding: constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(data, 'base64'),
    ).toString('utf8');
  }

  private sign(data: unknown): string {
    return createSign('SHA256')
      .update(JSON.stringify(data))
      .sign(pem(this.config.merchantPrivateKey!, 'PRIVATE'), 'base64');
  }
}
