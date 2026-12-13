import { ShipmentStatus } from '@prisma/client';
import { BulkSmsBdSender, SslWirelessSender } from '../../src/infrastructure/messaging/sms-sender';
import { PathaoCourier, SteadfastCourier } from '../../src/modules/shop/delivery/courier';
import { describeIf, envConfig, sandboxGate } from './support';

const env = process.env;

// ─── SMS gateway (OTP delivery) ────────────────────────────────────────────────
// Sends one real OTP-style SMS to SANDBOX_SMS_TO (a team test phone). Providers bill per SMS.

const smsGate = sandboxGate(
  'SMS',
  ['SMS_PROVIDER', 'SMS_API_KEY', 'SANDBOX_SMS_TO'],
  () => env.SMS_PROVIDER === 'bulksmsbd' || env.SMS_PROVIDER === 'sslwireless',
);

describeIf(smsGate, 'SMS gateway', () => {
  it('accepts an OTP message for the test phone', async () => {
    const sender =
      env.SMS_PROVIDER === 'sslwireless'
        ? new SslWirelessSender(env.SMS_API_KEY!, env.SMS_SENDER_ID ?? '', env.SMS_API_URL)
        : new BulkSmsBdSender(env.SMS_API_KEY!, env.SMS_SENDER_ID, env.SMS_API_URL);
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const result = await sender.send(
      env.SANDBOX_SMS_TO!,
      `Your Pawly sandbox code is ${code}. Test message, ignore.`,
      `sandbox-${Date.now()}`,
    );
    expect(result).toMatchObject({ accepted: true });
  });
});

// ─── Pathao courier sandbox ────────────────────────────────────────────────────

const pathaoGate = sandboxGate(
  'Pathao',
  [
    'PATHAO_BASE_URL',
    'PATHAO_CLIENT_ID',
    'PATHAO_CLIENT_SECRET',
    'PATHAO_USERNAME',
    'PATHAO_PASSWORD',
    'PATHAO_STORE_ID',
  ],
  () => /sandbox/i.test(env.PATHAO_BASE_URL ?? ''),
);

describeIf(pathaoGate, 'Pathao sandbox', () => {
  const courier = new PathaoCourier(envConfig());

  it('creates a shipment and returns a consignment id', async () => {
    const parcel = await courier.createParcel({
      invoice: `SBX-${Date.now()}`,
      recipientName: 'Pawly Sandbox',
      recipientPhone: '01700000000',
      recipientAddress: 'House 7, Road 3, Dhanmondi, Dhaka',
      codAmountMinor: 25_000,
      itemCount: 1,
      weightGrams: 500,
      note: 'Sandbox test parcel',
    });
    expect(parcel.consignmentId).toEqual(expect.any(String));
    expect(courier.trackingUrl(parcel.trackingCode, parcel.consignmentId)).toEqual(
      expect.any(String),
    );
  });
});

// Steadfast has no sandbox: its suite runs only when SANDBOX_STEADFAST=true is set deliberately
// with a test merchant account.
const steadfastGate = sandboxGate(
  'Steadfast',
  ['STEADFAST_API_KEY', 'STEADFAST_SECRET_KEY'],
  () => env.SANDBOX_STEADFAST === 'true',
);

describeIf(steadfastGate, 'Steadfast test account', () => {
  it('creates a shipment', async () => {
    const parcel = await new SteadfastCourier(envConfig()).createParcel({
      invoice: `SBX-${Date.now()}`,
      recipientName: 'Pawly Sandbox',
      recipientPhone: '01700000000',
      recipientAddress: 'House 7, Road 3, Dhanmondi, Dhaka',
      codAmountMinor: 0,
      itemCount: 1,
      weightGrams: 500,
    });
    expect(parcel.consignmentId).toEqual(expect.any(String));
  });
});

// ─── Status updates and cancellation (provider webhook payloads) ───────────────
// These run without credentials: they pin how each provider's documented webhook payloads map to
// shipment states, including cancellations.

describe('courier webhook mapping', () => {
  const pathao = new PathaoCourier(envConfig());
  const steadfast = new SteadfastCourier(envConfig());

  it.each([
    [
      { consignment_id: 'C1', merchant_order_id: 'PO-1', order_status: 'Pickup_Cancelled' },
      ShipmentStatus.CANCELLED,
    ],
    [
      { consignment_id: 'C1', merchant_order_id: 'PO-1', order_status: 'Delivered' },
      ShipmentStatus.DELIVERED,
    ],
  ])('Pathao %j → %s', (payload, status) => {
    expect(pathao.parseWebhook(payload)?.status).toBe(status);
  });

  it.each([
    [{ consignment_id: 1, invoice: 'PO-1', status: 'delivered' }, ShipmentStatus.DELIVERED],
    [{ consignment_id: 1, invoice: 'PO-1', status: 'cancelled' }, ShipmentStatus.CANCELLED],
  ])('Steadfast %j → %s', (payload, status) => {
    expect(steadfast.parseWebhook(payload)?.status).toBe(status);
  });
});
