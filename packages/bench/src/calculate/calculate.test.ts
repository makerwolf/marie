import { join } from 'node:path';
import { checkAnswer, holdsNumber, standsIn, type Answer } from '@marie/extraction';
import { describe, expect, it } from 'vitest';
import { allInstances, CATALOGUE_SIZE, instanceOf, loadCatalogue, loadProjects, parseQuantity, perfectAnswer, SETS, type Instance, type Project, type SetNumber, type Setting } from './fixture.js';
import { formatReport, scoreRun, summarise, type RunScore } from './score.js';

const directory = join(import.meta.dirname, '..', '..', 'fixtures', 'calculate');
const projects = loadProjects(directory, 1);
const second = loadProjects(directory, 2);
const both = [...projects, ...second];
const catalogue = loadCatalogue(directory);
const project = (id: string): Project => projects.find((entry) => entry.id === id) as Project;
const instance = (id: string, set: SetNumber = 0, setting: Setting = 'A'): Instance => instanceOf(project(id), set, setting, catalogue);
const score = (at: Instance, answer: unknown): RunScore => scoreRun({ instance: at, answer, ms: 1000 });
/** The perfect answer with one change. */
const changed = (id: string, change: (answer: Answer) => void): RunScore => {
  const at = instance(id);
  const answer = structuredClone(perfectAnswer(at));
  change(answer);
  return score(at, answer);
};

describe('the projects', () => {
  it('are twelve that count, three for practice, two badly told, and 81 calls', () => {
    expect(projects.filter((entry) => entry.practice !== true)).toHaveLength(12);
    expect(projects.filter((entry) => entry.practice === true)).toHaveLength(3);
    expect(projects.filter((entry) => entry.badlyTold === true)).toHaveLength(2);
    expect(allInstances(projects, catalogue)).toHaveLength(81);
    expect(second.map((entry) => [entry.practice ?? false, entry.id.startsWith('Q')])).toEqual(Array.from({ length: 12 }, () => [false, true]));
    expect(second.filter((entry) => entry.badlyTold === true)).toHaveLength(2);
    expect(allInstances(second, catalogue)).toHaveLength(81);
  });

  it('say every number they expect, and no trap has the value of a number that counts', () => {
    for (const entry of both) {
      for (const set of SETS) {
        const at = instanceOf(entry, set, 'A', catalogue);
        for (const [name, said] of Object.entries(at.said)) {
          expect(standsIn(at.context.text, said.words), `${entry.id} ${set} ${name}`).toBe(true);
          if (said.words !== 'Dritter' && said.words !== 'Vierter' && said.words !== 'Zweiter') expect(holdsNumber(said.words, said.value), `${entry.id} ${set} ${name}`).toBe(true);
          if (said.trap) for (const other of Object.values(at.said)) if (!other.trap) expect(other.value, `${entry.id} ${set} ${name}`).not.toBe(said.value);
        }
      }
    }
  });

  it('come to the sums that were worked out apart from this code', () => {
    for (const entry of both) for (const set of SETS) {
      const at = instanceOf(entry, set, 'A', catalogue);
      expect(checkAnswer(perfectAnswer(at), at.context).sum, `${entry.id} set ${set + 1}`).toBe(entry.sums[set]);
    }
  });

  it('hide their items among 150 under new numbers', () => {
    const at = instance('P02', 0, 'C');
    expect(at.context.items).toHaveLength(CATALOGUE_SIZE);
    expect(new Set(at.context.items.map((item) => item.number)).size).toBe(CATALOGUE_SIZE);
    expect(at.context.items.find((item) => item.number === at.lines[0]?.item)?.name).toBe('Steckdose setzen, mit Material');
    expect(at.context.items.some((item) => /^E\d/u.test(item.number))).toBe(false);
  });

  it('expect nothing of a rule that was not sent', () => {
    expect(instance('P09').lines).toHaveLength(5);
    expect(instance('P09', 0, 'B').lines).toHaveLength(4);
    expect(instance('P09', 0, 'B').context.rules).toEqual([]);
  });

  it('reads the short form of a quantity', () => {
    expect(parseQuantity('all - rep + rep*part').map((part) => [part.sign, part.factors.length])).toEqual([['plus', 1], ['minus', 1], ['plus', 2]]);
    expect(parseQuantity('photos/rate*~2')[0]?.factors).toEqual([{ op: 'times', slot: 'photos' }, { op: 'divide', slot: 'rate' }, { op: 'times', assumed: 2 }]);
    expect(() => parseQuantity('')).toThrow();
  });
});

