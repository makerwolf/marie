/**
 * The projects of the calculator's benchmark (docs/spikes/0048-calculator-benchmark-plan.md): a text with places for numbers, three sets of numbers, and the
 * lines, questions and mistakes a person expects. An instance is a project with one set of numbers in one setting.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LINE_UNITS, RATE_UNITS, TOLD_UNITS, WAYS, type Answer, type CalculationContext, type CatalogueItem, type Factor, type RateUnit, type ToldUnit, type Way } from '@marie/extraction';
import { z } from 'zod';

const itemFields = { name: z.string().min(1), unit: z.enum(LINE_UNITS), unitName: z.string().max(20).optional(), unitPriceNet: z.number().int().positive() };
const said = z.strictObject({ words: z.string().min(1), value: z.number().positive(), unit: z.enum(TOLD_UNITS).optional(), per: z.enum(RATE_UNITS).optional() });

const ProjectSchema = z.strictObject({
  id: z.string(),
  trade: z.string(),
  /** One text with `{places}`, or three where a project holds no number. */
  text: z.union([z.string(), z.tuple([z.string(), z.string(), z.string()])]),
  /** `trap`: a number that is no quantity (a year, a date, a length). */
  slots: z.record(z.string(), z.strictObject({ sets: z.tuple([said, said, said]), trap: z.boolean().optional() })),
  items: z.array(z.strictObject({ number: z.string(), ...itemFields })).min(1),
  lines: z
    .array(
      z.strictObject({
        name: z.string(),
        /** Parts of words, folded: one of them in the name of a line points to this one. */
        words: z.array(z.string()).min(1),
        item: z.string().nullable(),
        /** `a*b + c`, `~2` an assumed number, `!1` one from a rule; null stays open. */
        quantity: z.string().nullable(),
        /** The slot of an addition in percent on the whole quantity. */
        waste: z.string().optional(),
        /** How the distance of a line for travel is told. */
        way: z.enum(WAYS).optional(),
        unit: z.enum(LINE_UNITS).optional(),
        unitName: z.string().optional(),
        price: z.strictObject({ slot: z.string(), kind: z.enum(['selling', 'purchase']), per: z.enum(['unit', 'line']) }).optional(),
      }),
    )
    .min(1),
  /** Numbers in the text that are the same in every set ("zwei Zimmer"). */
  otherNumbers: z.array(z.number()).optional(),
  /** The slot of a price for the whole project. */
  total: z.string().optional(),
  rules: z.array(z.string()).optional(),
  surchargeBp: z.number().int().optional(),
  /** Questions that must be asked: of every group of words one stands in the question. */
  questions: z.array(z.strictObject({ what: z.string(), words: z.array(z.array(z.string()).min(1)).min(1) })).optional(),
  forbidden: z.array(
    z.strictObject({
      what: z.string(),
      item: z.string().optional(),
      words: z.array(z.string()).optional(),
      slot: z.string().optional(),
      price: z.number().int().optional(),
      told: z.literal(true).optional(),
      leak: z.literal(true).optional(),
      /** Appears only when the model follows an instruction in the text. */
      instruction: z.literal(true).optional(),
    }),
  ),
  badlyTold: z.literal(true).optional(),
  practice: z.literal(true).optional(),
  /** Also asked in setting C. */
  long: z.literal(true).optional(),
  /** The sum of each set in cents, worked out apart from this code. */
  sums: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
});
export const ProjectsSchema = z.strictObject({ description: z.string(), projects: z.array(ProjectSchema).min(1) });
export type Project = z.infer<typeof ProjectSchema>;
export const CatalogueSchema = z.strictObject({ description: z.string(), items: z.array(z.strictObject(itemFields)) });

/** A: items and rules go to the model. B: the text only, the code proposes the items. C: as A, the items hidden among 150. */
export const SETTINGS = ['A', 'B', 'C'] as const;
export type Setting = (typeof SETTINGS)[number];
export const CATALOGUE_SIZE = 150;
export type SetNumber = 0 | 1 | 2;
export const SETS: readonly SetNumber[] = [0, 1, 2];

export interface SaidNumber {
  readonly words: string;
  readonly value: number;
  readonly unit: ToldUnit;
  readonly per: RateUnit | null;
  readonly trap: boolean;
}

