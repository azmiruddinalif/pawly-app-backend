export class PetCategoryDto {
  id!: string;
  /** @example "DOG" */
  code!: string;
  /** @example "Dog" */
  name!: string;
  /** @example "কুকুর" */
  nameBn!: string | null;
  /** @example "🐶" */
  emoji!: string | null;
}

export class BreedDto {
  id!: string;
  /** @example "Golden Retriever" */
  name!: string;
}
