import type { Role } from '../api/auth';
import type { MessageKey } from '../i18n';
import type { IconName } from '../ui/Icon';

/**
 * The areas of the app (ADR-0018), in three groups that the navigation separates: what one works on every day (in the
 * order of the work: estimate, invoice, receipt, bank; then what waits for a decision), the records those produce
 * (journal, VAT, contacts), and the system around them (connected agents, settings). A new area is one entry here plus
 * one route in router.tsx.
 */
export type NavGroup = 'work' | 'records' | 'system';

export interface NavItem {
  readonly id: 'overview' | 'receipts' | 'bank' | 'invoices' | 'estimates' | 'calculator' | 'approvals' | 'inquiries' | 'journal' | 'yearEnd' | 'private' | 'assets' | 'vat' | 'contacts' | 'items' | 'agents' | 'settings';
  readonly to: '/' | '/receipts' | '/bank' | '/invoices' | '/estimates' | '/calculator' | '/approvals' | '/inquiries' | '/journal' | '/year-end' | '/private' | '/assets' | '/vat' | '/contacts' | '/items' | '/agents' | '/settings';
  readonly label: MessageKey;
  readonly icon: IconName;
  readonly group: NavGroup;
  /** Second key of the `g` then key shortcut. */
  readonly chord: string;
  /** The area is only offered to people who hold this scope. */
  readonly scope?: string;
  /** Roles that never get this area (approvals are decided by people who may change the books). */
  readonly hiddenFor?: readonly Role[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'overview', to: '/', label: 'nav.overview', icon: 'overview', group: 'work', chord: 'u' },
  { id: 'estimates', to: '/estimates', label: 'nav.estimates', icon: 'estimate', group: 'work', chord: 'o' },
  { id: 'calculator', to: '/calculator', label: 'nav.calculator', icon: 'calculator', group: 'work', chord: 'l', scope: 'estimates:read' },
  { id: 'invoices', to: '/invoices', label: 'nav.invoices', icon: 'invoice', group: 'work', chord: 'i' },
  { id: 'receipts', to: '/receipts', label: 'nav.receipts', icon: 'receipt', group: 'work', chord: 'r' },
  { id: 'bank', to: '/bank', label: 'nav.bank', icon: 'bank', group: 'work', chord: 'b', scope: 'bank:read' },
  { id: 'approvals', to: '/approvals', label: 'nav.approvals', icon: 'approvals', group: 'work', chord: 'a', scope: 'agents:read' },
  { id: 'inquiries', to: '/inquiries', label: 'nav.inquiries', icon: 'inquiry', group: 'work', chord: 'f', scope: 'inquiries:read' },
  { id: 'journal', to: '/journal', label: 'nav.journal', icon: 'journal', group: 'records', chord: 'j' },
  { id: 'assets', to: '/assets', label: 'nav.assets', icon: 'assets', group: 'records', chord: 'n', scope: 'ledger:read' },
  { id: 'yearEnd', to: '/year-end', label: 'nav.yearEnd', icon: 'yearEnd', group: 'records', chord: 'y', scope: 'ledger:read' },
  { id: 'private', to: '/private', label: 'nav.private', icon: 'private', group: 'records', chord: 'p', scope: 'ledger:read' },
  { id: 'vat', to: '/vat', label: 'nav.vat', icon: 'vat', group: 'records', chord: 'v' },
  { id: 'contacts', to: '/contacts', label: 'nav.contacts', icon: 'contacts', group: 'records', chord: 'k' },
  { id: 'items', to: '/items', label: 'nav.items', icon: 'items', group: 'records', chord: 't', scope: 'items:read' },
  { id: 'agents', to: '/agents', label: 'nav.agents', icon: 'agents', group: 'system', chord: 'c', scope: 'agents:read' },
  { id: 'settings', to: '/settings', label: 'nav.settings', icon: 'settings', group: 'system', chord: 's' },
];

export function navItemsFor(role: Role, scopes?: readonly string[]): readonly NavItem[] {
  return NAV_ITEMS.filter((item) => item.hiddenFor?.includes(role) !== true && (item.scope === undefined || scopes === undefined || scopes.includes(item.scope)));
}