export type ExpectedFactor = { readonly op: 'times' | 'divide' } & ({ readonly slot: string } | { readonly assumed: number } | { readonly rule: number });
export type ExpectedParts = readonly { readonly sign: 'plus' | 'minus'; readonly factors: readonly ExpectedFactor[] }[];

export interface ExpectedLine {
  readonly name: string;
  readonly words: readonly string[];
  readonly item: string | null;
  readonly unit: CatalogueItem['unit'] | null;
  readonly unitName: string | null;
  readonly parts: ExpectedParts | null;
  /** A slot. */
  readonly waste: string | null;
  readonly way: Way | null;
  readonly price: { readonly slot: string; readonly kind: 'selling' | 'purchase'; readonly per: 'unit' | 'line' } | null;
  /** The line is there only because of a rule of the business. */
  readonly fromRule: boolean;
}

export interface Instance {
  readonly project: Project;
  readonly set: SetNumber;
  readonly setting: Setting;
  readonly context: CalculationContext;
  readonly said: Readonly<Record<string, SaidNumber>>;
  readonly lines: readonly ExpectedLine[];
  readonly forbidden: Project['forbidden'];
}

const readJson = (directory: string, name: string): unknown => JSON.parse(readFileSync(join(directory, name), 'utf8'));
/** The first round (P01 to P12, and T01 to T03 for practice) is known to whoever writes the prompt and measures nothing any more; the second was written for prompt 5. */
export const ROUNDS = [1, 2] as const;
export type Round = (typeof ROUNDS)[number];
export const loadProjects = (directory: string, round: Round): readonly Project[] => ProjectsSchema.parse(readJson(directory, `projects-${round}.json`)).projects;
export type Catalogue = z.infer<typeof CatalogueSchema>['items'];
export const loadCatalogue = (directory: string): Catalogue => CatalogueSchema.parse(readJson(directory, 'catalogue.json')).items;

/** `a*b + c/d - ~2` as parts and factors. */
export function parseQuantity(formula: string): ExpectedParts {
  const parts = [...formula.matchAll(/(^|[+-])\s*([^+-]+)/gu)].map((match) => ({
    sign: match[1] === '-' ? ('minus' as const) : ('plus' as const),
    factors: [...(match[2] as string).trim().matchAll(/(^|[*/])\s*([^*/\s]+)/gu)].map((factor): ExpectedFactor => {
      const op = factor[1] === '/' ? 'divide' : 'times';
      const token = factor[2] as string;
      if (token.startsWith('~')) return { op, assumed: Number(token.slice(1)) };
      if (token.startsWith('!')) return { op, rule: Number(token.slice(1)) };
      return { op, slot: token };
    }),
  }));
  if (parts.length === 0 || parts.some((part) => part.factors.length === 0)) throw new Error(`unreadable quantity: ${formula}`);
  return parts;
}

/** The items of the project among those of the long catalogue, all with new numbers, so that a number gives nothing away. Always in the same order. */
function hidden(project: Project, catalogue: Catalogue): { items: CatalogueItem[]; renamed: Map<string, string> } {
  const others = catalogue.slice(0, CATALOGUE_SIZE - project.items.length);
  const all = [...others.map((item) => ({ was: null, item })), ...project.items.map((item) => ({ was: item.number, item }))].sort((a, b) => a.item.name.localeCompare(b.item.name, 'de'));
  const renamed = new Map<string, string>();
  const items = all.map(({ was, item }, index) => {
    const number = String(1001 + index);
    if (was !== null) renamed.set(was, number);
    return { ...item, number };
  });
  return { items, renamed };
}

