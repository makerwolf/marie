import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useRefreshBank } from './bankQueries';
import type { Reason } from './bankModel';
import { DraftKeptError, bookProposal, buttonKindOf, chargesOfRow, errorOf, type ProposalOutcome, type StrongRow } from './listProposals';
import { ChargesLine, reasonText, useMatchRights } from './Matching';
import styles from './Bank.module.css';

/**
 * The very likely matches of the open transactions (`bank_transaction.strong_proposals`, ADR-0020 "As built (2026-12-20): very likely
 * matches in the list"). A first failure shows nothing: the list is a help, the panel of the transaction asks again and says so.
 */
export function useStrongProposals(bankAccountId: string, enabled: boolean): readonly StrongRow[] {
  const query = useQuery({ ...commandQuery('bank_transaction.strong_proposals', { bankAccountId }, 10_000), enabled });
  return enabled ? (query.data?.proposals ?? []) : [];
}

/** Whether the person may do what a proposal's button does: what the card of that kind needs, and posting the draft that results. */
export function useCanBookProposal(): (row: StrongRow) => boolean {
  const rights = useMatchRights();
  const post = useCan('ledger:post');
  return useCallback(
    (row: StrongRow) => {
      const matching = row.kind === 'entry' ? rights.entry : row.kind === 'settlement' ? rights.invoice && rights.receipt : row.suggestion.kind === 'invoice' ? rights.invoice : rights.receipt;
      // The bank's charges are booked on an expense: that needs the books too.
      return matching && (chargesOfRow(row) === undefined || rights.entry) && (buttonKindOf(row) === 'link' || post);
    },
    [rights, post],
  );
}

/** What the proposal is, in a few words: the kind, its number and its name. */
export function useWhat(): (row: StrongRow) => { kind: string; label: string } {
  const { t } = useI18n();
  return (row) => {
    if (row.kind === 'entry') {
      const first = row.entry.documents[0];
      return { kind: t('bankStrongList.kind.entry'), label: first?.number ?? row.entry.description };
    }
    if (row.kind === 'settlement') {
      return { kind: t('bankStrongList.kind.settlement', { count: row.settlement.documents.length }), label: row.settlement.documents.map((document) => document.number ?? t('settle.prop.noNumber')).join(', ') };
    }
    return { kind: t(`bankSuggest.kind.${row.suggestion.kind}`), label: row.suggestion.number ?? row.suggestion.name ?? '' };
  };
}

/** The first reason of a proposal, in words; the transaction's currency, as on the card. */
function useFirstReason(): (row: StrongRow) => string | undefined {
  const i18n = useI18n();
  return (row) => {
    const reasons = (row.kind === 'entry' ? row.entry.reasons : row.kind === 'settlement' ? row.settlement.reasons : row.suggestion.reasons) as unknown as readonly Reason[];
    const first = reasons[0];
    return first === undefined ? undefined : reasonText(i18n, first, row.currency);
  };
}

/** What a failed attempt of the row left: the error to show and whether the draft was made. */
export interface RowFailure {
  readonly error: unknown;
  readonly draftKept: boolean;
}

/** The second part of a row of the list: the proposal in words and its button; or, after a refusal, the refusal. A sibling of the row's link, never inside it. */
export function StrongProposalPart({
  row,
  failure,
  canBook,
  busy,
  pending,
  onBook,
}: {
  row: StrongRow | undefined;
  failure: RowFailure | undefined;
  canBook: boolean;
  /** Another booking runs: no second one starts. */
  busy: boolean;
  /** This row's booking runs. */
  pending: boolean;
  onBook: (row: StrongRow) => void;
}) {
  const { t } = useI18n();
  const what = useWhat();
  const firstReason = useFirstReason();
  if (row === undefined && failure === undefined) return null;
  const summary = row === undefined ? undefined : what(row);
  const name = row === undefined ? undefined : row.kind === 'document' ? row.suggestion.name : row.kind === 'settlement' ? undefined : row.entry.documents[0]?.name;
  const reason = row === undefined ? undefined : firstReason(row);
  const charges = row === undefined ? undefined : chargesOfRow(row);
  const action = row !== undefined && buttonKindOf(row) === 'link' ? t('bankStrongList.link') : t('bankStrongList.assign');
  return (
    <div className={styles['txProposal']} data-testid="bank-strong-proposal" data-kind={row?.kind}>
      {row !== undefined && summary !== undefined && (
        <>
          <p className={styles['txProposalTitle']}>{t('bankStrong.title')}</p>
          <p className="cluster">
            <span className={styles['kind']}>{summary.kind}</span>
            <strong>{summary.label}</strong>
            {name !== null && name !== undefined && name !== '' && <span>{name}</span>}
          </p>
          {charges !== undefined && (
            <p>
              <ChargesLine charges={charges} currency={row.currency} credit={row.openAmount > 0} />
            </p>
          )}
          {reason !== undefined && <p className="muted">{reason}</p>}
          {canBook && (
            <div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                aria-label={t('bankStrongList.assign.label', { action, kind: summary.kind, label: summary.label })}
                onClick={() => onBook(row)}
                data-testid="bank-strong-assign"
              >
                {pending ? t('common.loading') : action}
              </button>
            </div>
          )}
        </>
      )}
      {failure !== undefined && (
        <div className="stack-sm" data-testid="bank-strong-failed">
          {failure.draftKept && <p>{t('bankStrongList.draftKept')}</p>}
          <ErrorNotice error={failure.error} />
        </div>
      )}
    </div>
  );
}

/** The one-click booking of the rows: one booking at a time, the failures kept by transaction until the next try. */
export function useBookOne() {
  const refresh = useRefreshBank();
  const [failures, setFailures] = useState<ReadonlyMap<string, RowFailure>>(new Map());
  const mutation = useMutation({
    mutationFn: (row: StrongRow) => bookProposal(row),
    onSuccess: (_, row) => setFailures((previous) => without(previous, row.transactionId)),
    onError: (error, row) => setFailures((previous) => new Map(previous).set(row.transactionId, { error: errorOf(error), draftKept: error instanceof DraftKeptError })),
    // The list asks again after a refusal too: a draft that was made is another state of the transaction.
    onSettled: () => refresh(),
  });
  return { failures, mutation, pendingId: mutation.isPending ? mutation.variables?.transactionId : undefined };
}

function without(map: ReadonlyMap<string, RowFailure>, key: string): ReadonlyMap<string, RowFailure> {
  const next = new Map(map);
  next.delete(key);
  return next;
}
