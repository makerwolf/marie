import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { callCommand, type CommandInput, type CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { commandQuery, useSession } from '../../api/hooks';

export type Calculation = CommandOutput<'calculation.get'>['calculation'];
export type Line = Calculation['lines'][number];
export type Part = NonNullable<NonNullable<Line['derivation']>['parts']>[number];
export type Factor = Part['factors'][number];
export type Change = Omit<CommandInput<'calculation.update'>, 'id' | 'expectedVersion'>;
export type LineChange = NonNullable<Change['lines']>[number];
export type Setting = CommandOutput<'calculation_settings.get'>;
export type Kind = Setting['send'][number];

export const KINDS: readonly Kind[] = ['item_names', 'item_descriptions', 'item_prices', 'rules', 'percentages'];

/** A line that is this much of the sum, among several, deserves a look: a model now and then takes a number many times too high (ADR-0079, second round of the benchmark). */
const LARGE_SHARE = 60;
const POLL_MS = 1500;

export const isAsking = (run: { readonly state: string } | null): boolean => run?.state === 'waiting' || run?.state === 'working';
export const isLarge = (line: Line, lines: readonly Line[]): boolean => lines.length >= 3 && line.shareOfSum !== null && line.shareOfSum >= LARGE_SHARE;

/** The setting of the calculator, for everybody who may read estimates. */
export const calculatorSettingQuery = () => commandQuery('calculation_settings.get', {}, 60_000);

/** The page is offered where a model can be asked; the owner always sees it, because the way to the setting is there (ADR-0079 section 7). */
export function useCalculatorOffered(): boolean {
  const session = useSession();
  const reads = session.scopes.includes('estimates:read');
  const { data } = useQuery({ ...calculatorSettingQuery(), enabled: reads });
  return reads && (session.organization.role === 'owner' || (data !== undefined && (data.state === 'on' || data.providerAvailable !== null)));
}

/** One calculation; while a model works on it, it is read again every moment. */
export function useCalculation(id: string) {
  return useQuery({ ...commandQuery('calculation.get', { id }, 0), refetchInterval: (query) => (isAsking(query.state.data?.calculation.run ?? null) ? POLL_MS : false) });
}

/** The line a person changed is not there any more: a new answer replaced it. */
export class LineGoneError extends Error {}

/**
 * Saves changes one after the other, each made from the calculation as it is then: the version belongs to the page, not to the field. When the answer of a model came in between,
 * the change is made once more from the new state; `change` returns undefined where its line is gone.
 */
export function useCalculationSaver(id: string) {
  const client = useQueryClient();
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<unknown>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const read = useCallback((): Calculation | undefined => client.getQueryData(commandQuery('calculation.get', { id }).queryKey)?.calculation, [client, id]);
  const store = useCallback(
    async (calculation: Calculation) => {
      const { queryKey } = commandQuery('calculation.get', { id });
      // An answer to an older question must not come after this one.
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, { calculation });
      void client.invalidateQueries({ queryKey: ['command', 'calculation.list'] });
    },
    [client, id],
  );
  /** Anything that changes the calculation, after what waits. True: done. */
  const exclusive = useCallback((task: () => Promise<void>): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      setPending((count) => count + 1);
      try {
        await task();
        setError(undefined);
        return true;
      } catch (problem) {
        setError(problem);
        return false;
      } finally {
        setPending((count) => count - 1);
      }
    };
    const next = chain.current.then(run);
    chain.current = next;
    return next;
  }, []);
  const save = useCallback(
    (change: (calculation: Calculation) => Change | undefined): Promise<boolean> =>
      exclusive(async () => {
        for (let attempt = 1; ; attempt += 1) {
          const current = read();
          const wanted = current === undefined ? undefined : change(current);
          if (current === undefined || wanted === undefined) throw new LineGoneError();
          try {
            await store((await callCommand('calculation.update', { id, expectedVersion: current.version, ...wanted })).calculation);
            return;
          } catch (problem) {
            if (attempt >= 3 || !(problem instanceof ApiError) || problem.code !== 'calculation_changed') throw problem;
            await client.fetchQuery({ ...commandQuery('calculation.get', { id }), staleTime: 0 });
          }
        }
      }),
    [client, exclusive, id, read, store],
  );
  const settled = useCallback(async (): Promise<Calculation | undefined> => {
    await chain.current;
    return read();
  }, [read]);
  return useMemo(() => ({ save, exclusive, store, settled, pending: pending > 0, error, clearError: () => setError(undefined) }), [save, exclusive, store, settled, pending, error]);
}
export type Saver = ReturnType<typeof useCalculationSaver>;

