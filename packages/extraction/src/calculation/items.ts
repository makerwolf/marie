/**
 * Which item of the catalogue the name of a line means, by the words alone. Used when the model was not allowed to see the items (ADR-0079 section 6).
 * It proposes one only when the words clearly point to it; the person picks otherwise.
 */
import type { LineUnit } from './answer.js';
import { foldText } from './numbers.js';

export interface CatalogueItem {
  readonly number: string;
  readonly name: string;
  readonly unit: LineUnit;
  readonly unitName?: string | null | undefined;
  /** In cents. */
  readonly unitPriceNet: number;
  /** For the model only, where the person lets it see the descriptions. */
  readonly description?: string | null | undefined;
}

const IGNORED = new Set(['und', 'mit', 'fur', 'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'von', 'vom', 'zum', 'zur', 'bis', 'inkl', 'the', 'and', 'for', 'with', 'per', 'pro', 'neu', 'neue', 'neuer', 'new']);

const wordsOf = (text: string): string[] => (foldText(text).match(/\p{L}{3,}/gu) ?? []).filter((word) => !IGNORED.has(word));

/** The same word in another form ("Steckdosen", "Steckdose") or a compound that holds the other ("Sockelleisten", "Leisten"). */
function alike(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let same = 0;
  while (same < short.length && short[same] === long[same]) same += 1;
  if (same >= 4 && short.length - same <= 2 && long.length - same <= 3) return 1;
  const stem = short.replace(/(?:en|er|es|e|n|s)$/u, '');
  return stem.length >= 5 && long.includes(stem) ? 0.7 : 0;
}

function score(name: readonly string[], item: readonly string[]): number {
  if (name.length === 0 || item.length === 0) return 0;
  const sum = (from: readonly string[], to: readonly string[]): number => from.reduce((total, word) => total + Math.max(0, ...to.map((other) => alike(word, other))), 0);
  return (sum(name, item) + sum(item, name)) / (name.length + item.length);
}

/** How much two names say the same, from 0 to 1, whatever the order of their words. */
export const likeness = (a: string, b: string): number => score(wordsOf(a), wordsOf(b));

/** The items that go to a model when there are more than it should read: those that share most words with the text, in the order of the catalogue. */
export function pickItems<T extends { readonly name: string }>(text: string, items: readonly T[], limit: number): readonly T[] {
  if (items.length <= limit) return items;
  const said = [...new Set(wordsOf(text))];
  const ranked = items.map((item, place) => {
    const words = wordsOf(item.name);
    return { item, place, shared: words.reduce((sum, word) => sum + Math.max(0, ...said.map((other) => alike(word, other))), 0) / Math.max(1, words.length) };
  });
  return ranked
    .sort((a, b) => b.shared - a.shared || a.place - b.place)
    .slice(0, limit)
    .sort((a, b) => a.place - b.place)
    .map(({ item }) => item);
}

export function proposeItem(name: string, unit: LineUnit | null, items: readonly CatalogueItem[]): CatalogueItem | null {
  const wanted = wordsOf(name);
  const ranked = items
    // What stands after a comma is an addition ("Steckdose setzen, mit Material"): it helps, but its absence does not count against the item.
    .map((item) => ({ item, score: Math.max(score(wanted, wordsOf(item.name)), score(wanted, wordsOf(item.name.split(',')[0] as string))) + (unit !== null && unit === item.unit ? 0.05 : 0) }))
    .sort((a, b) => b.score - a.score);
  const [first, second] = ranked;
  if (first === undefined || first.score < 0.5) return null;
  return second !== undefined && first.score - second.score < 0.03 ? null : first.item;
}
