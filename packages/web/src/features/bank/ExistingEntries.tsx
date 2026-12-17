import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useDebounced } from '../receipts/useDebounced';
import type { EntrySuggestion, Transaction } from './bankModel';
import { EntryFacts, entryLabel } from './EntryParts';
import { useMatch, useMatchRights, type MatchResult } from './Matching';
import { useStrongView } from './strongView';
import styles from './Bank.module.css';

/** One row with the button that links the movement to the entry. */
function EntryRow({ entry, transaction, rights, pending, busy, onLink, quiet }: { entry: EntrySuggestion; transaction: Transaction; rights: boolean; pending: boolean; busy: boolean; onLink: () => void; quiet: boolean }) {
  const { t } = useI18n();
  return (
    <li className={styles['suggestion']} data-testid="entry-row" data-step={entry.step ?? ''}>
      <EntryFacts entry={entry} transaction={transaction} />
      <div>
        <button type="button" className={`btn btn-sm ${quiet ? '' : 'btn-primary'}`} disabled={!rights || busy} aria-label={t('bankEntry.assign.label', { name: entryLabel(entry, t) })} onClick={onLink} data-testid="entry-link">
          {pending ? t('common.loading') : t('bankEntry.assign')}
        </button>
      </div>
    </li>
  );
}

/**
 * "Schon vorhandene Buchungen", directly before the suggestions: the further entries that are booked already and have the amount of the
 * movement. Only shown when there are some; the one in the card at the top is not repeated (strongView.ts decides what stands where).
 */
export function ExistingEntries({ transaction, onLinked }: { transaction: Transaction; onLinked: (result: MatchResult) => void }) {
  const { t } = useI18n();
  const rights = useMatchRights();
  const view = useStrongView(transaction);
  const match = useMatch(transaction, onLinked);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (!view.ready || view.entries.length === 0) return null;
  return (
    <section className="stack" aria-labelledby={`existing-entries-${transaction.id}`} data-testid="existing-entries">
      <h3 id={`existing-entries-${transaction.id}`} className="h3">
        {t('bankEntries.title')}
      </h3>
      <p className="muted">{t('bankEntries.lead')}</p>
      {match.error !== null && <ErrorNotice error={match.error} />}
      <ul className={styles['suggestions']} aria-label={t('bankEntries.list')}>
        {view.entries.map((entry) => (
          <EntryRow
            key={entry.entryId}
            entry={entry}
            transaction={transaction}
            rights={rights.entry}
            pending={match.isPending && chosen === entry.entryId}
            busy={match.isPending}
            quiet={view.hasStrong}
            onLink={() => {
              setChosen(entry.entryId);
              match.mutate({ entryId: entry.entryId });
            }}
          />
        ))}
      </ul>
      {!rights.entry && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </section>
  );
}

/**
 * A closed "Mit vorhandener Buchung verknüpfen" after the search for a document: a search over all entries of this bank account that can
 * still be linked, without the window of days, by text, number, name or amount. The server is asked only while it is open and a text is
 * typed. Enter sends nothing: the list follows what is typed.
 */
export function FindEntry({ transaction, onLinked }: { transaction: Transaction; onLinked: (result: MatchResult) => void }) {
  const { t } = useI18n();
  const ledgerRead = useCan('ledger:read');
  const rights = useMatchRights();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const debounced = useDebounced(text.trim(), 250);
  const match = useMatch(transaction, onLinked);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const query = useQuery({
    ...commandQuery('bank_transaction.suggest_entries', { id: transaction.id, text: debounced, limit: 10 }, 0),
    enabled: open && debounced !== '' && ledgerRead,
    placeholderData: keepPreviousData,
  });
  if (!ledgerRead) return null;
  const stale = debounced !== text.trim() || query.isPlaceholderData;
  const entries = query.data?.entries ?? [];
  return (
    <details
      className={styles['partDetails']}
      open={open}
      onToggle={(event) => {
        const isOpen = event.currentTarget.open;
        setOpen(isOpen);
        if (!isOpen) setText('');
      }}
      data-testid="find-entry-details"
    >
      <summary>{t('bankFindEntry.summary')}</summary>
      {open && (
        <div className="stack">
          <div className="field">
            <label htmlFor={`find-entry-${transaction.id}`}>{t('bankFindEntry.label')}</label>
            <input
              id={`find-entry-${transaction.id}`}
              className="input"
              type="search"
              autoComplete="off"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault();
              }}
              placeholder={t('bankFindEntry.placeholder')}
            />
            <div className="hint">{t('bankFindEntry.hint')}</div>
          </div>
          {query.isError && <ErrorNotice error={query.error} />}
          {match.error !== null && <ErrorNotice error={match.error} />}
          {debounced === '' && text.trim() === '' ? (
            <p className="muted" data-testid="find-entry-prompt">
              {t('bankFindEntry.prompt')}
            </p>
          ) : stale || query.isPending ? (
            <p role="status" className="muted">
              {t('common.loading')}
            </p>
          ) : entries.length === 0 ? (
            <p className="muted" data-testid="find-entry-none">
              {t('bankFindEntry.none')}
            </p>
          ) : (
            <ul className={styles['suggestions']} aria-label={t('bankFindEntry.results')} data-testid="find-entry-results">
              {entries.map((entry) => (
                <EntryRow
                  key={entry.entryId}
                  entry={entry}
                  transaction={transaction}
                  rights={rights.entry}
                  pending={match.isPending && chosen === entry.entryId}
                  busy={match.isPending}
                  quiet
                  onLink={() => {
                    setChosen(entry.entryId);
                    match.mutate({ entryId: entry.entryId });
                  }}
                />
              ))}
            </ul>
          )}
          {!rights.entry && <p className="hint">{t('bankSuggest.noRights')}</p>}
        </div>
      )}
    </details>
  );
}
