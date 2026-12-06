import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShipmentStatus } from '@prisma/client';
import { type AppConfigService, DeliveryProvider } from '../../../config/environment';
import { fetchJson } from '../../payments/gateways/payment-gateway';

export type CourierName = 'steadfast' | 'pathao' | 'manual';

export interface ParcelInput {
  /** Our order number (merchant invoice) */
  invoice: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmountMinor: number;
  itemCount: number;
  weightGrams: number;
  note?: string | null;
}

export interface ParcelResult {
  consignmentId: string | null;
  trackingCode: string | null;
  feeMinor: number | null;
  raw: unknown;
}

export interface CourierUpdate {
  consignmentId: string | null;
  invoice: string | null;
  status: ShipmentStatus;
  codCollected: boolean;
  note: string | null;
  raw: unknown;
}

export interface CourierAdapter {
  readonly name: CourierName;
  isConfigured(): boolean;
  createParcel(input: ParcelInput): Promise<ParcelResult>;
  trackingUrl(trackingCode: string | null, consignmentId: string | null): string | null;
  parseWebhook(body: Record<string, unknown>): CourierUpdate | null;
}

export class CourierError extends Error {}

/** Bangladeshi couriers want 01XXXXXXXXX. */
export const localPhone = (phone: string): string =>
  phone
    .replace(/^\+?880/, '0')
    .replace(/\D/g, '')
    .slice(-11);

const str = (value: unknown): string | null =>
  value === undefined || value === null || value === ''
    ? null
    : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : JSON.stringify(value);

// ─── Steadfast ───────────────────────────────────────────────────────────────

const STEADFAST_STATUS: Record<string, ShipmentStatus> = {
  pending: ShipmentStatus.PICKUP_REQUESTED,
  in_review: ShipmentStatus.PICKUP_REQUESTED,
  hold: ShipmentStatus.IN_TRANSIT,
  delivered_approval_pending: ShipmentStatus.DELIVERED,
  partial_delivered_approval_pending: ShipmentStatus.DELIVERED,
  delivered: ShipmentStatus.DELIVERED,
  partial_delivered: ShipmentStatus.DELIVERED,
  cancelled_approval_pending: ShipmentStatus.CANCELLED,
  cancelled: ShipmentStatus.CANCELLED,
  unknown_approval_pending: ShipmentStatus.IN_TRANSIT,
  unknown: ShipmentStatus.IN_TRANSIT,
};

export class SteadfastCourier implements CourierAdapter {
  readonly name = 'steadfast' as const;
  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return (
      !!this.config.get('STEADFAST_API_KEY', { infer: true }) &&
      !!this.config.get('STEADFAST_SECRET_KEY', { infer: true })
    );
  }

  async createParcel(input: ParcelInput): Promise<ParcelResult> {
    const { status, body } = await fetchJson<{
      status?: number;
      message?: string;
      consignment?: Record<string, unknown>;
    }>(`${this.config.get('STEADFAST_BASE_URL', { infer: true })}/create_order`, {
      method: 'POST',
      headers: {
        'Api-Key': String(this.config.get('STEADFAST_API_KEY', { infer: true })),
        'Secret-Key': String(this.config.get('STEADFAST_SECRET_KEY', { infer: true })),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        invoice: input.invoice,
        recipient_name: input.recipientName,
        recipient_phone: localPhone(input.recipientPhone),
        recipient_address: input.recipientAddress.slice(0, 250),
        cod_amount: input.codAmountMinor / 100,
        note: input.note ?? undefined,
      }),
    });
    if (status >= 300 || body.status !== 200 || !body.consignment)
      throw new CourierError(`Steadfast: ${body.message ?? `HTTP ${status}`}`);
    return {
      consignmentId: str(body.consignment.consignment_id),
      trackingCode: str(body.consignment.tracking_code),
      feeMinor: null,
      raw: body,
    };
  }

  trackingUrl(trackingCode: string | null): string | null {
    return trackingCode ? `https://steadfast.com.bd/t/${trackingCode}` : null;
  }

  parseWebhook(body: Record<string, unknown>): CourierUpdate | null {
    const raw = str(body.status ?? body.delivery_status)?.toLowerCase();
    if (!raw) return null;
    const status = STEADFAST_STATUS[raw] ?? ShipmentStatus.IN_TRANSIT;
    return {
      consignmentId: str(body.consignment_id),
      invoice: str(body.invoice),
      status,
      codCollected: status === ShipmentStatus.DELIVERED,
      note: str(body.tracking_message),
      raw: body,
    };
  }
}

// ─── Pathao ──────────────────────────────────────────────────────────────────

const PATHAO_STATUS: Array<[RegExp, ShipmentStatus]> = [
  [/pickup[-_ ]?cancel/i, ShipmentStatus.CANCELLED],
  [/pickup[-_ ]?request|assigned[-_ ]?for[-_ ]?pickup|created/i, ShipmentStatus.PICKUP_REQUESTED],
  [/picked|pickup[-_ ]?success/i, ShipmentStatus.PICKED_UP],
  [/partial[-_ ]?deliver|delivered/i, ShipmentStatus.DELIVERED],
  [/return/i, ShipmentStatus.RETURNED],
  [/fail/i, ShipmentStatus.FAILED],
  [/transit|sorting|hub|assigned[-_ ]?for[-_ ]?delivery|on[-_ ]?hold/i, ShipmentStatus.IN_TRANSIT],
];

