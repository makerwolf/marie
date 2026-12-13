import type { ReactNode } from 'react';

/**
 * A filter of the page itself (ADR-0055): the toolbar puts `control` into its panel, counts it on the "Filter" button while `chip` is set
 * and shows `chip` as a chip with "×" that calls `onRemove`. The page keeps the meaning (URL, local state, command input).
 */
export interface ExtraFilter {
  readonly key: string;
  /** The field with its own label, as the panel shows it. */
  readonly control: ReactNode;
  /** The words of the chip while the filter is set; undefined while it is not. */
  readonly chip: string | undefined;
  readonly onRemove: () => void;
}
