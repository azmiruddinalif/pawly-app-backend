/**
 * Pawly Sense rules (KAN-121). Everything here is deterministic and explainable: no model is
 * trained on user data and nothing here is a diagnosis. Each output carries a plain reason.
 */

export type Severity = 'INFO' | 'WATCH' | 'VET';

export interface PetFacts {
  name: string;
  species: string; // category code: DOG, CAT, BIRD, …
  ageMonths: number | null;
  weightKg: number | null;
}

export interface DailyTotals {
  date: string;
  meals: number;
  waterMl: number;
  walkMinutes: number;
  toilet: number;
  symptoms: number;
  logs: number;
}

export interface InsightResult {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
}

const average = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

/**
 * Compares today (and the last 2 days) with the pet's own 14-day baseline. Only days with any
 * logs count toward the baseline, so a family that does not log water is never told water fell.
 */
export function detectAnomalies(
  pet: PetFacts,
  today: DailyTotals,
  history: DailyTotals[],
  hourOfDay: number,
): InsightResult[] {
  const results: InsightResult[] = [];
  const logged = history.filter((day) => day.logs > 0);
  if (logged.length < 4) return results;

  const mealBaseline = average(logged.map((day) => day.meals));
  if (hourOfDay >= 19 && mealBaseline >= 1.5 && today.meals === 0 && today.logs > 0) {
    results.push({
      code: 'NO_MEALS_TODAY',
      severity: 'WATCH',
      title: `No meals logged for ${pet.name} today`,
      detail: `${pet.name} usually has about ${Math.round(mealBaseline)} meals a day. If they are refusing food for more than a day, contact a vet.`,
    });
  }

  const waterBaseline = average(logged.filter((day) => day.waterMl > 0).map((day) => day.waterMl));
  if (
    waterBaseline > 0 &&
    today.waterMl > waterBaseline * 1.8 &&
    today.waterMl - waterBaseline > 150
  ) {
    results.push({
      code: 'WATER_SPIKE',
      severity: 'WATCH',
      title: `${pet.name} is drinking much more than usual`,
      detail: `Today ${Math.round(today.waterMl)} ml vs a usual ${Math.round(waterBaseline)} ml. Hot weather and play can explain it; if it continues for 2-3 days, ask a vet.`,
    });
  }

  if (pet.species === 'DOG') {
    const walkBaseline = average(logged.map((day) => day.walkMinutes));
    const recent = history.slice(-2);
    if (
      walkBaseline >= 15 &&
      recent.length === 2 &&
      recent.every((day) => day.walkMinutes === 0) &&
      today.walkMinutes === 0
    ) {
      results.push({
        code: 'NO_WALKS',
        severity: 'INFO',
        title: `${pet.name} has not had a logged walk in 3 days`,
        detail: `Dogs need daily exercise. ${pet.name} usually walks about ${Math.round(walkBaseline)} minutes a day.`,
      });
    }
  }

  const symptomDays = [...history.slice(-2), today].filter((day) => day.symptoms > 0).length;
  if (symptomDays >= 2) {
    results.push({
      code: 'REPEATED_SYMPTOMS',
      severity: 'VET',
      title: `Symptoms logged on ${symptomDays} of the last 3 days`,
      detail: `Repeated symptoms are worth a vet check. You can book a consult or share ${pet.name}'s records with a vet from the app.`,
    });
  }

  const toiletBaseline = average(logged.map((day) => day.toilet));
  if (
    pet.species === 'CAT' &&
    toiletBaseline >= 2 &&
    today.toilet === 0 &&
    hourOfDay >= 20 &&
    today.logs > 0
  ) {
    results.push({
      code: 'NO_LITTER_USE',
      severity: 'WATCH',
      title: `No litter box use logged for ${pet.name} today`,
      detail:
        'A cat straining or unable to pee is an emergency, especially male cats. If you see straining, contact a vet right away.',
    });
  }
  return results;
}

