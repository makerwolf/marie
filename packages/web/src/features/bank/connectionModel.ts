import type { CommandOutput } from '../../api/client';
import { addDaysIso, daysBetweenIso } from '../../lib/dates';
import type { MessageKey } from '../../i18n/translator';
import type { Statement } from './bankModel';

type ConnectionList = CommandOutput<'bank_connection.list'>;
export type BankConnectionInfo = NonNullable<ConnectionList['accounts'][number]['connection']>;
export type ConnectStepResult = CommandOutput<'bank_connection.start'>;
export type ConnectFailure = NonNullable<ConnectStepResult['failure']>;
export type FetchResult = CommandOutput<'bank_connection.fetch'>;
export type FetchFailureReason = NonNullable<FetchResult['failure']>['reason'];
export type BankListing = CommandOutput<'bank_connection.search_banks'>['banks'][number];
export type BankProvider = BankListing['provider'];
export type ErsteConnectState = CommandOutput<'bank_erste_connect.get'>;

/** Names of companies, the same in every language. */
export const PROVIDER_NAMES: Record<BankProvider, string> = { yaxi: 'YAXI', erste_connect: 'Erste Connect' };

/** From this many days before the certificate of Erste Connect ends the page says so (ADR-0077). */
export const CERTIFICATE_WARNING_DAYS = 30;

export function certificateState(certificateUntil: string, today: string): ConsentState {
  const days = daysBetweenIso(today, certificateUntil);
  if (days < 0) return { kind: 'over' };
  return days <= CERTIFICATE_WARNING_DAYS ? { kind: 'soon', days } : { kind: 'ok' };
}

/** A certificate or a private key is at most this long (the limit of the server). */
export const PEM_MAX_CHARACTERS = 20_000;
export const PEM_KINDS = { certificate: /-----BEGIN [A-Z0-9 ]*CERTIFICATE-----/u, privateKey: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u } as const;

/** From this many days before the consent ends the page says so (ADR-0032, section 5). */
export const CONSENT_WARNING_DAYS = 14;
/** The return page asks the server this long at most (milliseconds). */
export const RETURN_POLL_LIMIT_MS = 3 * 60_000;
/** As long as a started flow lives on the server: the limit where the bank does not send the person back (ADR-0077, section 3). */
export const WAIT_POLL_LIMIT_MS = 15 * 60_000;
export const MIN_SEARCH_CHARACTERS = 2;

/** Today as a local calendar day (`YYYY-MM-DD`). */
export function todayIso(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The bank gives transactions older than this many days only with the person present (ADR-0032, section 4; docs/spikes/0040). */
export const FETCH_HISTORY_DAYS = 90;

/**
 * The proposal for "fetch from": the later of the day after the newest imported statement ends and the seam date of the
 * account (ADR-0033, section 3); if neither exists, today.
 */
export function proposeFetchFrom(statements: readonly Statement[] | undefined, seamDate: string | null | undefined, today: string): string {
  const ends = (statements ?? []).filter((statement) => statement.status === 'imported' && statement.periodTo !== null).map((statement) => statement.periodTo as string);
  const candidates: string[] = [];
  if (ends.length > 0) candidates.push(addDaysIso(ends.reduce((newest, day) => (day > newest ? day : newest)), 1));
  if (seamDate !== null && seamDate !== undefined) candidates.push(seamDate);
  if (candidates.length === 0) return today;
  return candidates.reduce((latest, day) => (day > latest ? day : latest));
}

/** True where the chosen "fetch from" day lies further back than the bank gives without the person present. */
export function fetchFromTooFarBack(from: string, today: string): boolean {
  return daysBetweenIso(from, today) > FETCH_HISTORY_DAYS;
}

/** Where the page "Bankabruf" leads back to: a fixed set, never an address from outside. */
export const KEY_BACK_TARGETS = ['import', 'bank-accounts'] as const;
export type KeyBackTarget = (typeof KEY_BACK_TARGETS)[number];
export const isKeyBackTarget = (value: unknown): value is KeyBackTarget => typeof value === 'string' && (KEY_BACK_TARGETS as readonly string[]).includes(value);

export type ConsentState = { readonly kind: 'ok' } | { readonly kind: 'soon'; readonly days: number } | { readonly kind: 'over' };

export function consentState(connection: Pick<BankConnectionInfo, 'consentUntil'>, today: string): ConsentState {
  const days = daysBetweenIso(today, connection.consentUntil);
  if (days < 0) return { kind: 'over' };
  return days <= CONSENT_WARNING_DAYS ? { kind: 'soon', days } : { kind: 'ok' };
}

/** MARIE's sentence for a failed step. */
export const failureKey = (reason: ConnectFailure['reason'] | FetchFailureReason): MessageKey => `bankConn.failure.${reason}` as MessageKey;

/** The text of these reasons is written by MARIE's server in English: the sentence of the app replaces it. */
export const OWN_MESSAGE_REASONS: readonly (ConnectFailure['reason'] | FetchFailureReason)[] = ['busy', 'deadline', 'account_not_found', 'store_failed', 'connection_unreadable'];

/** The parts of a fetch that are not new, in the order the sentence names them; a part of zero is left out. */
export function fetchParts(counts: FetchResult['counts']): readonly { readonly key: MessageKey; readonly count: number }[] {
  const parts: { key: MessageKey; count: number }[] = [
    { key: 'bankFetch.part.known', count: counts.known },
    { key: 'bankFetch.part.pending', count: counts.pending },
    { key: 'bankFetch.part.beforeFirstDay', count: counts.beforeFirstDay },
  ];
  return parts.filter((part) => part.count > 0);
}