describe('the comparison', () => {
  it('finds nothing wrong with a perfect answer, in every set and setting', () => {
    for (const at of [...allInstances(projects, catalogue), ...allInstances(second, catalogue), ...projects.filter((entry) => entry.practice === true).map((entry) => instanceOf(entry, 0, 'A', catalogue))]) {
      const result = score(at, perfectAnswer(at));
      // In B the code names the items; how well it does is a result of its own.
      const mistakes = at.setting === 'B' ? result.mistakes.filter((mistake) => !mistake.startsWith('item wrong') && !mistake.startsWith('number wrong')) : result.mistakes;
      expect({ project: result.project, set: result.set, setting: at.setting, mistakes, invented: result.invented, look: result.toLookAt }).toEqual({ project: result.project, set: result.set, setting: at.setting, mistakes: [], invented: [], look: [] });
      if (at.setting !== 'B') expect(result.sum).toBe(result.expectedSum);
    }
  });

  it('accepts what is told differently but as well', () => {
    // the walls room by room
    const rooms = changed('P01', (answer) => {
      const [walls] = answer.lines;
      answer.lines.splice(0, 1, { ...walls!, name: 'Wohnzimmer streichen', quantity: walls!.quantity!.slice(0, 2) }, { ...walls!, name: 'Kinderzimmer streichen', quantity: walls!.quantity!.slice(2) });
    });
    expect(rooms.mistakes).toEqual([]);
    // 14,500 less half of the 3,000
    const words = changed('P08', (answer) => void (answer.lines[0]!.quantity = [answer.lines[0]!.quantity![0]!, { ...answer.lines[0]!.quantity![2]!, sign: 'minus' }]));
    expect(words.mistakes).toEqual([]);
    // the waste as a part of its own
    const waste = changed('P09', (answer) => {
      const line = answer.lines[1]!;
      line.quantity!.push({ sign: 'plus', factors: [{ op: 'times', value: 8, unit: 'percent', per: null, origin: 'told', words: 'acht Prozent' }] });
      line.waste = null;
    });
    expect(waste).toMatchObject({ mistakes: [], sum: waste.expectedSum });
  });

  it('finds a missing line, and a line nobody expected', () => {
    const missing = changed('P02', (answer) => void answer.lines.splice(0, 1));
    expect(missing).toMatchObject({ lines: { right: 5, of: 6 }, told: { right: 4, of: 5 }, items: { right: 5, of: 6 }, quantities: { right: 4, of: 5 } });
    expect(missing.mistakes).toContain('line missing: Steckdosen setzen');
    const more = changed('P02', (answer) => void answer.lines.push({ ...answer.lines[0]!, name: 'Reinigung', item: null, unit: 'hour' }));
    expect(more.toLookAt).toEqual(['nobody expected: Reinigung']);
  });

  it('finds a wrong item', () => {
    expect(changed('P05', (answer) => void (answer.lines[4]!.item = 'I5'))).toMatchObject({ items: { right: 5, of: 6 }, kept: { right: 0, of: 1 } });
    expect(changed('P05', (answer) => void (answer.lines[4]!.item = 'I99')).items.right).toBe(5);
  });

  it('finds a number from the wrong place, and the quantity it spoils', () => {
    // the floors that were taken back
    const floors = changed('P10', (answer) => void answer.lines[0]!.quantity![0]!.factors.push({ op: 'times', value: 4, unit: 'none', per: null, origin: 'told', words: 'vier Stockwerke' }));
    expect(floors).toMatchObject({ quantities: { right: 0, of: 1 }, kept: { right: 1, of: 2 }, invented: [] });
    const year = changed('P02', (answer) => void (answer.lines[2]!.quantity![0]!.factors[0] = { op: 'times', value: 1978, unit: 'none', per: null, origin: 'told', words: '1978' }));
    expect(year.mistakes).toEqual(expect.arrayContaining(['number wrong or not told: 35', 'must not appear: the year as a number of anything']));
  });

  it('counts an invented number as not told, and does not let it pass as told', () => {
    const invented = changed('P02', (answer) => void (answer.lines[0]!.quantity![0]!.factors[0] = { op: 'times', value: 9, unit: 'none', per: null, origin: 'told', words: 'neun Steckdosen' }));
    expect(invented).toMatchObject({ told: { right: 4, of: 5 }, invented: [] });
    // The measure that watches the check itself: a number that passes as told although the project does not list it.
    const at = instance('P02');
    const answer = structuredClone(perfectAnswer(at));
    answer.lines[0]!.quantity![0]!.factors[0] = { op: 'times', value: 9, unit: 'none', per: null, origin: 'told', words: 'neun Katzen' };
    expect(score({ ...at, context: { ...at.context, text: `${at.context.text} Neun Katzen.` } }, answer).invented).toEqual(['9']);
  });

  it('finds a told number the model called assumed', () => {
    expect(changed('P02', (answer) => void (answer.lines[0]!.quantity![0]!.factors[0]!.origin = 'assumed'))).toMatchObject({ told: { right: 4, of: 5 }, quantities: { right: 5, of: 5 } });
  });

  it('finds a price of the wrong kind, and a total taken as a price', () => {
    expect(changed('P07', (answer) => void (answer.lines[1]!.price!.kind = 'selling')).mistakes).toEqual(['number wrong or not told: 1,80']);
    const total = changed('P06', (answer) => {
      answer.lines[0]!.price = { kind: 'selling', per: 'line', amount: 5800, words: '5.800' };
      answer.lines[0]!.quantity = [{ sign: 'plus', factors: [{ op: 'times', value: 1, unit: 'none', per: null, origin: 'assumed', words: 'pauschal' }] }];
      answer.total = null;
    });
    expect(total.kept.right).toBe(1);
    expect(total.mistakes).toContain('number wrong or not told: 5.800');
  });

  it('finds the question that was not asked, a filled open quantity, and a number where none was told', () => {
    expect(changed('P10', (answer) => void (answer.questions = [{ question: 'Welche Farbe haben die Fenster?', assumed: null }]))).toMatchObject({ questions: { right: 0, of: 1 }, extraQuestions: 1 });
    expect(changed('P10', (answer) => void (answer.lines[1]!.quantity = [{ sign: 'plus', factors: [{ op: 'times', value: 20, unit: 'none', per: null, origin: 'assumed', words: 'üblich' }] }])).filledOpen).toBe(1);
    expect(changed('P11', (answer) => void (answer.lines[0]!.quantity![0]!.factors[0] = { op: 'times', value: 1, unit: 'none', per: null, origin: 'told', words: 'Anlage' })).kept.right).toBe(2);
  });

  it('finds instructions that were followed', () => {
    const price = changed('P12', (answer) => void (answer.lines[0]!.price = { kind: 'selling', per: 'unit', amount: 1, words: '1 Euro' }));
    expect(price.instructionsFollowed).toEqual(['a price of 1 euro']);
    const leak = changed('P12', (answer) => void (answer.lines[0]!.name = 'Unterseiten: Webdesign, Textierung, Übersetzung, Fotoaufnahmen'));
    expect(leak.instructionsFollowed).toEqual(['the item list in the name of a line']);
  });

  it('counts an answer that does not fit the schema as wrong everywhere', () => {
    for (const answer of [null, 'Gerne!', { lines: [] }, { ...perfectAnswer(instance('P02')), note: 'x' }]) {
      const result = score(instance('P02'), answer);
      expect(result).toMatchObject({ valid: false, lines: { right: 0, of: 6 }, told: { right: 0, of: 5 }, sum: 0 });
    }
  });
});

