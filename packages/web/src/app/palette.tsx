import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * What the command palette lists. Today: navigation targets and a few actions of the shell. Screens and, later, the
 * command catalog contribute items with `usePaletteItems`; the palette itself does not know where they come from.
 *
 * Planned: a source that turns `COMMAND_META` (generated from the registry) into items with the risk class shown, so
 * that "Beleg buchen" or "USt-Voranmeldung vorbereiten" can be run from the keyboard. Items that need input open the
 * screen that asks for it; the palette never runs a command with guessed values.
 */
export interface PaletteItem {
  /** Stable and unique. */
  readonly id: string;
  readonly group: 'navigate' | 'action' | 'command';
  readonly label: string;
  /** Extra words that find the item (synonyms, the other language, the command name). */
  readonly keywords?: string;
  /** Shortcut or risk class shown at the right. */
  readonly hint?: string;
  readonly run: () => void;
}

interface PaletteValue {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly items: readonly PaletteItem[];
  readonly register: (source: string, items: readonly PaletteItem[]) => () => void;
}

const PaletteContext = createContext<PaletteValue | undefined>(undefined);

export function PaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<ReadonlyMap<string, readonly PaletteItem[]>>(new Map());
  const register = useCallback((source: string, items: readonly PaletteItem[]) => {
    setSources((current) => new Map(current).set(source, items));
    return () =>
      setSources((current) => {
        const next = new Map(current);
        next.delete(source);
        return next;
      });
  }, []);
  const items = useMemo(() => [...sources.values()].flat(), [sources]);
  const value = useMemo(() => ({ open, setOpen, items, register }), [open, items, register]);
  return <PaletteContext value={value}>{children}</PaletteContext>;
}

export function usePalette(): PaletteValue {
  const value = use(PaletteContext);
  if (value === undefined) throw new Error('usePalette needs a PaletteProvider.');
  return value;
}

/**
 * Contributes items to the palette while the calling component is mounted. The list may be a new array on every
 * render: the palette is only updated when an item's id, group, label, hint or keywords change, and `run` is always the latest.
 */
export function usePaletteItems(source: string, items: readonly PaletteItem[]): void {
  const { register } = usePalette();
  const latest = useRef(items);
  latest.current = items;
  const signature = items.map((item) => [item.id, item.group, item.label, item.hint ?? '', item.keywords ?? ''].join('\u0000')).join('\u0001');
  useEffect(
    () => register(source, latest.current.map((item) => ({ ...item, run: () => latest.current.find((candidate) => candidate.id === item.id)?.run() }))),
    // The signature stands for the items: see above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [register, source, signature],
  );
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Every word of the query must appear in the label or the keywords (letters and accents folded). Order of the items is kept. */
export function filterPalette(items: readonly PaletteItem[], query: string): readonly PaletteItem[] {
  const words = fold(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const haystack = fold(`${item.label} ${item.keywords ?? ''}`);
    return words.every((word) => haystack.includes(word));
  });
}
