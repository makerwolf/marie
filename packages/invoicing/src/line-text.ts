/**
 * What a line says (ADR-0054). A line of the new model has a `name` and a formatted `description`. A LEGACY line (issued before migration 0090, or taken over by
 * the import before it) has one stored text, which every reader splits at its first line break, exactly as the e-invoice did before: the first line is the
 * name, the rest the description.
 */
import { richTextFromPlain, type RichText } from '@marie/richtext';

export interface LineTexts {
  readonly name: string;
  readonly description: RichText | null;
}

/** The old one text as name and description; the description is its remaining lines as unformatted paragraphs (none: null). */
export function splitLegacyText(text: string): LineTexts {
  const at = text.indexOf('\n');
  if (at < 0) return { name: text, description: null };
  const rest = richTextFromPlain(text.slice(at + 1));
  return { name: text.slice(0, at), description: rest.blocks.length === 0 ? null : rest };
}
