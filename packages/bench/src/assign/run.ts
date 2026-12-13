/**
 * The assigning benchmark (ADR-0057 section 3, step 2): subjects with the category a person would choose, run through the assigning function
 * with the expense categories of a country template as candidates. Pure scoring over an `assign` function, so tests need no model.
 */
import { z } from 'zod';

export const SubjectFixtureSchema = z.strictObject({
  description: z.string(),
  items: z
    .array(
      z.strictObject({
        subject: z.string().min(1),
        /** The template key without its prefix (`vehicle_costs`), or null where no category fits. */
        expect: z.string().nullable(),
        /** Other answers that count as right (a catch-all category for a subject nothing fits, a near neighbour). */
        alsoOk: z.array(z.string()).optional(),
      }),
    )
    .min(1),
});
export type SubjectFixture = z.infer<typeof SubjectFixtureSchema>;

export interface BenchCandidate {
  /** The template key without its prefix. */
  readonly id: string;
  readonly name: string;
  readonly examples: string | null;
}

export type Assign = (subjects: readonly string[], candidates: readonly BenchCandidate[]) => Promise<(string | null)[]>;

export interface AssignMiss {
  readonly subject: string;
  readonly expected: string | null;
  readonly got: string | null;
  readonly acceptable: readonly string[];
}

export interface AssignResult {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
  /** Subjects with a category expected: how many got one that was right / none / a wrong one. */
  readonly withCategory: { readonly total: number; readonly right: number; readonly none: number; readonly wrong: number };
  /** Subjects where none fits: how many the model left without (or with an accepted catch-all). */
  readonly withoutCategory: { readonly total: number; readonly right: number };
  readonly misses: readonly AssignMiss[];
  readonly calls: number;
  readonly failedCalls: number;
}

/** Runs the fixture through `assign`, `batch` subjects per call (a receipt has a few lines), and scores the answers. A failed call counts as no answer. */
export async function runAssignBench(fixture: SubjectFixture, candidates: readonly BenchCandidate[], assign: Assign, batch = 3): Promise<AssignResult> {
  const items = fixture.items;
  const answers: (string | null)[] = [];
  let calls = 0;
  let failedCalls = 0;
  for (let start = 0; start < items.length; start += batch) {
    const chunk = items.slice(start, start + batch);
    calls += 1;
    try {
      answers.push(...(await assign(chunk.map((item) => item.subject), candidates)));
    } catch {
      failedCalls += 1;
      answers.push(...chunk.map(() => null));
    }
  }
  const misses: AssignMiss[] = [];
  const withCategory = { total: 0, right: 0, none: 0, wrong: 0 };
  const withoutCategory = { total: 0, right: 0 };
  items.forEach((item, index) => {
    const got = answers[index] ?? null;
    const acceptable = [...(item.expect === null ? [] : [item.expect]), ...(item.alsoOk ?? [])];
    const right = got === null ? item.expect === null : acceptable.includes(got);
    if (item.expect === null) {
      withoutCategory.total += 1;
      if (right) withoutCategory.right += 1;
    } else {
      withCategory.total += 1;
      if (right) withCategory.right += 1;
      else if (got === null) withCategory.none += 1;
      else withCategory.wrong += 1;
    }
    if (!right) misses.push({ subject: item.subject, expected: item.expect, got, acceptable });
  });
  const correct = withCategory.right + withoutCategory.right;
  return { total: items.length, correct, accuracy: correct / items.length, withCategory, withoutCategory, misses, calls, failedCalls };
}

const pct = (part: number, whole: number): string => (whole === 0 ? '-' : `${((100 * part) / whole).toFixed(1)} %`);

export function formatAssignResult(result: AssignResult, header: string): string {
  const lines = [
    header,
    '',
    `accuracy:                    ${pct(result.correct, result.total)} (${result.correct}/${result.total})`,
    `with a category expected:    right ${result.withCategory.right}/${result.withCategory.total}, none ${result.withCategory.none}, wrong ${result.withCategory.wrong}`,
    `without a category expected: right ${result.withoutCategory.right}/${result.withoutCategory.total}`,
    `calls: ${result.calls}, failed: ${result.failedCalls}`,
    '',
    result.misses.length === 0 ? 'no misses' : 'misses (subject: expected -> got):',
    ...result.misses.map((miss) => `  ${miss.subject}: ${miss.expected ?? 'none'}${miss.acceptable.length > (miss.expected === null ? 0 : 1) ? ` (also ok: ${miss.acceptable.filter((key) => key !== miss.expected).join(', ')})` : ''} -> ${miss.got ?? 'none'}`),
    '',
  ];
  return lines.join('\n');
}
