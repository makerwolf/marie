import { useState } from 'react';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import type { Transaction } from './bankModel';
import { EntryFacts, entryLabel } from './EntryParts';
import { useMatch, useMatchRights, type MatchResult } from './Matching';
import { useStrongView } from './strongView';
import styles from './Bank.module.css';

/**
 * An entry that is booked already and very likely belongs to this movement, at the very top of the panel: the one entry the server marks
 * as `strong` in `bank_transaction.suggest_entries`. It beats the cards of a collective payment and of a single document when it fits as well (strongView.ts), because
 * linking costs nothing and booking again would double the books. A hint only: "Verknüpfen" links the movement to that entry as it is
 * (`match {entryId}`), makes no new booking and keeps the date of the entry. While the query loads or fails nothing is shown here.
 */
export function StrongEntry({ transaction, onLinked }: { transaction: Transaction; onLinked: (result: MatchResult) => void }) {
  const { t } = useI18n();
  const rights = useMatchRights();
  const view = useStrongView(transaction);
  const match = useMatch(transaction, onLinked);
  const [pressed, setPressed] = useState(false);
  const entry = view.ready ? view.entry : undefined;
  if (entry === undefined) return null;
  const titleId = `strong-entry-${transaction.id}`;
  return (
    <section className={styles['strong']} aria-labelledby={titleId} data-testid="strong-entry">
      <h3 id={titleId} className={`h3 ${styles['strongTitle']}`}>
        <Icon name="check" />
        {t('bankEntry.title')}
      </h3>
      <div className={styles['strongBody']}>
        <EntryFacts entry={entry} transaction={transaction} />
        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!rights.entry || match.isPending}
            aria-label={t('bankEntry.assign.label', { name: entryLabel(entry, t) })}
            onClick={() => {
              setPressed(true);
              match.mutate({ entryId: entry.entryId });
            }}
            data-testid="strong-entry-link"
          >
            {match.isPending && pressed ? t('common.loading') : t('bankEntry.assign')}
          </button>
        </div>
      </div>
      <p className="hint">{t('bankEntry.note')}</p>
      {match.error !== null && <ErrorNotice error={match.error} />}
      {!rights.entry && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </section>
  );
}
