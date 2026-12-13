/** The zod schemas of the structure (ADR-0054). Kept apart from `richtext.ts` so the web app can use the plain helpers without pulling zod in. */
import { z } from 'zod';
import {
  RICH_TEXT_MAX_BLOCKS,
  RICH_TEXT_MAX_BYTES,
  RICH_TEXT_MAX_CHARS,
  blocksOf,
  normalizeRichText,
  richTextFromPlain,
  richTextLength,
  type RichText,
} from './richtext.js';

const runSchema = z
  .object({
    text: z.string(),
    bold: z.literal(true).optional(),
    italic: z.literal(true).optional(),
    underline: z.literal(true).optional(),
    size: z.enum(['small', 'large']).optional(),
    color: z.string().regex(/^#[0-9a-f]{6}$/, 'A colour as #rrggbb in lower case').optional(),
  })
  .strict();

const runsSchema = z.array(runSchema);

const blockSchema = z.union([
  z.object({ type: z.literal('paragraph'), runs: runsSchema }).strict(),
  z.object({ type: z.enum(['bulletList', 'numberedList']), items: z.array(z.object({ runs: runsSchema }).strict()) }).strict(),
]);

/**
 * The strict schema: unknown keys are refused. Limits: at most 4000 characters of text, at most 200 blocks and list items together, at most 32 KB serialised.
 * Parsing does not normalise; use `normalizeRichText` for that (`richTextInput` does both).
 */
export const richTextSchema = z
  .object({ blocks: z.array(blockSchema) })
  .strict()
  .superRefine((value, context) => {
    const typed = value as RichText;
    if (richTextLength(typed) > RICH_TEXT_MAX_CHARS) {
      context.addIssue({ code: 'custom', message: `The text is longer than ${RICH_TEXT_MAX_CHARS} characters` });
    }
    if (blocksOf(typed).length > RICH_TEXT_MAX_BLOCKS) {
      context.addIssue({ code: 'custom', message: `More than ${RICH_TEXT_MAX_BLOCKS} paragraphs and list entries` });
    }
    if (JSON.stringify(value).length > RICH_TEXT_MAX_BYTES) {
      context.addIssue({ code: 'custom', message: `The formatted text is larger than ${RICH_TEXT_MAX_BYTES / 1024} KB` });
    }
  });

/**
 * What a command takes for a description: the structure, or a plain string (see `richTextFromPlain`). The result is normalised; an empty text is `null`.
 */
export const richTextInput = z
  .union([z.string().max(RICH_TEXT_MAX_CHARS * 2), richTextSchema])
  .transform((value): RichText | null => {
    const text = typeof value === 'string' ? richTextFromPlain(value) : normalizeRichText(value as RichText);
    return text.blocks.length === 0 ? null : text;
  })
  .refine((value) => value === null || (richTextLength(value) <= RICH_TEXT_MAX_CHARS && JSON.stringify(value).length <= RICH_TEXT_MAX_BYTES), {
    message: `The description is longer than ${RICH_TEXT_MAX_CHARS} characters`,
  })
  .nullable();

/** What a command gives back. */
export const richTextOutput = richTextSchema.nullable();