/** Weight change over the window, flagged when it exceeds 10% (or 5% for small pets under 5 kg). */
export function weightTrend(
  pet: PetFacts,
  weights: Array<{ weightKg: number; measuredAt: Date }>,
): { slopeKgPerWeek: number | null; insight: InsightResult | null } {
  if (weights.length < 2) return { slopeKgPerWeek: null, insight: null };
  const sorted = [...weights].sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
  const t0 = sorted[0].measuredAt.getTime();
  const xs = sorted.map((entry) => (entry.measuredAt.getTime() - t0) / (7 * 86_400_000));
  const ys = sorted.map((entry) => entry.weightKg);
  const meanX = average(xs);
  const meanY = average(ys);
  const denominator = xs.reduce((sum, x) => sum + (x - meanX) ** 2, 0);
  const slope =
    denominator === 0
      ? 0
      : xs.reduce((sum, x, index) => sum + (x - meanX) * (ys[index] - meanY), 0) / denominator;

  const first = ys[0];
  const last = ys[ys.length - 1];
  const changePct = first > 0 ? ((last - first) / first) * 100 : 0;
  const threshold = last < 5 ? 5 : 10;
  const isGrowing = pet.ageMonths !== null && pet.ageMonths < 12;
  let insight: InsightResult | null = null;
  if (changePct <= -threshold) {
    insight = {
      code: 'WEIGHT_LOSS',
      severity: 'VET',
      title: `${pet.name} lost ${Math.abs(Math.round(changePct))}% body weight`,
      detail: `From ${first} kg to ${last} kg. Unplanned weight loss should be checked by a vet.`,
    };
  } else if (changePct >= threshold && !isGrowing) {
    insight = {
      code: 'WEIGHT_GAIN',
      severity: 'WATCH',
      title: `${pet.name} gained ${Math.round(changePct)}% body weight`,
      detail: `From ${first} kg to ${last} kg. Review portion sizes and treats, and keep up daily exercise.`,
    };
  }
  return { slopeKgPerWeek: Math.round(slope * 100) / 100, insight };
}

export interface SeasonalTip {
  code: string;
  title: string;
  detail: string;
}

/** Bangladesh seasons: pre-monsoon heat (Mar-May), monsoon (Jun-Sep), winter (Dec-Jan). */
export function seasonalTips(species: string, month: number): SeasonalTip[] {
  const tips: SeasonalTip[] = [];
  const furry = ['DOG', 'CAT', 'RABBIT', 'GUINEA_PIG', 'HAMSTER'].includes(species);
  if (month >= 3 && month <= 5) {
    tips.push({
      code: 'HEAT',
      title: 'Hot weather: avoid heatstroke',
      detail:
        'Walk early morning or after sunset, keep fresh water out all day and never leave a pet in a parked car or rickshaw.',
    });
  }
  if (month >= 6 && month <= 9 && furry) {
    tips.push({
      code: 'MONSOON',
      title: 'Monsoon: ticks, fleas and damp skin',
      detail:
        'Dry paws and coat after rain, check for ticks after walks and keep flea/tick prevention up to date.',
    });
  }
  if ((month === 12 || month <= 1) && furry) {
    tips.push({
      code: 'WINTER',
      title: 'Cooler nights',
      detail: 'Give older and short-haired pets a warm bed off the floor.',
    });
  }
  if (species === 'FISH') {
    tips.push({
      code: 'AQUARIUM',
      title: 'Aquarium care',
      detail: 'Change 20-25% of the water weekly and keep the tank out of direct sun.',
    });
  }
  if (species === 'BIRD' && month >= 3 && month <= 5) {
    tips.push({
      code: 'BIRD_HEAT',
      title: 'Birds and heat',
      detail: 'Keep cages in shade with good airflow and offer a shallow bath.',
    });
  }
  return tips;
}

/** Age milestones (vaccination series, neutering window, senior check-ups). */
export function ageMilestones(pet: PetFacts): SeasonalTip[] {
  const age = pet.ageMonths;
  if (age === null) return [];
  const tips: SeasonalTip[] = [];
  if ((pet.species === 'DOG' || pet.species === 'CAT') && age < 4) {
    tips.push({
      code: 'PRIMARY_VACCINES',
      title: 'Primary vaccinations',
      detail: `Young ${pet.species === 'DOG' ? 'puppies' : 'kittens'} need a vaccine series every 3-4 weeks until about 16 weeks, then rabies. Ask your vet for the schedule.`,
    });
  }
  if ((pet.species === 'DOG' || pet.species === 'CAT') && age >= 5 && age <= 8) {
    tips.push({
      code: 'NEUTER_WINDOW',
      title: 'Neutering',
      detail: 'Many vets recommend discussing neutering around 6 months of age.',
    });
  }
  const seniorAt = pet.species === 'CAT' ? 132 : pet.species === 'DOG' ? 84 : null;
  if (seniorAt !== null && age >= seniorAt) {
    tips.push({
      code: 'SENIOR_CHECKUP',
      title: 'Senior check-ups',
      detail: 'Senior pets benefit from a vet check-up every 6 months, including blood work.',
    });
  }
  return tips;
}

// ─── Ask Sense ───────────────────────────────────────────────────────────────

export const SENSE_DISCLAIMER =
  'Sense gives general pet-care information, not a diagnosis. For anything worrying, please talk to a vet.';