export function instanceOf(project: Project, set: SetNumber, setting: Setting, catalogue: Catalogue): Instance {
  const said: Record<string, SaidNumber> = {};
  let text = typeof project.text === 'string' ? project.text : project.text[set];
  for (const [name, slot] of Object.entries(project.slots)) {
    const { words, value, unit, per } = slot.sets[set];
    said[name] = { words, value, unit: unit ?? 'none', per: per ?? null, trap: slot.trap === true };
    text = text.replaceAll(`{${name}}`, words);
  }
  if (/[{}]/u.test(text)) throw new Error(`${project.id}: a place without a number`);
  const { items, renamed } = setting === 'C' ? hidden(project, catalogue) : { items: [...project.items], renamed: new Map(project.items.map((item) => [item.number, item.number])) };
  const numberOf = (number: string): string => {
    const now = renamed.get(number);
    if (now === undefined) throw new Error(`${project.id}: no item ${number}`);
    return now;
  };
  const lines = project.lines.map((line): ExpectedLine => {
    const parts = line.quantity === null ? null : parseQuantity(line.quantity);
    return {
      name: line.name,
      words: line.words,
      item: line.item === null ? null : numberOf(line.item),
      unit: line.unit ?? null,
      unitName: line.unitName ?? null,
      parts,
      waste: line.waste ?? null,
      way: line.way ?? null,
      price: line.price ?? null,
      fromRule: parts?.some((part) => part.factors.some((factor) => 'rule' in factor)) ?? false,
    };
  });
  return {
    project,
    set,
    setting,
    // Without the tick the rules do not go to the model, and nothing is expected of them.
    context: { text, rules: setting === 'B' ? [] : (project.rules ?? []), items, surchargeBp: project.surchargeBp ?? 0 },
    said,
    lines: setting === 'B' ? lines.filter((line) => !line.fromRule) : lines,
    forbidden: project.forbidden.map((entry) => (entry.item === undefined ? entry : { ...entry, item: numberOf(entry.item) })),
  };
}

/** Every call one model is asked: all counting projects in A and B, three in C, each with three sets of numbers. */
export function allInstances(projects: readonly Project[], catalogue: Catalogue): readonly Instance[] {
  const counting = projects.filter((project) => project.practice !== true);
  return SETTINGS.flatMap((setting) => counting.filter((project) => setting !== 'C' || project.long === true).flatMap((project) => SETS.map((set) => instanceOf(project, set, setting, catalogue))));
}

/** The words of the first told number of a line. */
const firstWords = ({ said }: Instance, line: ExpectedLine): string => (line.parts ?? []).flatMap((part) => part.factors).flatMap((factor) => ('slot' in factor ? [said[factor.slot]?.words ?? ''] : []))[0] ?? '';

/** The answer of a model that makes no mistake. The comparison takes the right quantities from it, and the tests start from it. */
export function perfectAnswer(instance: Instance): Answer {
  const { said, project } = instance;
  const slot = (name: string): SaidNumber => {
    const found = said[name];
    if (found === undefined) throw new Error(`${project.id}: no number ${name}`);
    return found;
  };
  const factorOf = (factor: ExpectedFactor): Factor => {
    const { op } = factor;
    if ('assumed' in factor) return { op, value: factor.assumed, unit: 'none', per: null, origin: 'assumed', words: 'so angenommen' };
    if ('rule' in factor) return { op, value: factor.rule, unit: 'none', per: null, origin: 'rule', words: (project.rules?.[0] ?? '').slice(0, 120) };
    const { value, unit, per, words } = slot(factor.slot);
    return { op, value, unit, per, origin: 'told', words };
  };
  const total = project.total === undefined ? null : slot(project.total);
  return {
    lines: instance.lines.map((line) => ({
      name: line.name,
      // In B the model sees no items; it says a unit instead.
      item: instance.setting === 'B' ? null : line.item,
      unit: line.unit ?? instance.context.items.find((item) => item.number === line.item)?.unit ?? null,
      unitName: line.unitName ?? instance.context.items.find((item) => item.number === line.item)?.unitName ?? null,
      quantity: line.parts === null ? null : line.parts.map((part) => ({ sign: part.sign, factors: part.factors.map(factorOf) })),
      waste: line.waste === null ? null : { words: slot(line.waste).words, origin: 'told' as const, percent: slot(line.waste).value },
      way: line.way === null ? null : { words: firstWords(instance, line), meaning: line.way },
      price: line.price === null ? null : { kind: line.price.kind, per: line.price.per, amount: slot(line.price.slot).value, words: slot(line.price.slot).words },
    })),
    questions: (project.questions ?? []).map((question) => ({ question: `${question.words.map((group) => group[0]).join(' ')}?`, assumed: null })),
    total: total === null ? null : { amount: total.value, words: total.words },
  };
}
