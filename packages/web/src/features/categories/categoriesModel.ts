/** The model of the page "Kategorien" (ADR-0052): which accounts are listed, how they are filtered and summed up. */
import type { CommandOutput } from '../../api/client';

export type CategoryAccount = CommandOutput<'account.list'>['accounts'][number];

/** The accounts of the page: expense accounts that are no system accounts, exactly those a default private share is allowed on. */
export function isCategory(account: Pick<CategoryAccount, 'kind' | 'systemRole'>): boolean {
  return account.kind === 'expense' && account.systemRole === null;
}

export function categoriesOf(accounts: readonly CategoryAccount[]): CategoryAccount[] {
  return accounts.filter(isCategory);
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const hasDefault = (account: Pick<CategoryAccount, 'defaultPrivateShareBp'>): boolean => account.defaultPrivateShareBp !== null && account.defaultPrivateShareBp !== undefined;

export const isOwn = (account: Pick<CategoryAccount, 'templateKey'>): boolean => account.templateKey === null;

export interface CategoryFilter {
  readonly query: string;
  readonly onlyWithDefault: boolean;
  readonly showArchived: boolean;
}

/** Every word of the query must be in the name or the key (letters and accents folded); archived ones only when asked for. */
export function filterCategories(categories: readonly CategoryAccount[], filter: CategoryFilter): CategoryAccount[] {
  const words = fold(filter.query).split(/\s+/u).filter(Boolean);
  return categories.filter((account) => {
    if (!account.active && !filter.showArchived) return false;
    if (filter.onlyWithDefault && !hasDefault(account)) return false;
    const haystack = fold(`${account.name} ${account.key}`);
    return words.every((word) => haystack.includes(word));
  });
}

export interface ArchivedSummary {
  readonly archived: number;
  readonly archivedWithDefault: number;
}

export function archivedSummary(categories: readonly CategoryAccount[]): ArchivedSummary {
  const archived = categories.filter((account) => !account.active);
  return { archived: archived.length, archivedWithDefault: archived.filter(hasDefault).length };
}

/** The first draft of a category's section: what is stored, as the text of the two inputs. */
export interface ShareDraft {
  readonly percent: string;
  readonly note: string;
}
