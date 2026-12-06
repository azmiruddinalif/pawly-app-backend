export class OnboardingSectionDto {
  /** @example "routines" */
  id!: string;
  /** @example "🗓️" */
  emoji!: string;
  /** @example "Never miss a routine" */
  title!: string;
  body!: string;
}

export class OnboardingDto {
  /** The single intro screen */
  intro!: OnboardingSectionDto;
  /** Shown when the user taps "Learn more" */
  learnMore!: OnboardingSectionDto[];
  /** @example 15 */
  trialDays!: number;
}
