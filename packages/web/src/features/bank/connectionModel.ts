import type { CommandOutput } from '../../api/client';
import { addDaysIso, daysBetweenIso } from '../../lib/dates';
import type { MessageKey } from '../../i18n/translator';
import type { Statement } from './bankModel';

type ConnectionList = CommandOutput<'bank_connection.list'>;
export type BankConnectionInfo = NonNullable<ConnectionList['accounts'][number]['connection']>;
export type ConnectStepResult = CommandOutput<'bank_connection.start'>;
export type ConnectFailure = NonNullable<ConnectStepResult['failure']>;
export type BankListing = CommandOutput<'bank_connection.search_banks'>['banks'][number];

/** From this many days before the consent ends the page says so (ADR-0032, section 5). */
export const CONSENT_WARNING_DAYS = 14;
/** The return page asks the server this long at most (milliseconds). */
export const RETURN_POLL_LIMIT_MS = 3 * 60_000;
export const MIN_SEARCH_CHARACTERS = 2;

/** Today as a local calendar day (`YYYY-MM-DD`). */
export function todayIso(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The proposal for "fetch from": the day after the newest imported statement ends, else today. */
export function proposeFetchFrom(statements: readonly Statement[] | undefined, today: string): string {
  const ends = (statements ?? []).filter((statement) => statement.status === 'imported' && statement.periodTo !== null).map((statement) => statement.periodTo as string);
  if (ends.length === 0) return today;
  return addDaysIso(ends.reduce((newest, day) => (day > newest ? day : newest)), 1);
}

export type ConsentState = { readonly kind: 'ok' } | { readonly kind: 'soon'; readonly days: number } | { readonly kind: 'over' };

export function consentState(connection: Pick<BankConnectionInfo, 'consentUntil'>, today: string): ConsentState {
  const days = daysBetweenIso(today, connection.consentUntil);
  if (days < 0) return { kind: 'over' };
  return days <= CONSENT_WARNING_DAYS ? { kind: 'soon', days } : { kind: 'ok' };
}

/** MARIE's sentence for a failed step. */
export const failureKey = (reason: ConnectFailure['reason']): MessageKey => `bankConn.failure.${reason}`;

/** The text of these reasons is written by MARIE's server in English: the sentence of the app replaces it. */
export const OWN_MESSAGE_REASONS: readonly ConnectFailure['reason'][] = ['busy', 'deadline', 'account_not_found'];
