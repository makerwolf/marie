/** The cuts of a file with several documents (ADR-0066): what the dialog "Beleg teilen" holds and the ranges the command gets. Pages are 1-based and inclusive. */

export interface PageRange {
  readonly pageFrom: number;
  readonly pageTo: number;
}

export interface SplitState {
  /** The pages the receipt holds of the file now: the first and the last. */
  readonly first: number;
  readonly last: number;
  /** A cut after page n: page n and page n + 1 are no longer one document. */
  readonly cuts: ReadonlySet<number>;
  /** Pages marked as belonging to no receipt. */
  readonly left: ReadonlySet<number>;
}

/** The state a proposal (or no proposal: the whole range as one document) starts from. Pages the proposal does not name are left out. */
export function stateFromRanges(first: number, last: number, ranges: readonly PageRange[] | undefined): SplitState {
  const cuts = new Set<number>();
  const left = new Set<number>();
  if (ranges === undefined || ranges.length === 0) return { first, last, cuts, left };
  const named = new Set<number>();
  for (const range of ranges) {
    for (let page = Math.max(range.pageFrom, first); page <= Math.min(range.pageTo, last); page++) named.add(page);
    if (range.pageTo >= first && range.pageTo < last) cuts.add(range.pageTo);
  }
  for (let page = first; page <= last; page++) if (!named.has(page)) left.add(page);
  return { first, last, cuts, left };
}

/** The ranges the state stands for: runs of pages that are in and not cut apart. */
export function rangesOf(state: SplitState): PageRange[] {
  const ranges: { pageFrom: number; pageTo: number }[] = [];
  let open: { pageFrom: number; pageTo: number } | undefined;
  for (let page = state.first; page <= state.last; page++) {
    if (state.left.has(page)) {
      open = undefined;
      continue;
    }
    if (open === undefined) {
      open = { pageFrom: page, pageTo: page };
      ranges.push(open);
    } else open.pageTo = page;
    if (state.cuts.has(page)) open = undefined;
  }
  return ranges;
}

/** Whether the command accepts these ranges: two or more, or one that is smaller than what the receipt holds now. */
export function splitsAnything(state: SplitState): boolean {
  const ranges = rangesOf(state);
  if (ranges.length >= 2) return true;
  const only = ranges[0];
  return only !== undefined && (only.pageFrom > state.first || only.pageTo < state.last);
}

export function toggleCut(state: SplitState, after: number): SplitState {
  const cuts = new Set(state.cuts);
  if (cuts.has(after)) cuts.delete(after);
  else cuts.add(after);
  return { ...state, cuts };
}

export function toggleLeft(state: SplitState, page: number): SplitState {
  const left = new Set(state.left);
  if (left.has(page)) left.delete(page);
  else left.add(page);
  return { ...state, left };
}

/** "3–4" or "3". */
export function pagesText(range: PageRange): string {
  return range.pageFrom === range.pageTo ? String(range.pageFrom) : `${range.pageFrom}–${range.pageTo}`;
}

interface SplitReceiptLike {
  readonly files: readonly {
    readonly id: string;
    readonly mimeType: string;
    readonly role: string;
  }[];
  readonly extraction?: { readonly fileIds?: readonly string[] } | null;
}

/** The PDF files of a receipt that can be split: documents (role page), no attachments. */
export function splittableFiles<T extends SplitReceiptLike['files'][number]>(files: readonly T[]): T[] {
  return files.filter((file) => file.mimeType === 'application/pdf' && file.role === 'page');
}

/** The file a proposal of the first reading speaks about: the PDF the run read, else the first one. */
export function proposalFileOf<T extends SplitReceiptLike['files'][number]>(receipt: Omit<SplitReceiptLike, 'files'> & { readonly files: readonly T[] }): T | undefined {
  const candidates = splittableFiles(receipt.files);
  const read = receipt.extraction?.fileIds ?? [];
  return candidates.find((file) => read.includes(file.id)) ?? candidates[0];
}

/** The documents the first reading found in one file (ADR-0066), or none: only a reading by rules or model has them, an e-invoice reading does not. */
export function documentRangesOf(extraction: object | null | undefined): PageRange[] | undefined {
  if (extraction === null || extraction === undefined || !('documentRanges' in extraction)) return undefined;
  const ranges = (extraction as { documentRanges?: PageRange[] }).documentRanges;
  return ranges === undefined || ranges.length < 2 ? undefined : ranges;
}
