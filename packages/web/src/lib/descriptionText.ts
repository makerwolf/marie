/**
 * The description of a line or an item is formatted text (ADR-0054). Until the editor can show the formatting, a person edits its plain text. What they did not touch
 * must survive a save: formatting written by an agent stays, because the stored structure is sent back as it is while the text is unchanged. Only a changed text goes
 * to the server as a string (a paragraph per line).
 */
import { richTextToPlain, type RichText } from '@marie/richtext/plain';

export interface DescriptionDraft<T> {
  /** What the person sees and edits. */
  readonly text: string;
  /** The plain text of the stored structure when it was loaded. */
  readonly base: string;
  /** The stored structure. */
  readonly rich: T | null;
}

export const plainOf = (rich: RichText | null | undefined): string => richTextToPlain(rich);

export function descriptionDraftOf<T extends RichText>(rich: T | null | undefined): DescriptionDraft<T> {
  const text = plainOf(rich);
  return { text, base: text, rich: rich ?? null };
}

/** The description to send: the stored structure while the text is as loaded, else the new text; `null` for none. */
export function descriptionPayload<T>(draft: DescriptionDraft<T>): T | string | null {
  if (draft.text === draft.base) return draft.rich;
  return draft.text.trim() === '' ? null : draft.text;
}
