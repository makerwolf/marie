import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { austrianExpenseCandidates } from './candidates.js';
import { formatAssignResult, runAssignBench, SubjectFixtureSchema, type Assign, type SubjectFixture } from './run.js';

const fixture: SubjectFixture = {
  description: 'x',
  items: [
    { subject: 'Diesel', expect: 'vehicle_costs' },
    { subject: 'Papier', expect: 'office_supplies' },
    { subject: 'Visitenkarten', expect: 'advertising', alsoOk: ['office_supplies'] },
    { subject: 'Diverses', expect: null, alsoOk: ['other_expenses'] },
    { subject: 'Spende', expect: null },
  ],
};
const candidates = austrianExpenseCandidates();

describe('the assigning benchmark', () => {
  it('scores right, accepted alternatives, none and wrong answers apart, and lists the misses', async () => {
    const answers = new Map<string, string | null>([['Diesel', 'vehicle_costs'], ['Papier', null], ['Visitenkarten', 'office_supplies'], ['Diverses', 'other_expenses'], ['Spende', 'advertising']]);
    const assign: Assign = async (subjects) => subjects.map((subject) => answers.get(subject) ?? null);
    const result = await runAssignBench(fixture, candidates, assign, 2);
    expect(result).toMatchObject({ total: 5, correct: 3, calls: 3, failedCalls: 0, withCategory: { total: 3, right: 2, none: 1, wrong: 0 }, withoutCategory: { total: 2, right: 1 } });
    expect(result.misses.map((miss) => [miss.subject, miss.got])).toEqual([['Papier', null], ['Spende', 'advertising']]);
    expect(formatAssignResult(result, 'header')).toContain('Spende: none -> advertising');
  });

  it('counts a failed call as no answer for its subjects', async () => {
    const assign: Assign = async (subjects) => {
      if (subjects.includes('Papier')) throw new Error('boom');
      return subjects.map(() => 'vehicle_costs');
    };
    const result = await runAssignBench(fixture, candidates, assign, 2);
    expect(result.failedCalls).toBe(1);
    expect(result.misses.map((miss) => miss.subject)).toContain('Papier');
  });

  it('has a fixture that is valid, of at least 40 subjects, and names only categories the template offers', () => {
    const parsed = SubjectFixtureSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'assign', 'subjects.json'), 'utf8')));
    expect(parsed.items.length).toBeGreaterThanOrEqual(40);
    const keys = new Set(candidates.map((candidate) => candidate.id));
    for (const item of parsed.items) for (const key of [...(item.expect === null ? [] : [item.expect]), ...(item.alsoOk ?? [])]) expect(keys, `${item.subject}: ${key}`).toContain(key);
    expect(parsed.items.some((item) => item.expect === null)).toBe(true);
  });

  it('offers the expense categories with examples, no system account and no category without a text', () => {
    expect(candidates.length).toBeGreaterThan(20);
    expect(candidates.every((candidate) => candidate.examples !== null && candidate.name !== '')).toBe(true);
    expect(candidates.map((candidate) => candidate.id)).not.toContain('depreciation');
    expect(candidates.map((candidate) => candidate.id)).toContain('vehicle_costs');
  });
});
