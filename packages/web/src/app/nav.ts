import type { Role } from '../api/auth';
import type { MessageKey } from '../i18n';
import type { IconName } from '../ui/Icon';

/**
 * The areas of the app (ADR-0018). A new area is one entry here plus one route in router.tsx.
 */
export interface NavItem {
  readonly id: 'receipts' | 'approvals' | 'agents' | 'journal' | 'vat' | 'settings';
  readonly to: '/receipts' | '/approvals' | '/agents' | '/journal' | '/vat' | '/settings';
  readonly label: MessageKey;
  readonly icon: IconName;
  /** Second key of the `g` then key shortcut. */
  readonly chord: string;
  /** Roles that never get this area (approvals are decided by people who may change the books). */
  readonly hiddenFor?: readonly Role[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'receipts', to: '/receipts', label: 'nav.receipts', icon: 'receipt', chord: 'r' },
  { id: 'approvals', to: '/approvals', label: 'nav.approvals', icon: 'approvals', chord: 'a', hiddenFor: ['accountant_readonly'] },
  { id: 'agents', to: '/agents', label: 'nav.agents', icon: 'agents', chord: 'c', hiddenFor: ['accountant_readonly'] },
  { id: 'journal', to: '/journal', label: 'nav.journal', icon: 'journal', chord: 'j' },
  { id: 'vat', to: '/vat', label: 'nav.vat', icon: 'vat', chord: 'v' },
  { id: 'settings', to: '/settings', label: 'nav.settings', icon: 'settings', chord: 's' },
];

export function navItemsFor(role: Role): readonly NavItem[] {
  return NAV_ITEMS.filter((item) => item.hiddenFor?.includes(role) !== true);
}
