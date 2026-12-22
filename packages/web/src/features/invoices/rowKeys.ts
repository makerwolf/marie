import type { KeyboardEvent } from 'react';

/** Arrows move between the invoices of a table, as in the receipt list; Enter opens (they are links). */
export function onRowKeys(event: KeyboardEvent<HTMLTableSectionElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
  const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-invoice-link]')];
  if (links.length === 0) return;
  const index = links.findIndex((link) => link === document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), links.length - 1);
  event.preventDefault();
  links[next]?.focus();
}
