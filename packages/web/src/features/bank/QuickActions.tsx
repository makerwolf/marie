import { useMutation } from '@tanstack/react-query';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import type { BookResult, Kind } from './BookWithoutDocument';
import type { Transaction } from './bankModel';
import { useMatchRights } from './Matching';
import { useBookTransfer, type TransferOutcome } from './OwnTransfers';
import { useSuggestQuery } from './strongView';

/** The kinds of "Ohne Beleg buchen" that need a look at the form first; private has its own button that books at once. */
export type FormKind = Exclude<Kind, 'private'>;

/** What the one click left: the draft that was made, and either the posted entry or why posting was refused. */
export type PrivateOutcome = { readonly made: BookResult } & ({ readonly posted: CommandOutput<'journal.post'> } | { readonly refusal: unknown });

const FORM_BUTTONS = [
  ['transfer', 'bankQuick.transfer'],
  ['tax_office', 'bankQuick.taxOffice'],
  ['category', 'bankQuick.category'],
] as const;

/**
 * The frequent ways for a movement that has no document, at the top of the panel. "Privat" books and posts at once, as "Zuordnen und
 * buchen" of the list does (listProposals.ts): a refused posting leaves the draft. The others open the form with their kind chosen.
 * A movement recognised as a transfer between own accounts (ADR-0076) has that button first, and it is the primary one.
 */
export function QuickActions({
  transaction,
  onPrivate,
  onTransfer,
  onForm,
}: {
  transaction: Transaction;
  onPrivate: (outcome: PrivateOutcome) => Promise<void> | void;
  onTransfer: (outcome: TransferOutcome) => Promise<void> | void;
  onForm: (kind: FormKind) => void;
}) {
  const { t } = useI18n();
  const rights = useMatchRights();
  const canPost = useCan('ledger:post');
  const book = useMutation({
    mutationFn: async (): Promise<PrivateOutcome> => {
      const made = await callCommand('bank_transaction.book', { id: transaction.id, booking: { kind: 'private' } });
      try {
        return { made, posted: await callCommand('journal.post', { id: made.entry.id }) };
      } catch (refusal) {
        return { made, refusal };
      }
    },
    // Defined here and not at the call: it runs also when the refreshed state has taken these buttons away.
    onSuccess: onPrivate,
  });
  const suggest = useSuggestQuery(transaction.id);
  const proposal = suggest.data?.transferProposal ?? null;
  const transfer = useBookTransfer(transaction.id, proposal, onTransfer);
  const busy = book.isPending || transfer.pending;
  // Not before the answer: a button that moves in front of "Privat" just as it is pressed would book something else.
  if (suggest.isPending && suggest.failureCount === 0) return null;
  const out = transaction.amount < 0;

  return (
    <div className="stack-sm">
      <div className="cluster" role="group" aria-label={t('bankQuick.label')} data-testid="quick-actions">
        {proposal !== null && transfer.available && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={transfer.run} data-testid="quick-own-transfer">
            {transfer.pending
              ? t('common.loading')
              : proposal.kind === 'entry'
                ? t('bankTransfer.button.link')
                : t(out ? 'bankTransfer.button.out' : 'bankTransfer.button.in', { name: proposal.otherBankAccountName })}
          </button>
        )}
        {rights.entry && canPost && (
          <button type="button" className={transfer.available ? 'btn' : 'btn btn-primary'} disabled={busy} onClick={() => book.mutate()} data-testid="quick-private">
            {book.isPending ? t('common.loading') : t(transaction.amount > 0 ? 'bankQuick.deposit' : 'bankQuick.withdrawal')}
          </button>
        )}
        {FORM_BUTTONS.map(([kind, label]) => (
          <button key={kind} type="button" className="btn" disabled={busy} onClick={() => onForm(kind)} data-testid={`quick-${kind}`}>
            {t(label)}
          </button>
        ))}
      </div>
      {proposal !== null && transfer.available && (
        <p className="hint" data-testid="transfer-hint">
          {t(`bankTransfer.hint.${proposal.kind}`, { name: proposal.otherBankAccountName })}
          {!proposal.clear && ` ${t('bankTransfer.hint.check')}`}
        </p>
      )}
      {transfer.notice}
      {book.error !== null && <ErrorNotice error={book.error} />}
    </div>
  );
}