const EMERGENCY_PATTERNS: Array<[RegExp, string]> = [
  [
    /\b(poison|poisoned|rat ?poison|pesticide|insecticide|bleach|antifreeze)\b/i,
    'possible poisoning',
  ],
  [
    /\b(chocolate|xylitol|grapes?|raisins?|onions?|garlic|paracetamol|ibuprofen|lily|lilies)\b.*\b(ate|eaten|eat|swallowed|licked)\b|\b(ate|eaten|swallowed|licked)\b.*\b(chocolate|xylitol|grapes?|raisins?|onions?|garlic|paracetamol|ibuprofen|lily|lilies)\b/i,
    'a toxic food or medicine',
  ],
  [
    /\b(seizure|seizures|fitting|convuls\w*|collapsed?|unconscious|not breathing|can'?t breathe|choking)\b/i,
    'a breathing or nervous-system emergency',
  ],
  [
    /\b(bleeding (a lot|heavily|badly)|hit by (a )?(car|bike|rickshaw|cng)|broken bone|fracture)\b/i,
    'a serious injury',
  ],
  [/\b(bloat(ed)?|swollen (belly|stomach)|retching)\b/i, 'possible bloat'],
  [/\b(can'?t|cannot|unable to|straining to) (pee|urinate)\b/i, 'a urinary blockage'],
  [/\b(heat ?stroke|overheat(ed|ing)?)\b/i, 'heatstroke'],
  [/\b(snake ?bite|bitten by a snake)\b/i, 'a snake bite'],
  [/(বিষ|খিঁচুনি|শ্বাস নিতে পারছে না|রক্তপাত|অজ্ঞান)/, 'an emergency'],
];

const DOSAGE_PATTERN =
  /\b(dose|dosage|how (much|many) (mg|ml|tablets?|pills?)|mg\/kg|give (him|her|it|my \w+) (paracetamol|ibuprofen|aspirin|antibiotic|medicine))\b/i;

interface Topic {
  code: string;
  keywords: RegExp;
  answer: (pet: PetFacts | null) => string;
}

const name = (pet: PetFacts | null) => pet?.name ?? 'your pet';

const TOPICS: Topic[] = [
  {
    code: 'feeding',
    keywords:
      /\b(food|feed|feeding|meal|meals|eat|eating|diet|kibble|portion|appetite|treats?)\b|খাবার/i,
    answer: (pet) => {
      const age = pet?.ageMonths ?? null;
      if (pet?.species === 'DOG' || pet?.species === 'CAT') {
        const meals =
          age !== null && age < 6
            ? '3-4 small meals'
            : age !== null && age < 12
              ? '3 meals'
              : '2 meals';
        return `At ${name(pet)}'s age, ${meals} a day is typical. Follow the portion guide on the food for ${pet.weightKg ? `a ${pet.weightKg} kg pet` : 'their weight'} and adjust so you can feel (not see) the ribs. Avoid chocolate, onions, garlic, grapes and cooked bones. A sudden loss of appetite for more than a day is a reason to call a vet.`;
      }
      if (pet?.species === 'FISH')
        return 'Feed only what your fish finish in 2-3 minutes, once or twice a day. Overfeeding pollutes the water.';
      if (pet?.species === 'BIRD')
        return 'A balanced pellet diet with fresh vegetables and some fruit works for most pet birds. Seeds alone are not enough. Avoid avocado, chocolate and salty food.';
      if (pet?.species === 'RABBIT' || pet?.species === 'GUINEA_PIG')
        return 'Unlimited fresh hay should be most of the diet, plus leafy greens and a small amount of pellets. Guinea pigs also need daily vitamin C.';
      return `Feed a diet made for ${name(pet)}'s species, keep fresh water available and log meals so Sense can spot changes in appetite.`;
    },
  },
  {
    code: 'vaccines',
    keywords: /\b(vaccin\w*|rabies|booster|shots?|jab)\b|টিকা/i,
    answer: (pet) =>
      `Keep ${name(pet)}'s vaccines on schedule: puppies and kittens get a series every 3-4 weeks until about 16 weeks, then boosters as your vet advises (rabies is especially important in Bangladesh). Add each vaccine with its next due date in Health → Vaccines and Pawly will remind you.`,
  },
  {
    code: 'deworming',
    keywords: /\b(worm|worms|deworm\w*|parasite|tick|ticks|flea|fleas)\b|কৃমি/i,
    answer: (pet) =>
      `Regular deworming and flea/tick prevention protect ${name(pet)} and your family. Young animals are usually dewormed more often; ask your vet for a product and schedule that fits ${name(pet)}'s weight, and log it under Health → Deworming to get reminders.`,
  },
  {
    code: 'toilet',
    keywords:
      /\b(poop|potty|pee|diarr?hoea|diarrhea|constipat\w*|litter|vomit\w*|throw(ing)? up)\b|পায়খানা|বমি/i,
    answer: (pet) =>
      `One episode of loose stool or vomiting can happen after a diet change. Offer water, keep meals small and bland, and log each episode as a Symptom. Contact a vet if it lasts more than 24 hours, there is blood, ${name(pet)} is very tired or not drinking, or ${name(pet)} is very young or old.`,
  },
  {
    code: 'exercise',
    keywords: /\b(walk|walks|exercise|play|active|energy|lazy|tired)\b/i,
    answer: (pet) =>
      pet?.species === 'DOG'
        ? `Most adult dogs need 30-60 minutes of activity a day, split into walks and play. In hot months walk early or late and carry water. Log walks to see ${name(pet)}'s weekly pattern.`
        : `Daily play keeps ${name(pet)} fit and calm. Short, regular sessions work best; a sudden drop in energy that lasts more than a day is worth a vet check.`,
  },
  {
    code: 'grooming',
    keywords: /\b(groom\w*|bath|bathe|brush\w*|nails?|shedding|fur|coat|ears?)\b|গোসল/i,
    answer: (pet) =>
      `Brush ${name(pet)} a few times a week, check ears and nails, and bathe only when needed with a pet shampoo (human shampoo dries the skin). Dry thoroughly in the monsoon to avoid skin infections.`,
  },
  {
    code: 'weight',
    keywords: /\b(weight|fat|overweight|thin|skinny|obese)\b|ওজন/i,
    answer: (pet) =>
      `Weigh ${name(pet)} monthly and add it under Health → Weight; Sense will flag big changes. A healthy pet has a visible waist and ribs you can feel easily. Unplanned weight loss should be checked by a vet.`,
  },
  {
    code: 'behaviour',
    keywords:
      /\b(bite|biting|bark\w*|scratch\w*|aggress\w*|anxious|anxiety|scared|train\w*|chew\w*)\b/i,
    answer: (pet) =>
      `Reward the behaviour you want right away, keep sessions short and be consistent across the family. Sudden changes in behaviour can signal pain, so a vet check is a good first step if this is new for ${name(pet)}.`,
  },
  {
    code: 'heat',
    keywords: /\b(hot|heat|summer|panting)\b|গরম/i,
    answer: (pet) =>
      `In Bangladesh's hot months keep ${name(pet)} in shade with plenty of water, avoid hot pavements at midday and never leave them in a vehicle. Heavy panting, drooling or collapse can be heatstroke: cool with room-temperature water and go to a vet immediately.`,
  },
];

export interface SenseAnswer {
  topic: string;
  emergency: boolean;
  body: string;
  suggestions: string[];
}

/** Ask Sense: emergency triage first, then dosage refusal, then topic answers. */
export function answerQuestion(question: string, pet: PetFacts | null): SenseAnswer {
  for (const [pattern, reason] of EMERGENCY_PATTERNS) {
    if (pattern.test(question)) {
      return {
        topic: 'emergency',
        emergency: true,
        body: `This sounds like it could be ${reason}. Please contact a vet or an emergency animal clinic now — don't wait for symptoms to get worse. Keep ${name(pet)} calm and, if they swallowed something, bring the packaging. Do not try to make ${name(pet)} vomit unless a vet tells you to.`,
        suggestions: ['Find a vet near me', 'Book an urgent consult'],
      };
    }
  }
  if (DOSAGE_PATTERN.test(question)) {
    return {
      topic: 'medication',
      emergency: false,
      body: `I can't recommend medicines or doses: the right dose depends on ${name(pet)}'s weight, age and health, and some human medicines (like paracetamol and ibuprofen) are dangerous for pets. Please ask a vet; you can book a chat consult in the app. If a vet already prescribed something, add it under Health → Medications and Pawly will remind you.`,
      suggestions: ['Book a vet consult', 'Add a medication reminder'],
    };
  }
  const topic = TOPICS.find((candidate) => candidate.keywords.test(question));
  if (topic) {
    return {
      topic: topic.code,
      emergency: false,
      body: topic.answer(pet),
      suggestions: suggestionsFor(topic.code),
    };
  }
  return {
    topic: 'unknown',
    emergency: false,
    body: `I'm not sure about that one yet. I can help with feeding, vaccines, deworming, toilet troubles, exercise, grooming, weight, behaviour and hot weather care. For anything about ${name(pet)}'s health that worries you, a vet is the best person to ask.`,
    suggestions: ['How much should I feed?', 'When are vaccines due?', 'Book a vet consult'],
  };
}

function suggestionsFor(topic: string): string[] {
  switch (topic) {
    case 'vaccines':
    case 'deworming':
      return ['Add a vaccine', 'See health timeline'];
    case 'toilet':
      return ['Log a symptom', 'Book a vet consult'];
    case 'weight':
      return ['Add a weight', 'See weekly patterns'];
    default:
      return ['See weekly patterns', 'Book a vet consult'];
  }
}
