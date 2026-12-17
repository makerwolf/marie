import { useMemo, useRef } from 'react';

interface Anchor {
  id: string;
  index: number;
  top: number;
}

const rowsOf = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-bank-row]'));

function measure(row: HTMLElement, rows: HTMLElement[]): Anchor {
  return { id: row.dataset['txId'] ?? '', index: rows.indexOf(row), top: row.getBoundingClientRect().top };
}

/**
 * Keeps the list where it is when the address changes (the router would scroll to the top): a row is remembered with
 * its place in the viewport, and `restore` moves the window by what is left of the difference once the page has changed.
 * A row that has left the list is replaced by the one now at its index.
 */
export function useRowAnchor() {
  const anchor = useRef<Anchor | null>(null);
  const pending = useRef(false);
  const seen = useRef(-1);
  return useMemo(() => {
    const rowAt = (a: Anchor, rows: HTMLElement[]): HTMLElement | undefined => rows.find((row) => row.dataset['txId'] === a.id) ?? rows[Math.min(a.index, rows.length - 1)];
    const correct = (): boolean => {
      const a = anchor.current;
      const rows = rowsOf();
      const row = a === null ? undefined : rowAt(a, rows);
      if (a === null || row === undefined) return false;
      const delta = row.getBoundingClientRect().top - a.top;
      if (delta !== 0) window.scrollBy(0, delta);
      return true;
    };
    return {
      /** The row with this id, before the page changes. */
      remember(id: string): void {
        const rows = rowsOf();
        const row = rows.find((candidate) => candidate.dataset['txId'] === id);
        if (row === undefined) return;
        anchor.current = measure(row, rows);
        pending.current = true;
      },
      /** Notes the index of the selected row while it is in the list, for when it has left it. */
      track(selectedId: string | undefined): void {
        const index = rowsOf().findIndex((row) => row.dataset['txId'] === selectedId);
        if (index >= 0) seen.current = index;
      },
      /** The selected row if it is in view, else the first row in view; returns the selected row's index (last seen if gone). */
      rememberForClose(selectedId: string | undefined): number {
        const rows = rowsOf();
        const inView = (row: HTMLElement): boolean => {
          const rect = row.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < window.innerHeight;
        };
        const selected = rows.find((row) => row.dataset['txId'] === selectedId);
        const row = selected !== undefined && inView(selected) ? selected : rows.find(inView);
        if (row !== undefined) {
          anchor.current = measure(row, rows);
          pending.current = true;
        }
        return selected === undefined ? seen.current : rows.indexOf(selected);
      },
      /** Call in a layout effect after the page changed; waits while the rows are not there. */
      restore(): void {
        if (!pending.current || !correct()) return;
        pending.current = false;
        // A browser that anchors by itself may have moved the page meanwhile: correct what is left, once.
        requestAnimationFrame(() => void correct());
      },
      /** The row that holds focus after closing: the same one, the one now at its index, else none. */
      rowAfterClose(id: string | undefined, index: number): HTMLElement | undefined {
        const rows = rowsOf();
        return rows.find((row) => row.dataset['txId'] === id) ?? (index >= 0 ? rows[Math.min(index, rows.length - 1)] : undefined);
      },
    };
  }, []);
}

export type RowAnchor = ReturnType<typeof useRowAnchor>;
