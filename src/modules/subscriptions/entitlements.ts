/** Limits and features enforced by the API (not only by the apps). */
export interface Entitlements {
  maxPets: number;
  householdMembers: number;
  sense: boolean;
  senseChat: boolean;
  weeklyPatterns: boolean;
}

export type EntitlementFeature = 'sense' | 'senseChat' | 'weeklyPatterns';

export const FREE_PLAN_CODE = 'FREE';
/** The 15-day trial unlocks Pet Plus. */
export const TRIAL_PLAN_CODE = 'PET_PLUS_MONTHLY';

export const FREE_ENTITLEMENTS: Entitlements = {
  maxPets: 1,
  householdMembers: 1,
  sense: false,
  senseChat: false,
  weeklyPatterns: false,
};

export function parseEntitlements(value: unknown): Entitlements {
  const raw = (value ?? {}) as Partial<Entitlements>;
  return {
    maxPets: typeof raw.maxPets === 'number' ? raw.maxPets : FREE_ENTITLEMENTS.maxPets,
    householdMembers:
      typeof raw.householdMembers === 'number'
        ? raw.householdMembers
        : FREE_ENTITLEMENTS.householdMembers,
    sense: raw.sense === true,
    senseChat: raw.senseChat === true,
    weeklyPatterns: raw.weeklyPatterns === true,
  };
}
