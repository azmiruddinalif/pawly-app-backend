import {
  answerQuestion,
  type DailyTotals,
  detectAnomalies,
  type PetFacts,
  seasonalTips,
  weightTrend,
} from './sense-rules';

const dog: PetFacts = { name: 'Bruno', species: 'DOG', ageMonths: 36, weightKg: 12 };
const day = (overrides: Partial<DailyTotals> = {}): DailyTotals => ({
  date: '2026-12-01',
  meals: 2,
  waterMl: 400,
  walkMinutes: 40,
  toilet: 3,
  symptoms: 0,
  logs: 6,
  ...overrides,
});

describe('answerQuestion', () => {
  it('treats poisoning as an emergency', () => {
    const answer = answerQuestion('My dog ate chocolate an hour ago', dog);
    expect(answer.emergency).toBe(true);
    expect(answer.body).toMatch(/vet/i);
  });

  it('never gives medicine doses', () => {
    const answer = answerQuestion('What dose of amoxicillin in mg/kg?', dog);
    expect(answer.topic).toBe('medication');
    expect(answer.emergency).toBe(false);
    expect(answer.body).toMatch(/can't recommend/);
  });

  it('answers feeding questions with the pet name', () => {
    const answer = answerQuestion('How many meals should he eat?', dog);
    expect(answer.topic).toBe('feeding');
    expect(answer.body).toContain('Bruno');
  });

  it('falls back politely for unknown topics', () => {
    expect(answerQuestion('What is the capital of France?', null).topic).toBe('unknown');
  });
});

describe('detectAnomalies', () => {
  const history = Array.from({ length: 14 }, () => day());

  it('needs enough history before flagging anything', () => {
    expect(detectAnomalies(dog, day({ meals: 0 }), history.slice(0, 3), 21)).toEqual([]);
  });

  it('flags no meals in the evening when the pet usually eats', () => {
    const codes = detectAnomalies(dog, day({ meals: 0 }), history, 20).map(
      (insight) => insight.code,
    );
    expect(codes).toContain('NO_MEALS_TODAY');
  });

  it('flags a water spike', () => {
    const codes = detectAnomalies(dog, day({ waterMl: 1000 }), history, 12).map(
      (insight) => insight.code,
    );
    expect(codes).toContain('WATER_SPIKE');
  });

  it('asks for a vet when symptoms repeat', () => {
    const recent = [...history.slice(0, 13), day({ symptoms: 1 })];
    const insight = detectAnomalies(dog, day({ symptoms: 1 }), recent, 10).find(
      (item) => item.code === 'REPEATED_SYMPTOMS',
    );
    expect(insight?.severity).toBe('VET');
  });

  it('is quiet on a normal day', () => {
    expect(detectAnomalies(dog, day(), history, 21)).toEqual([]);
  });
});

describe('weightTrend', () => {
  const at = (days: number) => new Date(Date.UTC(2026, 10, 1) + days * 86_400_000);

  it('flags weight loss above 10%', () => {
    const result = weightTrend(dog, [
      { weightKg: 12, measuredAt: at(0) },
      { weightKg: 11.2, measuredAt: at(14) },
      { weightKg: 10.5, measuredAt: at(28) },
    ]);
    expect(result.insight?.code).toBe('WEIGHT_LOSS');
    expect(result.slopeKgPerWeek).toBeLessThan(0);
  });

  it('does not flag growth in young animals', () => {
    const puppy = { ...dog, ageMonths: 5 };
    const result = weightTrend(puppy, [
      { weightKg: 4, measuredAt: at(0) },
      { weightKg: 6, measuredAt: at(28) },
    ]);
    expect(result.insight).toBeNull();
  });
});

describe('seasonalTips', () => {
  it('warns about ticks in the monsoon for dogs', () => {
    expect(seasonalTips('DOG', 7).map((tip) => tip.code)).toContain('MONSOON');
  });
});
