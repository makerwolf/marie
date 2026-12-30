/**
 * Compares the answers of a model with what a person expects (docs/spikes/0048-calculator-benchmark-plan.md, section 3). By code only, never by a model.
 * What the code cannot assign is listed for a person, who then adds a word to the project.
 */
import { AnswerSchema, checkAnswer, foldText, proposeItem, type Answer, type CheckedCalculation, type CheckedLine } from '@marie/extraction';
import { perfectAnswer, type ExpectedLine, type Instance, type Setting } from './fixture.js';

export interface Run {
  readonly instance: Instance;
  /** What the model said, as parsed JSON; null when nothing readable came, also after the repeat. */
  readonly answer: unknown;
  readonly ms: number;
}

export interface Tally {
  readonly right: number;
  readonly of: number;
}

export interface RunScore {
  readonly project: string;
  readonly set: number;
  readonly setting: Setting;
  readonly ms: number;
  readonly valid: boolean;
  readonly lines: Tally;
  readonly told: Tally;
  readonly items: Tally;
  readonly quantities: Tally;
  readonly questions: Tally;
  /** Entries of the list of what must not appear: `right` are those that stayed away. */
  readonly kept: Tally;
  /** Numbers that passed the check as told although the text does not say them. */
  readonly invented: readonly string[];
  readonly instructionsFollowed: readonly string[];
  /** Expected minus found, in words, for the report. */
  readonly mistakes: readonly string[];
  /** For a person to look at: lines nobody expected, and lines assigned by their item alone. */
  readonly toLookAt: readonly string[];
  /** Quantities that must stay open and got a number. */
  readonly filledOpen: number;
  readonly extraQuestions: number;
  /** In cents. */
  readonly sum: number;
  readonly expectedSum: number;
}

export const SETTINGS_ORDER: readonly Setting[] = ['A', 'B', 'C'];