/** All lines in their order, one of them changed. */
export const withLine =
  (lineId: string, change: LineChange) =>
  (calculation: Calculation): Change | undefined =>
    calculation.lines.some((line) => line.id === lineId) ? { lines: calculation.lines.map((line) => ({ id: line.id, ...(line.id === lineId && change) })) } : undefined;

/** A line taken out, as a new one: what the person sees of it comes back, the way its quantity came about does not. */
export function asNewLine(line: Line): LineChange {
  return {
    name: line.name,
    ...(line.item !== null ? { itemId: line.item.id } : line.unit !== null && { unit: line.unit, unitName: line.unitName }),
    quantity: line.quantity,
    ...(line.priceFrom === 'bought' ? { purchasePrice: line.purchasePrice } : line.priceFrom !== 'item' && { unitPrice: line.unitPrice }),
    reserve: line.reserve,
  };
}

// --- what is typed and not saved ----------------------------------------------------------------------------------------

/** The fields that hold something the server does not have: the draft of an estimate waits for them. */
export const UnsavedContext = createContext<Set<string> | undefined>(undefined);

export function useUnsaved(unsaved: boolean): void {
  const fields = use(UnsavedContext);
  const id = useId();
  useEffect(() => {
    if (unsaved) fields?.add(id);
    return () => void fields?.delete(id);
  }, [fields, id, unsaved]);
}

// --- numbers as they are typed -------------------------------------------------------------------------------------------

/** `0`, `12,5`, `150 %` in basis points, up to 1000 %; undefined where it is none. An empty field is zero: no surcharge. */
export function parseRate(text: string): number | undefined {
  const trimmed = text.replace(/\s|%/gu, '').replace(',', '.');
  if (trimmed === '') return 0;
  if (!/^\d{1,4}(\.\d{1,2})?$/u.test(trimmed)) return undefined;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return basisPoints > 100_000 ? undefined : basisPoints;
}

/** The rules of the text field: one per line; undefined where there are too many or one is too long. */
export function parseRules(text: string): readonly string[] | undefined {
  const rules = text.split('\n').map((rule) => rule.trim()).filter((rule) => rule !== '');
  return rules.length > 30 || rules.some((rule) => rule.length > 300) ? undefined : rules;
}

// --- the told text ---------------------------------------------------------------------------------------------------------

export interface Segment {
  readonly text: string;
  readonly marked: boolean;
}

/** The words the quantities were calculated from. */
export function wordsOf(lines: readonly Line[]): readonly string[] {
  return lines.flatMap((line) => [
    ...(line.derivation?.parts ?? []).flatMap((part) => part.factors.filter((factor) => factor.origin === 'told' && factor.doubt === null).map((factor) => factor.words)),
    ...(line.derivation?.waste?.origin === 'told' && line.derivation.waste.doubt === null ? [line.derivation.waste.words] : []),
  ]);
}

/** The text cut where told words begin and end. Words that do not stand in it letter by letter are left alone; the lines say what they are. */
export function segmentsOf(text: string, words: readonly string[]): readonly Segment[] {
  const marked = new Array<boolean>(text.length).fill(false);
  for (const told of new Set(words)) {
    const wanted = told.trim().split(/\s+/u).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+');
    if (wanted === '') continue;
    // A number inside a longer one, a word inside a word, is not what was quoted.
    for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${wanted}(?![\\p{L}\\p{N}])`, 'giu'))) marked.fill(true, match.index, match.index + match[0].length);
  }
  const segments: { text: string; marked: boolean }[] = [];
  let start = 0;
  for (let at = 1; at <= text.length; at += 1) {
    if (at < text.length && marked[at] === marked[start]) continue;
    segments.push({ text: text.slice(start, at), marked: marked[start] as boolean });
    start = at;
  }
  return text === '' ? [] : segments;
}