export class PathaoCourier implements CourierAdapter {
  readonly name = 'pathao' as const;
  private token: { value: string; expiresAt: number } | null = null;
  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return [
      'PATHAO_CLIENT_ID',
      'PATHAO_CLIENT_SECRET',
      'PATHAO_USERNAME',
      'PATHAO_PASSWORD',
      'PATHAO_STORE_ID',
    ].every((key) => !!this.config.get(key as 'PATHAO_CLIENT_ID', { infer: true }));
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const { status, body } = await fetchJson<{
      access_token?: string;
      expires_in?: number;
      message?: string;
    }>(`${this.config.get('PATHAO_BASE_URL', { infer: true })}/aladdin/api/v1/issue-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.get('PATHAO_CLIENT_ID', { infer: true }),
        client_secret: this.config.get('PATHAO_CLIENT_SECRET', { infer: true }),
        username: this.config.get('PATHAO_USERNAME', { infer: true }),
        password: this.config.get('PATHAO_PASSWORD', { infer: true }),
        grant_type: 'password',
      }),
    });
    if (status >= 300 || !body.access_token)
      throw new CourierError(`Pathao auth: ${body.message ?? `HTTP ${status}`}`);
    this.token = {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
    return this.token.value;
  }

  async createParcel(input: ParcelInput): Promise<ParcelResult> {
    const token = await this.accessToken();
    const { status, body } = await fetchJson<{ message?: string; data?: Record<string, unknown> }>(
      `${this.config.get('PATHAO_BASE_URL', { infer: true })}/aladdin/api/v1/orders`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_id: Number(this.config.get('PATHAO_STORE_ID', { infer: true })),
          merchant_order_id: input.invoice,
          recipient_name: input.recipientName,
          recipient_phone: localPhone(input.recipientPhone),
          recipient_address: input.recipientAddress.padEnd(10, ' ').slice(0, 220),
          delivery_type: 48,
          item_type: 2,
          item_quantity: input.itemCount,
          item_weight: Math.max(0.5, Math.round(input.weightGrams / 100) / 10),
          amount_to_collect: Math.round(input.codAmountMinor / 100),
          special_instruction: input.note ?? undefined,
        }),
      },
    );
    if (status >= 300 || !body.data)
      throw new CourierError(`Pathao: ${body.message ?? `HTTP ${status}`}`);
    const fee = Number(body.data.delivery_fee);
    return {
      consignmentId: str(body.data.consignment_id),
      trackingCode: str(body.data.consignment_id),
      feeMinor: Number.isFinite(fee) ? Math.round(fee * 100) : null,
      raw: body,
    };
  }

  trackingUrl(_trackingCode: string | null, consignmentId: string | null): string | null {
    return consignmentId
      ? `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(consignmentId)}`
      : null;
  }

  parseWebhook(body: Record<string, unknown>): CourierUpdate | null {
    const raw = str(body.order_status ?? body.event);
    if (!raw) return null;
    const status =
      PATHAO_STATUS.find(([pattern]) => pattern.test(raw))?.[1] ?? ShipmentStatus.IN_TRANSIT;
    return {
      consignmentId: str(body.consignment_id),
      invoice: str(body.merchant_order_id),
      status,
      codCollected: status === ShipmentStatus.DELIVERED,
      note: raw,
      raw: body,
    };
  }
}

// ─── Manual (seller's own rider) ─────────────────────────────────────────────

export class ManualCourier implements CourierAdapter {
  readonly name = 'manual' as const;
  isConfigured(): boolean {
    return true;
  }
  createParcel(): Promise<ParcelResult> {
    return Promise.resolve({
      consignmentId: null,
      trackingCode: null,
      feeMinor: null,
      raw: { manual: true },
    });
  }
  trackingUrl(): string | null {
    return null;
  }
  parseWebhook(): CourierUpdate | null {
    return null;
  }
}

@Injectable()
export class CourierRegistry {
  private readonly logger = new Logger(CourierRegistry.name);
  private readonly adapters: Map<CourierName, CourierAdapter>;
  private readonly preferred: CourierName;

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.adapters = new Map<CourierName, CourierAdapter>([
      ['steadfast', new SteadfastCourier(config)],
      ['pathao', new PathaoCourier(config)],
      ['manual', new ManualCourier()],
    ]);
    const configured = config.get('DELIVERY_PROVIDER', { infer: true });
    this.preferred =
      configured === DeliveryProvider.Steadfast
        ? 'steadfast'
        : configured === DeliveryProvider.Pathao
          ? 'pathao'
          : 'manual';
  }

  /** The requested courier if configured, else the platform default, else manual. */
  pick(requested?: CourierName): CourierAdapter {
    const name = requested ?? this.preferred;
    const adapter = this.adapters.get(name);
    if (adapter?.isConfigured()) return adapter;
    if (requested && requested !== 'manual') {
      this.logger.warn(`Courier ${requested} is not configured; falling back`);
      throw new CourierError(`${requested} is not configured on this server`);
    }
    return this.adapters.get('manual')!;
  }

  get(name: string): CourierAdapter | undefined {
    return this.adapters.get(name as CourierName);
  }
}
