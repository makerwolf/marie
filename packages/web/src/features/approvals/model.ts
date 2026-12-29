/** What the approvals screen needs to know about a pending action, kept apart from the components so it can be tested on its own. */
import type { Translator } from '../../i18n';
import { MESSAGES, type MessageKey } from '../../i18n/translator';
import type { Entry } from '../journal/shared';

export type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The title of a command in plain words; a command without a title (a new one) is shown by its name, not hidden. */
export function commandTitle(i18n: Pick<Translator, 't' | 'has'>, command: string): string {
  const key = `approvals.cmd.${command}`;
  return i18n.has(key) ? i18n.t(key) : i18n.t('approvals.cmd.unknown', { command });
}

const COMMAND_TITLE = 'approvals.cmd.';

/** All titles in the language of the page, for the search: the server knows commands by name only. `draft` is a draft nobody asked to post. */
export function searchTitles({ t, locale }: Pick<Translator, 't' | 'locale'>): Readonly<Record<string, string>> {
  const keys = (Object.keys(MESSAGES[locale]) as MessageKey[]).filter((key) => key.startsWith(COMMAND_TITLE) && key !== 'approvals.cmd.unknown');
  return { draft: t('approvals.draft.title'), ...Object.fromEntries(keys.map((key) => [key.slice(COMMAND_TITLE.length), t(key)])) };
}

/** An entry as `journal.get` returns it. The preview of a posting carries one; anything else is shown generically, never guessed at. */
export function asEntry(value: unknown): Entry | undefined {
  if (!isRecord(value) || typeof value['entryDate'] !== 'string' || !Array.isArray(value['lines'])) return undefined;
  const lines = value['lines'];
  const valid = lines.every((line) => isRecord(line) && typeof line['accountId'] === 'string' && typeof line['amount'] === 'number' && typeof line['currency'] === 'string');
  return valid ? (value as unknown as Entry) : undefined;
}

export interface ChartPreview {
  readonly wouldCreate: readonly { readonly key: string; readonly name: string; readonly kind: string }[];
  readonly existing: number;
}

export function asChartPreview(value: unknown): ChartPreview | undefined {
  if (!isRecord(value) || !Array.isArray(value['wouldCreate']) || typeof value['existing'] !== 'number') return undefined;
  const items = value['wouldCreate'];
  if (!items.every((item) => isRecord(item) && typeof item['name'] === 'string' && typeof item['key'] === 'string')) return undefined;
  return value as unknown as ChartPreview;
}

export interface FilingPreview {
  readonly period: { readonly from: string; readonly to: string };
  readonly submittedOn?: string;
  readonly payable?: number;
  /** Set when the form of the return was not published yet and the lines of an earlier version were carried over. */
  readonly assumedForm?: { readonly version: string; readonly assumedFrom: string | undefined };
}

/** The period, and for a submission the date and the estimated amount, from the preview of the VAT commands that lock or unlock a period. */
export function asFilingPreview(command: string, preview: unknown): FilingPreview | undefined {
  if (!isRecord(preview)) return undefined;
  const key = { 'vat_return.mark_submitted': 'wouldSubmit', 'vat_return.record_external': 'wouldRecord', 'vat_return.withdraw_external': 'wouldWithdraw' }[command] ?? 'wouldSupersede';
  const filing = preview[key];
  if (!isRecord(filing) || !isRecord(filing['period'])) return undefined;
  const { from, to } = filing['period'];
  if (typeof from !== 'string' || typeof to !== 'string') return undefined;
  const summary = Array.isArray(preview['summary']) ? preview['summary'].find((item) => isRecord(item) && item['key'] === 'payable') : undefined;
  const version = filing['formVersion'];
  return {
    period: { from, to },
    ...(filing['formStatus'] === 'assumed' && typeof version === 'string' && { assumedForm: { version, assumedFrom: typeof filing['assumedFrom'] === 'string' ? filing['assumedFrom'] : undefined } }),
    ...(typeof preview['submittedOn'] === 'string' && { submittedOn: preview['submittedOn'] }),
    ...(isRecord(summary) && typeof summary['amount'] === 'number' && { payable: summary['amount'] }),
  };
}

/**
 * The commands that wait for approval and have a field of their own for the agent's words on why it asks, with that field. The field is
 * more than a remark for some of them: it becomes the text of the reversal entry, or stands on the cancellation document.
 */
const REASON_FIELDS = {
  'journal.reverse': 'description',
  'invoice.cancel': 'reason',
  'invoice.reopen': 'reason',
  'vat_return.withdraw_external': 'reason',
} as const;

export interface AgentReason {
  /** The command whose own field holds the words, and with it where they go; `other` for words that are booked nowhere. */
  readonly use: keyof typeof REASON_FIELDS | 'other';
  /** The agent's own words; undefined when it sent none. */
  readonly text: string | undefined;
}

/** What the agent wrote about why it asks: the command's own field where it has one, else the reason sent beside the request. */
export function agentReason(command: string, input: unknown, reason: string | null): AgentReason {
  const use = Object.hasOwn(REASON_FIELDS, command) ? (command as keyof typeof REASON_FIELDS) : 'other';
  const value = use === 'other' ? reason : isRecord(input) ? input[REASON_FIELDS[use]] : undefined;
  return { use, text: typeof value === 'string' && value.trim() !== '' ? value : undefined };
}

/** Where to look at what an approved command did: the entry it posted or reversed, or the VAT screen. */
export function resultLink(command: string, output: unknown): { readonly kind: 'entry'; readonly id: string } | { readonly kind: 'vat' } | undefined {
  if ((command === 'journal.post' || command === 'journal.reverse') && isRecord(output) && typeof output['id'] === 'string') return { kind: 'entry', id: output['id'] };
  if (command.startsWith('vat_return.')) return { kind: 'vat' };
  return undefined;
}