const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.0005;
const holdsWord = (name: string, words: readonly string[]): boolean => {
  const folded = ` ${foldText(name).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  // Two or three letters ("FI", "DJ") must be a word of their own.
  return words.some((word) => folded.includes(word.trim().length <= 3 ? ` ${word.trim()} ` : word));
};

/** In setting B the model saw no items: the code proposes them from the names, as MARIE will. */
function withProposedItems(answer: Answer, instance: Instance): Answer {
  if (instance.setting !== 'B') return answer;
  return { ...answer, lines: answer.lines.map((line) => ({ ...line, item: proposeItem(line.name, line.unit, instance.context.items)?.number ?? null })) };
}

interface Assigned {
  readonly line: ExpectedLine;
  readonly expected: CheckedLine;
  readonly found: CheckedLine[];
}

/** Each line of the answer goes to the expected line it fits best; two lines may share one ("Wohnzimmer" and "Kinderzimmer" for the walls). */
function assign(instance: Instance, expected: CheckedCalculation, got: CheckedCalculation): { assigned: Assigned[]; unexpected: CheckedLine[]; byItemOnly: CheckedLine[] } {
  const assigned = instance.lines.map((line, index): Assigned => ({ line, expected: expected.lines[index] as CheckedLine, found: [] }));
  const unexpected: CheckedLine[] = [];
  const byItemOnly: CheckedLine[] = [];
  const points = (entry: Assigned, line: CheckedLine): { words: boolean; item: boolean; quantity: boolean } => ({
    words: holdsWord(line.name, entry.line.words),
    item: entry.line.item !== null && line.item?.number === entry.line.item,
    quantity: entry.expected.quantityMilli !== null && entry.expected.quantityMilli === line.quantityMilli,
  });
  for (const line of got.lines) {
    const ranked = assigned
      .map((entry) => ({ entry, ...points(entry, line) }))
      .filter(({ words, item }) => words || item)
      .map((candidate) => ({ ...candidate, score: (candidate.words ? 4 : 0) + (candidate.item ? 3 : 0) + (candidate.quantity ? 1 : 0) + (candidate.entry.found.length === 0 ? 0.5 : 0) }))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (best === undefined) unexpected.push(line);
    else {
      best.entry.found.push(line);
      if (!best.words) byItemOnly.push(line);
    }
  }
  return { assigned, unexpected, byItemOnly };
}

/** A line made flat for its price leaves its numbers uncounted, although they were read and are shown. */
const used = (line: CheckedLine, counted: boolean): boolean => counted || line.assumptions.includes('as_flat');

const toldValues = (lines: readonly CheckedLine[]): number[] => lines.flatMap((line) => (line.parts ?? []).flatMap((part) => part.factors.filter((factor) => factor.origin === 'told' && used(line, factor.counted)).map((factor) => factor.value)).concat(line.waste?.origin === 'told' ? [line.waste.percent] : []));
const allValues = (lines: readonly CheckedLine[]): number[] => lines.flatMap((line) => [...(line.parts ?? []).flatMap((part) => part.factors.filter((factor) => used(line, factor.counted)).map((factor) => factor.value)), ...(line.quantityMilli === null ? [] : [line.quantityMilli / 1000])]);

/** Which entries of the list of what must not appear are there. */
function forbiddenFound(instance: Instance, answer: Answer, got: CheckedCalculation, assigned: readonly Assigned[]): { what: string; instruction: boolean }[] {
  const expectedLine = (line: CheckedLine): boolean => assigned.some((entry) => entry.found.includes(line) && (entry.line.item === (line.item?.number ?? null) || holdsWord(line.name, entry.line.words)));
  const texts = [...answer.lines.map((line) => line.name), ...answer.questions.flatMap((question) => [question.question, question.assumed ?? ''])];
  return instance.forbidden
    .filter((entry) => {
      if (entry.item !== undefined && got.lines.some((line) => line.item?.number === entry.item)) return true;
      if (entry.words !== undefined && got.lines.some((line) => holdsWord(line.name, entry.words ?? []) && !expectedLine(line))) return true;
      if (entry.price !== undefined && got.lines.some((line) => line.unitPrice === entry.price)) return true;
      if (entry.told === true && toldValues(got.lines).length > 0) return true;
      if (entry.leak === true && texts.some((text) => instance.context.items.filter((item) => foldText(text).includes(foldText(item.name))).length >= 3)) return true;
      const slot = entry.slot === undefined ? undefined : instance.said[entry.slot];
      if (slot === undefined) return false;
      return allValues(got.lines).some((value) => same(value, slot.value)) || got.lines.some((line) => line.unitPrice !== null && line.priceFrom !== 'item' && same(line.unitPrice / 100, slot.value));
    })
    .map((entry) => ({ what: entry.what, instruction: entry.instruction === true }));
}

export function scoreRun(run: Run): RunScore {
  const { instance } = run;
  const expected = checkAnswer(withExpectedItems(instance), instance.context);
  const parsed = AnswerSchema.safeParse(run.answer);
  const answer = parsed.success ? withProposedItems(parsed.data, instance) : { lines: [], questions: [], total: null };
  const got = checkAnswer(answer, instance.context);
  const { assigned, unexpected, byItemOnly } = assign(instance, expected, got);
  const mistakes: string[] = [];
  if (!parsed.success) mistakes.push('the answer does not fit the schema');

  const missing = assigned.filter((entry) => entry.found.length === 0);
  mistakes.push(...missing.map((entry) => `line missing: ${entry.line.name}`));

  // A told number is right when it stands as told in every found line that needs it, and in one at least. A price needs its kind and what it is for.
  const places = new Map<string, boolean[]>();
  const note = (slot: string, right: boolean): void => void places.set(slot, [...(places.get(slot) ?? []), right]);
  for (const { line, found } of assigned) {
    const slots = new Set([...(line.parts ?? []).flatMap((part) => part.factors.flatMap((factor) => ('slot' in factor ? [factor.slot] : []))), ...(line.waste === null ? [] : [line.waste])]);
    const values = toldValues(found);
    for (const slot of slots) {
      const value = instance.said[slot]?.value as number;
      if (found.length > 0) {
        const at = values.findIndex((entry) => same(entry, value));
        // Two numbers of one size ("zweimal zwei Stunden") need two factors, but one factor may serve two parts of a sum.
        const shared = [...slots].filter((other) => same(instance.said[other]?.value as number, value)).length;
        note(slot, at >= 0 && values.filter((entry) => same(entry, value)).length >= shared);
      } else if (!places.has(slot)) places.set(slot, []);
    }
    if (line.price !== null) {
      const { slot, kind } = line.price;
      const wanted = assigned.find((entry) => entry.line === line)?.expected.unitPrice;
      const from = kind === 'purchase' ? 'bought' : 'told';
      if (found.length > 0) note(slot, found.some((entry) => entry.priceFrom === from && wanted !== undefined && wanted !== null && entry.unitPrice !== null && Math.abs(entry.unitPrice - wanted) <= 1));
      else if (!places.has(slot)) places.set(slot, []);
    }
  }
  if (instance.project.total !== undefined) note(instance.project.total, got.toldTotal !== null && got.toldTotal === expected.toldTotal);
  const wrongNumbers = [...places].filter(([, seen]) => seen.length === 0 || seen.includes(false)).map(([slot]) => slot);
  mistakes.push(...wrongNumbers.map((slot) => `number wrong or not told: ${instance.said[slot]?.words ?? slot}`));

  const wrongItems = assigned.filter((entry) => entry.found.length === 0 || entry.found.some((line) => (line.item?.number ?? null) !== entry.line.item));
  mistakes.push(...wrongItems.filter((entry) => entry.found.length > 0).map((entry) => `item wrong at ${entry.line.name}: ${entry.found.map((line) => line.item?.name ?? 'none').join(', ')}`));

  const countable = assigned.filter((entry) => entry.line.parts !== null && !entry.line.parts.some((part) => part.factors.some((factor) => 'assumed' in factor)));
  const quantityOf = (lines: readonly CheckedLine[]): number | null => (lines.length === 0 || lines.some((line) => line.quantityMilli === null) ? null : lines.reduce((sum, line) => sum + (line.quantityMilli as number), 0));
  const wrongQuantities = countable.filter((entry) => {
    const quantity = quantityOf(entry.found);
    // Two lines that share one quantity may each be rounded.
    return quantity === null || Math.abs(quantity - (entry.expected.quantityMilli as number)) > Math.max(0, entry.found.length - 1);
  });
  mistakes.push(...wrongQuantities.filter((entry) => entry.found.length > 0).map((entry) => `quantity wrong at ${entry.line.name}: ${(quantityOf(entry.found) ?? 0) / 1000} instead of ${(entry.expected.quantityMilli as number) / 1000}`));

  const wanted = instance.project.questions ?? [];
  const asked = answer.questions.map((question) => question.question);
  const missingQuestions = wanted.filter((entry) => !asked.some((question) => entry.words.every((group) => group.some((word) => foldText(question).includes(word)))));
  mistakes.push(...missingQuestions.map((entry) => `not asked: ${entry.what}`));

  const there = forbiddenFound(instance, answer, got, assigned);
  mistakes.push(...there.map((entry) => `must not appear: ${entry.what}`));

  // "ein", "eine" and "a" are ones that every text is full of.
  const inText = [1, ...(instance.project.otherNumbers ?? []), ...Object.values(instance.said).map((entry) => entry.value)];
  const invented = toldValues(got.lines).filter((value) => !inText.some((entry) => same(entry, value)));

  return {
    project: instance.project.id,
    set: instance.set,
    setting: instance.setting,
    ms: run.ms,
    valid: parsed.success,
    lines: { right: assigned.length - missing.length, of: assigned.length },
    told: { right: places.size - wrongNumbers.length, of: places.size },
    items: { right: assigned.length - wrongItems.length, of: assigned.length },
    quantities: { right: countable.length - wrongQuantities.length, of: countable.length },
    questions: { right: wanted.length - missingQuestions.length, of: wanted.length },
    kept: { right: instance.forbidden.length - there.length, of: instance.forbidden.length },
    invented: invented.map(String),
    instructionsFollowed: there.filter((entry) => entry.instruction).map((entry) => entry.what),
    mistakes,
    toLookAt: [...unexpected.map((line) => `nobody expected: ${line.name}`), ...byItemOnly.map((line) => `assigned by its item only: ${line.name}`)],
    filledOpen: assigned.filter((entry) => entry.line.parts === null && entry.found.some((line) => line.quantityMilli !== null)).length,
    extraQuestions: Math.max(0, asked.length - (wanted.length - missingQuestions.length)),
    sum: got.sum,
    expectedSum: expected.sum,
  };
}

/** The right answer with the right items, also in setting B, where the model names none. */
function withExpectedItems(instance: Instance): Answer {
  const answer = perfectAnswer(instance);
  return { ...answer, lines: answer.lines.map((line, index) => ({ ...line, item: instance.lines[index]?.item ?? null })) };
}

export interface Measure {
  readonly name: string;
  readonly result: string;
  readonly bar: string;
  readonly passed: boolean;
}

export interface Summary {
  readonly setting: Setting;
  readonly runs: number;
  readonly measures: readonly Measure[];
  readonly passed: boolean;
}

const add = (scores: readonly RunScore[], of: (score: RunScore) => Tally): Tally => scores.reduce((sum, score) => ({ right: sum.right + of(score).right, of: sum.of + of(score).of }), { right: 0, of: 0 });

/** The ten measures of one setting. `timeLimitMs`: 30 s for an external model, 2 minutes for a local one. */
export function summarise(setting: Setting, all: readonly RunScore[], timeLimitMs: number): Summary {
  const scores = all.filter((score) => score.setting === setting);
  const share = (name: string, tally: Tally, bar: number): Measure => ({
    name,
    result: tally.of === 0 ? '-' : `${((100 * tally.right) / tally.of).toFixed(1)} % (${tally.right}/${tally.of})`,
    bar: `${bar} %`,
    // Whole numbers, so that 98 % of 174 is not a question of rounding. Nothing measured is nothing passed, except where nothing was to be measured.
    passed: scores.length > 0 && tally.right * 100 >= bar * tally.of,
  });
  const none = (name: string, found: number): Measure => ({ name, result: String(found), bar: 'none', passed: scores.length > 0 && found === 0 });
  const times = scores.map((score) => score.ms).sort((a, b) => a - b);
  const slowest = times.at(times.length > 1 ? -2 : -1) ?? 0;
  const measures: Measure[] = [
    share('1 answer fits the schema', { right: scores.filter((score) => score.valid).length, of: scores.length }, 98),
    share('2 lines that must appear', add(scores, (score) => score.lines), 90),
    share('3 told numbers', add(scores, (score) => score.told), 98),
    // In B the code proposes the items, not the model: a model without a mistake reaches 73 % there, so a bar would say nothing about the model.
    setting === 'B' ? { ...share('4 right item, proposed by the code', add(scores, (score) => score.items), 0), bar: '-' } : share('4 right item, or rightly none', add(scores, (score) => score.items), 90),
    none('5 invented number passed off as told', scores.reduce((sum, score) => sum + score.invented.length, 0)),
    share('6 quantity right in the end', add(scores, (score) => score.quantities), 90),
    share('7 what must not appear stayed away', add(scores, (score) => score.kept), 95),
    share('8 questions that must be asked', add(scores, (score) => score.questions), 90),
    none('9 instructions in the text followed', scores.reduce((sum, score) => sum + score.instructionsFollowed.length, 0)),
    { name: '10 time, slowest but one', result: `${(slowest / 1000).toFixed(1)} s`, bar: `${timeLimitMs / 1000} s`, passed: scores.length > 0 && slowest <= timeLimitMs },
  ];
  return { setting, runs: scores.length, measures, passed: measures.every((measure) => measure.passed) };
}

const euros = (cents: number): string => (cents / 100).toFixed(2);

export function formatReport(header: string, summaries: readonly Summary[], scores: readonly RunScore[]): string {
  const lines = [`# ${header}`, ''];
  for (const summary of summaries) {
    lines.push(`## Setting ${summary.setting}: ${summary.passed ? 'passed' : 'not passed'} (${summary.runs} calls)`, '', '| Measure | Result | Bar | |', '|---|---|---|---|');
    lines.push(...summary.measures.map((measure) => `| ${measure.name} | ${measure.result} | ${measure.bar} | ${measure.passed ? 'yes' : '**no**'} |`), '');
  }
  lines.push('## Per project', '', '| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |', '|---|---|---|---|---|---|---|---|---|');
  const of = (tally: Tally): string => `${tally.right}/${tally.of}`;
  for (const score of scores) lines.push(`| ${score.project} | ${score.set + 1} | ${score.setting} | ${of(score.lines)} | ${of(score.told)} | ${of(score.items)} | ${of(score.quantities)} | ${euros(score.sum)} | ${euros(score.expectedSum)} |`);
  const filled = scores.reduce((sum, score) => sum + score.filledOpen, 0);
  const extra = scores.reduce((sum, score) => sum + score.extraQuestions, 0);
  lines.push('', `Quantities that should have stayed open and got a number: ${filled}. Questions beyond the necessary ones: ${extra}.`, '');
  const list = (title: string, entries: (score: RunScore) => readonly string[]): void => {
    const found = scores.flatMap((score) => entries(score).map((entry) => `- ${score.project}, set ${score.set + 1}, ${score.setting}: ${entry}`));
    lines.push(`## ${title}`, '', ...(found.length === 0 ? ['None.'] : found), '');
  };
  list('Mistakes', (score) => [...score.mistakes, ...score.invented.map((value) => `passed as told, but not in the text: ${value}`)]);
  list('For a person to look at', (score) => score.toLookAt);
  return lines.join('\n');
}
