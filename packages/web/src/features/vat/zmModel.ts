import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';
import type { PeriodRef } from './vatModel';

export type Statement = CommandOutput<'recapitulative_statement.get'>;
export type StatementPeriods = CommandOutput<'recapitulative_statement.periods'>;
export type StatementRow = Statement['rows'][number];
export type StatementProblem = Statement['problems'][number];
export type StatementCorrection = Statement['corrections'][number];
export type StatementDocument = StatementRow['documents'][number];
export type ZmKind = StatementRow['kind'];

/** The text of a localized record (the form name, the portal): the language of the screen, else the first one the server gave. */
export function localized(record: Readonly<Record<string, string>>, locale: string): string {
  return record[locale] ?? Object.values(record)[0] ?? '';
}

/** The kind of supply in words. A kind this app has no words for is shown as "Meldung" and never as a key. */
export function kindName(i18n: Translator, kind: string): string {
  const key = `zm.kind.${kind}`;
  return i18n.has(key) ? i18n.t(key) : i18n.t('zm.link');
}

export const zmParams = (ref: PeriodRef) => ({ kind: ref.kind, year: String(ref.year), number: String(ref.number) });

/** A problem of severity error holds the CSV back. */
export const hasErrors = (problems: readonly StatementProblem[]): boolean => problems.some((problem) => problem.severity === 'error');

/** The numbers of the documents of a correction, for the sentence ("A, B"); a document without a number is not named. */
export function cancelledNumbers(correction: StatementCorrection): string {
  const numbers = correction.documents.map((document) => document.cancelledBy?.number ?? document.number).filter((number): number is string => number !== null);
  return [...new Set(numbers)].join(', ');
}
