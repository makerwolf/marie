import { useQuery } from '@tanstack/react-query';
import type { CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { descriptionDraftOf, plainOf } from '../../lib/descriptionText';
import { minorToInput } from '../../lib/moneyInput';

export type Item = CommandOutput<'item.list'>['items'][number];

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The active items for the line picker (an archived one is not offered), up to 200. Nothing is asked of a person who may not read items. */
export function useItemChoices(): { items: readonly Item[]; loading: boolean } {
  const canRead = useCan('items:read');
  const query = useQuery({ ...commandQuery('item.list', { limit: 200 }, 30_000), enabled: canRead });
  return { items: query.data?.items ?? [], loading: canRead && query.isPending };
}

/** Items whose number, name or description holds every word of the text, in the order of the list. */
export function matchItems(items: readonly Item[], text: string): readonly Item[] {
  const words = fold(text).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const haystack = fold(`${item.number ?? ''} ${item.name} ${plainOf(item.description)}`);
    return words.every((word) => haystack.includes(word));
  });
}

/** Net price in minor units to the gross price of a rate in basis points, rounded to the cent (half away from zero). */
export function grossFromNet(net: number, rateBp: number): number {
  const exact = (net * (10_000 + rateBp)) / 10_000;
  return Math.sign(exact) * Math.round(Math.abs(exact));
}

export interface ItemRowPatch {
  /** The item's name and description go into the line as two texts (ADR-0054); the description keeps its structure. */
  name: string;
  description: string;
  descriptionBase: string;
  descriptionRich: Item['description'];
  unit: Item['unit'];
  price?: string;
  accountId?: string;
  taxCodeKey?: string;
  itemId: string;
}

/**
 * What a line takes from an item, as the texts of a row. `rateBp` is the rate of the line's tax code; without it a gross
 * document keeps the price as it is (the net price must not stand in a gross field). The preferred tax code of the item is
 * taken only when the resolver offers it (`taxCodeOffered`).
 */
export function rowPatchFromItem(item: Item, options: { priceMode: 'net' | 'gross'; rateBp: number | undefined; locale: string; taxCodeOffered: boolean }): ItemRowPatch {
  const price = options.priceMode === 'gross' ? (options.rateBp === undefined ? undefined : grossFromNet(item.unitPriceNet, options.rateBp)) : item.unitPriceNet;
  const description = descriptionDraftOf(item.description);
  return {
    name: item.name,
    description: description.text,
    descriptionBase: description.base,
    descriptionRich: description.rich,
    unit: item.unit,
    ...(price !== undefined && { price: minorToInput(price, options.locale) }),
    ...(item.accountId !== null && { accountId: item.accountId }),
    ...(item.taxCodeKey !== null && options.taxCodeOffered && { taxCodeKey: item.taxCodeKey }),
    itemId: item.id,
  };
}
