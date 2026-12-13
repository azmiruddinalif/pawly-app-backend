import { ageMilestones, answerQuestion, type PetFacts, seasonalTips } from './sense-rules';

const pet = (
  species: string,
  ageMonths: number | null = 36,
  weightKg: number | null = 10,
): PetFacts => ({
  name: 'Momo',
  species,
  ageMonths,
  weightKg,
});

describe('answerQuestion topics', () => {
  it.each([
    ['how much should I feed my dog', 'feeding'],
    ['when is the rabies booster due', 'vaccines'],
    ['how often should I deworm, I found ticks', 'deworming'],
    ['she has diarrhea since morning', 'toilet'],
    ['how many walks a day', 'exercise'],
    ['how often should I bathe her', 'grooming'],
    ['is he overweight', 'weight'],
    ['my puppy keeps biting', 'behaviour'],
    ['it is so hot today, panting a lot', 'heat'],
  ])('"%s" → %s', (question, topic) => {
    const answer = answerQuestion(question, pet('DOG'));
    expect(answer.topic).toBe(topic);
    expect(answer.emergency).toBe(false);
    expect(answer.body).toContain('Momo');
    expect(answer.suggestions.length).toBeGreaterThan(0);
  });

  it('understands Bangla keywords', () => {
    expect(answerQuestion('টিকা কবে দিতে হবে?', pet('CAT')).topic).toBe('vaccines');
    expect(answerQuestion('বমি করছে', pet('CAT')).topic).toBe('toilet');
  });

  it('adapts feeding advice to species and age', () => {
    expect(answerQuestion('what should I feed', pet('DOG', 4)).body).toContain('3-4 small meals');
    expect(answerQuestion('what should I feed', pet('CAT', 9)).body).toContain('3 meals');
    expect(answerQuestion('what should I feed', pet('DOG', 30, null)).body).toContain(
      'their weight',
    );
    expect(answerQuestion('what should I feed', pet('FISH')).body).toContain('2-3 minutes');
    expect(answerQuestion('what should I feed', pet('BIRD')).body).toContain('pellet');
    expect(answerQuestion('what should I feed', pet('RABBIT')).body).toContain('hay');
    expect(answerQuestion('what should I feed', pet('TURTLE')).body).toContain("Momo's species");
  });

  it('gives non-dog exercise advice and works without a pet', () => {
    expect(answerQuestion('needs more exercise', pet('CAT')).body).toContain('Daily play');
    expect(answerQuestion('how do I groom', null).body.length).toBeGreaterThan(20);
  });

  it('suggests the matching next step per topic', () => {
    expect(answerQuestion('vaccine schedule', pet('DOG')).suggestions).toContain('Add a vaccine');
    expect(answerQuestion('poop is loose', pet('DOG')).suggestions).toContain('Log a symptom');
    expect(answerQuestion('is she thin', pet('DOG')).suggestions).toContain('Add a weight');
    expect(answerQuestion('she barks a lot', pet('DOG')).suggestions).toContain(
      'Book a vet consult',
    );
  });
});

describe('seasonalTips', () => {
  it('covers heat, winter, aquarium and bird tips', () => {
    expect(seasonalTips('DOG', 4).map((tip) => tip.code)).toEqual(['HEAT']);
    expect(seasonalTips('CAT', 12).map((tip) => tip.code)).toEqual(['WINTER']);
    expect(seasonalTips('CAT', 1).map((tip) => tip.code)).toEqual(['WINTER']);
    expect(seasonalTips('FISH', 7).map((tip) => tip.code)).toEqual(['AQUARIUM']);
    expect(seasonalTips('BIRD', 5).map((tip) => tip.code)).toEqual(['HEAT', 'BIRD_HEAT']);
    expect(seasonalTips('BIRD', 11)).toEqual([]);
  });
});

describe('ageMilestones', () => {
  it('returns nothing without an age', () => {
    expect(ageMilestones(pet('DOG', null))).toEqual([]);
  });

  it.each([
    ['DOG', 2, ['PRIMARY_VACCINES']],
    ['CAT', 3, ['PRIMARY_VACCINES']],
    ['DOG', 6, ['NEUTER_WINDOW']],
    ['DOG', 90, ['SENIOR_CHECKUP']],
    ['CAT', 100, []],
    ['CAT', 140, ['SENIOR_CHECKUP']],
    ['BIRD', 2, []],
  ])('%s at %i months → %j', (species, months, codes) => {
    expect(ageMilestones(pet(species, months)).map((tip) => tip.code)).toEqual(codes);
  });
});
