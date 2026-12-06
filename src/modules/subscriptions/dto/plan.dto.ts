import { BillingInterval, PlanAudience } from '@prisma/client';
import { EntitlementsDto } from './subscription-status.dto';

export class PlanDto {
  id!: string;
  /** @example "PET_PLUS_MONTHLY" */
  code!: string;
  /** @example "Pet Plus" */
  name!: string;
  description!: string | null;
  audience!: PlanAudience;
  /** Price in major units @example 199 */
  price!: number;
  /** Price in minor units (paisa) @example 19900 */
  priceMinor!: number;
  /** @example "BDT" */
  currency!: string;
  interval!: BillingInterval;
  features!: string[];
  /** Only for pet-parent plans */
  entitlements!: Partial<EntitlementsDto> & Record<string, unknown>;
  trialDays!: number;
}
