import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { describeDomainCode } from '../../i18n/errors';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { keepNote } from '../notes/noteCache';
import { useRefreshBank } from './bankQueries';
import styles from './Bank.module.css';

/**
 * Transfers between two bank accounts of the organization (ADR-0076): the words of a row of the list, the block that books the clear ones, and
 * the one-click button of the transaction panel. Booking posts at once; only a link to an entry that is a draft leaves a draft.
 */

export type TransferProposal = NonNullable<CommandOutput<'bank_transaction.suggest'>['transferProposal']>;
type ListedTransfer = CommandOutput<'bank_transaction.transfer_proposals'>['proposals'][number];
type Refusal = CommandOutput<'bank_transaction.book_transfer_proposals'>['refused'][number];

function useCanBookTransfers(): boolean {
  const bank = useCan('bank:write');
  const write = useCan('ledger:write');
  const post = useCan('ledger:post');
  return bank && write && post;
}

/** The proposals of one bank account; nothing is asked without the right to read the books. */
export function useTransferProposals(bankAccountId: string): readonly ListedTransfer[] {
  const bank = useCan('bank:read');
  const ledger = useCan('ledger:read');
  const query = useQuery({ ...commandQuery('bank_transaction.transfer_proposals', { bankAccountId }, 10_000), enabled: bank && ledger });
  return query.data?.proposals ?? [];
}

/** "Umbuchung auf „Sparkonto“" for money that leaves, "von" for money that arrives. */
export function TransferRowText({ proposal }: { proposal: ListedTransfer }) {
  const { t } = useI18n();
  return (
    <span className={styles['txTransfer']} data-testid="bank-transfer-proposal">
      {t(proposal.openAmount < 0 ? 'bankTransfer.row.out' : 'bankTransfer.row.in', { name: proposal.otherBankAccountName })}
      {!proposal.clear && ` (${t('bankTransfer.row.check')})`}
    </span>
  );
}

/** Above the list: book all clear transfers listed, and what became of them. What is not clear is booked one by one in the panel. */
export function OwnTransferBulk({ proposals }: { proposals: readonly ListedTransfer[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const canBook = useCanBookTransfers();
  const refresh = useRefreshBank();
  const [outcome, setOutcome] = useState<{ posted: number; drafts: number; refused: readonly Refusal[] } | undefined>(undefined);
  const book = useMutation({
    mutationFn: (ids: string[]) => callCommand('bank_transaction.book_transfer_proposals', { ids }),
    onSuccess: async (result) => {
      const posted = result.booked.filter((row) => row.posted).length;
      setOutcome({ posted, drafts: result.booked.length - posted, refused: result.refused });
      await refresh();
    },
  });
  const first = outcome?.refused[0];
  const clear = proposals.filter((proposal) => proposal.clear);
  return (
    <>
      {book.error !== null && <ErrorNotice error={book.error} />}
      {outcome !== undefined && (
        <div className="stack-sm" role="status" data-testid="bank-transfer-done">
          {outcome.posted > 0 && <p>{t('bankTransfer.done', { count: outcome.posted })}</p>}
          {outcome.drafts > 0 && <p>{t('bankTransfer.done.draft', { count: outcome.drafts })}</p>}
          {first !== undefined && <p>{t('bankTransfer.done.refused', { count: outcome.refused.length, reason: describeDomainCode(first.code, first.message, i18n) })}</p>}
        </div>
      )}
      {canBook && clear.length > 0 && (
        <div className="stack-sm" data-testid="bank-transfer-bulk">
          <button type="button" className="btn" disabled={book.isPending} onClick={() => book.mutate(clear.map((proposal) => proposal.transactionId))}>
            {t('bankTransfer.bulk', { count: clear.length })}
          </button>
          <p className="hint">{t('bankTransfer.bulk.hint')}</p>
        </div>
      )}
    </>
  );
}

/** What the one click of the panel booked or linked. */
export interface TransferOutcome {
  readonly entryId: string;
  /** False: linked to an entry that is still a draft. */
  readonly posted: boolean;
  /** An entry that existed already was linked, nothing new was booked. */
  readonly linkedOnly: boolean;
  readonly sequenceNo: number | null;
}

/** The mutation behind the button of the panel; a refusal is shown beside it and leaves the movement open. */
export function useBookTransfer(transactionId: string, proposal: TransferProposal | null, onBooked: (outcome: TransferOutcome) => Promise<void> | void) {
  const i18n = useI18n();
  const client = useQueryClient();
  const refresh = useRefreshBank();
  const canBook = useCanBookTransfers();
  const book = useMutation({
    mutationFn: async () => {
      const result = await callCommand('bank_transaction.book_transfer_proposals', { ids: [transactionId] });
      const booked = result.booked[0];
      if (booked === undefined) return { refused: result.refused[0] };
      // Only for the number in the message: the booking stands, whether this answers or not.
      const entry = await callCommand('journal.get', { id: booked.entryId }).catch(() => undefined);
      if (entry !== undefined) keepNote(client, 'journal.get', entry.id, entry);
      return { outcome: { entryId: booked.entryId, posted: booked.posted, linkedOnly: proposal?.kind === 'entry', sequenceNo: entry?.sequenceNo ?? null } };
    },
    // Defined here and not at the call: it runs also when the refreshed state has taken the button away.
    onSuccess: async (result) => {
      if (result.outcome !== undefined) await onBooked(result.outcome);
      else await refresh();
    },
  });
  const refused = book.data?.refused;
  return {
    available: proposal !== null && canBook,
    pending: book.isPending,
    run: () => book.mutate(),
    notice: (
      <>
        {book.error !== null && <ErrorNotice error={book.error} />}
        {refused !== undefined && (
          <Alert kind="error">
            <span data-testid="transfer-refused">{describeDomainCode(refused.code, refused.message, i18n)}</span>
          </Alert>
        )}
      </>
    ),
  };
}
