import { BkashGateway } from '../../src/modules/payments/gateways/bkash.gateway';
import { NagadGateway } from '../../src/modules/payments/gateways/nagad.gateway';
import { SslCommerzGateway } from '../../src/modules/payments/gateways/sslcommerz.gateway';
import {
  CALLBACK_BASE,
  customer,
  describeIf,
  PaymentProvider,
  samplePayment,
  sandboxGate,
} from './support';

const env = process.env;

// ─── SSLCommerz (cards, mobile banking) ─────────────────────────────────────────

const sslGate = sandboxGate(
  'SSLCommerz',
  ['SSLCOMMERZ_STORE_ID', 'SSLCOMMERZ_STORE_PASSWORD'],
  () => env.SSLCOMMERZ_SANDBOX === 'true',
);

describeIf(sslGate, 'SSLCommerz sandbox', () => {
  const gateway = new SslCommerzGateway({
    storeId: env.SSLCOMMERZ_STORE_ID,
    storePassword: env.SSLCOMMERZ_STORE_PASSWORD,
    sandbox: true,
  });

  it('opens a hosted checkout session', async () => {
    const payment = samplePayment(PaymentProvider.SSLCOMMERZ);
    const checkout = await gateway.createCheckout({
      payment,
      description: 'Sandbox consult',
      customer,
      callbackUrl: `${CALLBACK_BASE}/api/v1/payments/callback/sslcommerz/${payment.id}`,
    });
    expect(checkout.checkoutUrl).toMatch(/^https:\/\/sandbox\.sslcommerz\.com\//);
    expect(checkout.providerRef).toEqual(expect.any(String));
  });

  it('rejects a forged IPN: an unknown val_id never validates', async () => {
    const payment = samplePayment(PaymentProvider.SSLCOMMERZ);
    const result = await gateway.verify(payment, { val_id: 'forged-val-id-0000', status: 'VALID' });
    expect(result.status).not.toBe('SUCCEEDED');
  });

  it('reports an unpaid transaction as not succeeded when queried by transaction id', async () => {
    const result = await gateway.verify(samplePayment(PaymentProvider.SSLCOMMERZ), {});
    expect(['PENDING', 'FAILED']).toContain(result.status);
  });

  it('answers a refund request for an unknown bank transaction with a failure, not a crash', async () => {
    const payment = {
      ...samplePayment(PaymentProvider.SSLCOMMERZ),
      providerTrxId: 'UNKNOWNTRX0000',
    };
    const result = await gateway.refund(payment, 1_000, 'sandbox-refund-1', 'Sandbox refund');
    expect(['FAILED', 'PENDING']).toContain(result.status);
  });
});

// ─── bKash tokenized checkout ──────────────────────────────────────────────────

const bkashGate = sandboxGate(
  'bKash',
  ['BKASH_BASE_URL', 'BKASH_APP_KEY', 'BKASH_APP_SECRET', 'BKASH_USERNAME', 'BKASH_PASSWORD'],
  () => /sandbox/i.test(env.BKASH_BASE_URL ?? ''),
);

describeIf(bkashGate, 'bKash sandbox', () => {
  const gateway = new BkashGateway({
    baseUrl: env.BKASH_BASE_URL!,
    appKey: env.BKASH_APP_KEY,
    appSecret: env.BKASH_APP_SECRET,
    username: env.BKASH_USERNAME,
    password: env.BKASH_PASSWORD,
  });

  it('grants a token and creates a payment with an approval URL', async () => {
    const payment = samplePayment(PaymentProvider.BKASH);
    const checkout = await gateway.createCheckout({
      payment,
      description: 'Sandbox consult',
      customer,
      callbackUrl: `${CALLBACK_BASE}/api/v1/payments/callback/bkash/${payment.id}`,
    });
    expect(checkout.providerRef).toEqual(expect.any(String));
    expect(checkout.checkoutUrl).toMatch(/^https:\/\//);

    // Not yet approved by a wallet: status query must not report success.
    const status = await gateway.verify({ ...payment, providerRef: checkout.providerRef }, {});
    expect(status.status).not.toBe('SUCCEEDED');
  });

  it('maps the customer cancel and failure callbacks without calling bKash', async () => {
    const payment = samplePayment(PaymentProvider.BKASH);
    await expect(gateway.verify(payment, { status: 'cancel' })).resolves.toMatchObject({
      status: 'CANCELED',
    });
    await expect(gateway.verify(payment, { status: 'failure' })).resolves.toMatchObject({
      status: 'FAILED',
    });
  });

  it('refuses to refund a payment that was never completed', async () => {
    const payment = {
      ...samplePayment(PaymentProvider.BKASH),
      providerRef: 'TR0000000000',
      providerTrxId: 'TRX0000000',
    };
    await expect(
      gateway.refund(payment, 1_000, 'sandbox-refund-1', 'Sandbox refund'),
    ).resolves.toMatchObject({
      status: 'FAILED',
    });
  });
});

// ─── Nagad ──────────────────────────────────────────────────────────────────────

const nagadGate = sandboxGate(
  'Nagad',
  ['NAGAD_BASE_URL', 'NAGAD_MERCHANT_ID', 'NAGAD_MERCHANT_PRIVATE_KEY', 'NAGAD_PUBLIC_KEY'],
  () => /sandbox/i.test(env.NAGAD_BASE_URL ?? ''),
);

describeIf(nagadGate, 'Nagad sandbox', () => {
  const gateway = new NagadGateway({
    baseUrl: env.NAGAD_BASE_URL!,
    merchantId: env.NAGAD_MERCHANT_ID,
    merchantPrivateKey: env.NAGAD_MERCHANT_PRIVATE_KEY,
    nagadPublicKey: env.NAGAD_PUBLIC_KEY,
    serverIp: env.NAGAD_SERVER_IP ?? '127.0.0.1',
  });

  it('initialises a signed checkout and returns the Nagad payment page', async () => {
    const payment = samplePayment(PaymentProvider.NAGAD);
    const checkout = await gateway.createCheckout({
      payment,
      description: 'Sandbox consult',
      customer,
      callbackUrl: `${CALLBACK_BASE}/api/v1/payments/callback/nagad/${payment.id}`,
    });
    expect(checkout.checkoutUrl).toMatch(/^https?:\/\//);
  });

  it('does not report an unpaid order as succeeded', async () => {
    const payment = samplePayment(PaymentProvider.NAGAD);
    const result = await gateway.verify(payment, {
      payment_ref_id: 'unknown-ref',
      status: 'Success',
    });
    expect(result.status).not.toBe('SUCCEEDED');
  });
});
