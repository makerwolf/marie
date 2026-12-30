import type { MessageKey } from '../../i18n';
import type { IconName } from '../../ui/Icon';

export type SettingsGroupId = 'company' | 'bank' | 'data' | 'account';

export const SETTINGS_GROUPS: readonly SettingsGroupId[] = ['company', 'bank', 'data', 'account'];

export interface SettingsRow {
  readonly id: string;
  readonly group: SettingsGroupId;
  /** `link` leads to a page; `setup` is the one row with a button (the dismissed set-up list). */
  readonly kind: 'link' | 'setup';
  readonly title: MessageKey;
  readonly description: MessageKey;
  /** Words (both languages) that find the row besides its title and description. */
  readonly keywords: MessageKey;
  readonly icon: IconName;
  readonly to?: string;
  readonly testId?: string;
  /** The scope a person needs to see the row; none means everybody. */
  readonly scope?: string;
}

/** Every row of the overview, in the order of its group. The hub, the search and the tests read this one list. */
export const SETTINGS_ROWS: readonly SettingsRow[] = [
  { id: 'company', group: 'company', kind: 'link', title: 'company.title', description: 'hub.row.company', keywords: 'hub.keywords.company', icon: 'building', to: '/settings/company', testId: 'company-link' },
  { id: 'layouts', group: 'company', kind: 'link', title: 'layouts.title', description: 'hub.row.layouts', keywords: 'hub.keywords.layouts', icon: 'layout', to: '/settings/layouts', testId: 'layouts-link' },
  { id: 'calculator', group: 'company', kind: 'link', title: 'calcSetup.title', description: 'hub.row.calculator', keywords: 'hub.keywords.calculator', icon: 'calculator', to: '/settings/calculator', testId: 'calculator-link', scope: 'estimates:read' },
  { id: 'categories', group: 'company', kind: 'link', title: 'categories.title', description: 'hub.row.categories', keywords: 'hub.keywords.categories', icon: 'tag', to: '/settings/categories', testId: 'categories-link', scope: 'ledger:read' },
  { id: 'vehicles', group: 'company', kind: 'link', title: 'vehicles.title', description: 'hub.row.vehicles', keywords: 'hub.keywords.vehicles', icon: 'car', to: '/settings/vehicles', testId: 'vehicles-link', scope: 'ledger:read' },
  { id: 'members', group: 'company', kind: 'link', title: 'members.title', description: 'hub.row.members', keywords: 'hub.keywords.members', icon: 'contacts', to: '/settings/members', testId: 'members-link', scope: 'members:read' },
  { id: 'bank-accounts', group: 'bank', kind: 'link', title: 'bankAccounts.title', description: 'hub.row.bankAccounts', keywords: 'hub.keywords.bankAccounts', icon: 'bank', to: '/settings/bank-accounts', testId: 'bank-accounts-link', scope: 'bank:read' },
  { id: 'bank-fetch', group: 'bank', kind: 'link', title: 'bankKey.title', description: 'hub.row.bankFetch', keywords: 'hub.keywords.bankFetch', icon: 'refresh', to: '/settings/bank-fetch', testId: 'bank-fetch-link', scope: 'bank_fetch_key:read' },
  { id: 'extraction', group: 'bank', kind: 'link', title: 'extractionSetup.title', description: 'hub.row.extraction', keywords: 'hub.keywords.extraction', icon: 'scan', to: '/settings/extraction', testId: 'extraction-link', scope: 'receipts:read' },
  { id: 'mail', group: 'bank', kind: 'link', title: 'mail.title', description: 'hub.row.mail', keywords: 'hub.keywords.mail', icon: 'mail', to: '/settings/mail', testId: 'mail-link', scope: 'mail_settings:read' },
  { id: 'import', group: 'data', kind: 'link', title: 'import.title', description: 'hub.row.import', keywords: 'hub.keywords.import', icon: 'inbox', to: '/settings/import', testId: 'import-link', scope: 'import:read' },
  { id: 'opening-balances', group: 'data', kind: 'link', title: 'opening.title', description: 'hub.row.opening', keywords: 'hub.keywords.opening', icon: 'scale', to: '/settings/opening-balances', testId: 'opening-balances-link', scope: 'bank:read' },
  { id: 'handover', group: 'data', kind: 'link', title: 'handover.title', description: 'hub.row.handover', keywords: 'hub.keywords.handover', icon: 'archive', to: '/handover', testId: 'handover-link', scope: 'handover:export' },
  { id: 'booking-file', group: 'data', kind: 'link', title: 'bookingFile.title', description: 'hub.row.bookingFile', keywords: 'hub.keywords.bookingFile', icon: 'list', to: '/booking-file', testId: 'booking-file-link', scope: 'handover:export' },
  { id: 'backup', group: 'data', kind: 'link', title: 'backup.title', description: 'hub.row.backup', keywords: 'hub.keywords.backup', icon: 'database', to: '/settings/backup', testId: 'backup-link' },
  { id: 'update', group: 'data', kind: 'link', title: 'update.title', description: 'hub.row.update', keywords: 'hub.keywords.update', icon: 'refresh', to: '/settings/update', testId: 'update-link' },
  { id: 'access-log', group: 'data', kind: 'link', title: 'accessLog.title', description: 'hub.row.accessLog', keywords: 'hub.keywords.accessLog', icon: 'eye', to: '/settings/access-log', testId: 'access-log-link', scope: 'file_access:read' },
  { id: 'setup-list', group: 'data', kind: 'setup', title: 'setup.title', description: 'setup.settings.lead', keywords: 'hub.keywords.setup', icon: 'list', testId: 'setup-list-row', scope: 'setup:write' },
  { id: 'account', group: 'account', kind: 'link', title: 'hub.row.account.title', description: 'hub.row.account', keywords: 'hub.keywords.account', icon: 'user', to: '/settings/account', testId: 'account-link' },
  { id: 'appearance', group: 'account', kind: 'link', title: 'settings.prefs.title', description: 'hub.row.appearance', keywords: 'hub.keywords.appearance', icon: 'palette', to: '/settings/appearance', testId: 'appearance-link' },
  { id: 'security', group: 'account', kind: 'link', title: 'hub.row.security.title', description: 'hub.row.security', keywords: 'hub.keywords.security', icon: 'lock', to: '/settings/security', testId: 'security-link' },
  { id: 'sessions', group: 'account', kind: 'link', title: 'hub.row.sessions.title', description: 'hub.row.sessions', keywords: 'hub.keywords.sessions', icon: 'devices', to: '/settings/sessions', testId: 'sessions-link' },
];

/** Lower case without accents, so "Eroffnung" and "EROFFNUNG" find "Eröffnung". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export interface ShownGroup {
  readonly group: SettingsGroupId;
  readonly rows: readonly SettingsRow[];
}

/**
 * The groups a person sees: rows they may open (by scope; the set-up row only while the list is dismissed), narrowed by the
 * search words (all of them must occur in title, description or keywords). A group without rows is left out.
 */
export function shownGroups(args: { scopes: readonly string[]; setupDismissed: boolean; query: string; text: (key: MessageKey) => string }): readonly ShownGroup[] {
  const words = fold(args.query).split(/\s+/u).filter((word) => word !== '');
  const visible = SETTINGS_ROWS.filter((row) => (row.scope === undefined || args.scopes.includes(row.scope)) && (row.kind !== 'setup' || args.setupDismissed));
  const found = visible.filter((row) => {
    if (words.length === 0) return true;
    const haystack = fold(`${args.text(row.title)} ${args.text(row.description)} ${args.text(row.keywords)}`);
    return words.every((word) => haystack.includes(word));
  });
  return SETTINGS_GROUPS.map((group) => ({ group, rows: found.filter((row) => row.group === group) })).filter((entry) => entry.rows.length > 0);
}