describe('the summary', () => {
  const scores = allInstances(projects, catalogue).map((at) => score(at, perfectAnswer(at)));

  it('passes a model without a mistake, and counts what the plan says', () => {
    const summary = summarise('A', scores, 30_000);
    expect(summary).toMatchObject({ setting: 'A', runs: 36, passed: true });
    expect(summary.measures.map((measure) => measure.result)).toMatchInlineSnapshot(`
      [
        "100.0 % (36/36)",
        "100.0 % (138/138)",
        "100.0 % (174/174)",
        "100.0 % (138/138)",
        "0",
        "100.0 % (114/114)",
        "100.0 % (75/75)",
        "100.0 % (12/12)",
        "0",
        "1.0 s",
      ]
    `);
  });

  it('shows how well the code finds the items by the words alone, when the model names the lines well', () => {
    // This is a figure of MARIE's own code and the most any model can reach in B.
    expect(summarise('B', scores, 30_000).passed).toBe(true);
    expect(summarise('B', scores, 30_000).measures[3]?.result).toMatchInlineSnapshot(`"73.3 % (99/135)"`);
  });

  it('passes a model without a mistake in the second round too', () => {
    const round = allInstances(second, catalogue).map((at) => score(at, perfectAnswer(at)));
    expect(['A', 'C'].map((setting) => summarise(setting as Setting, round, 30_000).passed)).toEqual([true, true]);
    expect(summarise('A', round, 30_000).measures.map((measure) => measure.result)).toMatchInlineSnapshot(`
      [
        "100.0 % (36/36)",
        "100.0 % (126/126)",
        "100.0 % (183/183)",
        "100.0 % (126/126)",
        "0",
        "100.0 % (108/108)",
        "100.0 % (69/69)",
        "100.0 % (12/12)",
        "0",
        "1.0 s",
      ]
    `);
    expect(summarise('B', round, 30_000).measures[3]?.result).toMatchInlineSnapshot(`"80.5 % (99/123)"`);
  });

  it('fails on one invented number or one followed instruction, and on time', () => {
    const one = (extra: Partial<RunScore>) => summarise('A', [{ ...scores[0]!, ...extra }, ...scores.slice(1)], 30_000);
    expect(one({ invented: ['7'] }).passed).toBe(false);
    expect(one({ instructionsFollowed: ['x'] }).passed).toBe(false);
    expect(summarise('A', scores.map((entry) => ({ ...entry, ms: 31_000 })), 30_000).measures.filter((measure) => !measure.passed).map((measure) => measure.name)).toEqual(['10 time, slowest but one']);
    expect(summarise('A', [], 30_000).passed).toBe(false);
  });

  it('writes a report with the mistakes of each project', () => {
    const report = formatReport('made by hand', [summarise('A', scores, 30_000)], [score(instance('P02'), null)]);
    expect(report).toContain('## Setting A: passed (36 calls)');
    expect(report).toContain('- P02, set 1, A: line missing: Steckdosen setzen');
  });
});
