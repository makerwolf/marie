import { extraHeadingId, type PageFrame, type Problem } from './model';

/**
 * The sections of the layout editor's panel and what ties them to the page: an element's frame belongs to one section, a problem's path
 * to one section. A section is `page`, `type`, `paper`, `following`, `logo`, `contact`, `address`, `info`, `title`, `text`, `table`,
 * `totals`, `payment`, `footer`, `extra:<id>` (one per further element), `extrasAdd`, `guides` or `versions`.
 */
export type SectionId = string;

/** The frame of an element as the selection knows it: its element, and the column (footer) or the id (further element). */
export interface FrameRef {
  readonly element: string;
  readonly index?: number;
  readonly id?: string;
}

/** What is selected: the open section of the panel and, when a frame was chosen on the page, that frame, or, in the section `guides`, one guide (its index in the layout's list). One selection for both: only one thing at a time. */
export interface Selection {
  readonly section: SectionId;
  readonly frame?: FrameRef;
  readonly guide?: number;
}

export const EXTRA_PREFIX = 'extra:';
export const extraSection = (id: string): SectionId => `${EXTRA_PREFIX}${id}`;
/** The id of the heading button of a section (the old `layout-g-*` ids stay for the fixed sections). */
export const headingIdOf = (section: SectionId): string => (section.startsWith(EXTRA_PREFIX) ? extraHeadingId(section.slice(EXTRA_PREFIX.length)) : `layout-g-${section}`);
export const bodyIdOf = (section: SectionId): string => `${headingIdOf(section)}-body`;

const SECTION_OF_ELEMENT: Readonly<Record<string, SectionId>> = {
  logo: 'logo',
  contact: 'contact',
  returnAddress: 'address',
  addressField: 'address',
  infoBlock: 'info',
  title: 'title',
  text: 'text',
  totals: 'totals',
  table: 'table',
  payment: 'payment',
  paymentCode: 'payment',
  footerColumn: 'footer',
};

/** The elements that have a frame on the page and a section in the panel. */
export const isFrameElement = (element: string): boolean => element === 'extra' || SECTION_OF_ELEMENT[element] !== undefined;

export const frameRefOf = (frame: Pick<PageFrame, 'element' | 'index' | 'id'>): FrameRef => ({ element: frame.element, ...(frame.index !== undefined && { index: frame.index }), ...(frame.id !== undefined && { id: frame.id }) });

export function sectionOfFrame(frame: FrameRef): SectionId | undefined {
  if (frame.element === 'extra') return frame.id === undefined ? undefined : extraSection(frame.id);
  return SECTION_OF_ELEMENT[frame.element];
}

export const sameFrame = (a: FrameRef, b: FrameRef): boolean => a.element === b.element && a.index === b.index && a.id === b.id;

/** A frame is highlighted when it is the chosen one, or, when a section was opened by its heading, when it belongs to that section. */
export function frameSelected(selection: Selection | undefined, frame: FrameRef): boolean {
  if (selection === undefined || sectionOfFrame(frame) !== selection.section) return false;
  return selection.frame === undefined || sameFrame(selection.frame, frame);
}

const SECTION_OF_BLOCK: Readonly<Record<string, SectionId>> = {
  businessName: 'logo',
  contact: 'contact',
  returnAddress: 'address',
  recipient: 'address',
  infoBlock: 'info',
  title: 'title',
  text: 'text',
  table: 'table',
  totals: 'totals',
  payment: 'payment',
  footer: 'footer',
};

/** The section a path of the server's check belongs to (`letterhead.logo.widthMm` → `logo`), or undefined for a path no section holds. */
export function sectionOfPath(path: string, extraIds: readonly string[]): SectionId | undefined {
  const at = (prefix: string): boolean => path === prefix || path.startsWith(`${prefix}.`);
  const extra = /^extras\.(\d+)(?:\.|$)/u.exec(path);
  if (extra !== null) {
    const id = extraIds[Number(extra[1])];
    return id === undefined ? 'extrasAdd' : extraSection(id);
  }
  if (at('extras')) return 'extrasAdd';
  const block = /^type\.sizes\.([^.]+)/u.exec(path);
  if (block !== null) return SECTION_OF_BLOCK[block[1]!] ?? 'type';
  if (at('type')) return 'type';
  if (at('page')) return 'page';
  if (path.startsWith('letterPaper')) return 'paper';
  if (at('followingPages')) return 'following';
  if (at('letterhead.contact')) return 'contact';
  if (at('letterhead')) return 'logo';
  if (at('addressField')) return 'address';
  if (at('infoBlock')) return 'info';
  if (at('table') || at('deviations')) return 'table';
  if (at('payment')) return 'payment';
  if (at('footer')) return 'footer';
  if (at('guides')) return 'guides';
  return undefined;
}

export type Mark = 'error' | 'hint';

/** Per section: `error` when an error of the server's check lies in it, else `hint` when a warning does. */
export function marksOf(problems: readonly Problem[], extraIds: readonly string[]): ReadonlyMap<SectionId, Mark> {
  const marks = new Map<SectionId, Mark>();
  for (const problem of problems) {
    const section = sectionOfPath(problem.path, extraIds);
    if (section === undefined) continue;
    if (problem.severity !== 'warning') marks.set(section, 'error');
    else if (!marks.has(section)) marks.set(section, 'hint');
  }
  return marks;
}
