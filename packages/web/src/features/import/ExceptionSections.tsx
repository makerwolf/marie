import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import { DocumentList, FILTER_FROM, type Actions, type ExceptionGroup } from './ExceptionParts';
import { ForeignCurrencyQuestion } from './ForeignCurrencyQuestion';
import { reasonText, type Draft } from './importModel';
import styles from './Import.module.css';

/** Documents of a group that offer a choice (section A) and those that have no other way than staying (section B). */
export const choiceCount = (group: ExceptionGroup): { total: number; undecided: number } => group.withAlternative;
export const stayCount = (group: ExceptionGroup): { total: number; undecided: number } => ({
  total: group.total - group.withAlternative.total - group.waiting.total,
  undecided: group.undecided - group.withAlternative.undecided - group.waiting.undecided,
});
/** Documents that only wait for an input of the person (the foreign-currency choice, a mapping): the first block of the page. */
export const waitingCount = (group: ExceptionGroup): { total: number; undecided: number } => group.waiting;

function Tags({ total, undecided }: { total: number; undecided: number }) {
  const { t, number } = useI18n();
  return (
    <span className={styles['tags']}>
      <span className={styles['tag']}>{t('import.exceptions.group.total', { count: total, number: number(total) })}</span>
      <span className={`${styles['tag']} ${undecided === 0 ? styles['tag-decided'] : ''}`} data-testid="import-exception-group-undecided">
        {t('import.exceptions.group.undecided', { count: undecided, number: number(undecided) })}
      </span>
    </span>
  );
}

function OpenToggle({ open, listId, onToggle }: { open: boolean; listId: string; onToggle: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="btn" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
      {open ? t('import.exceptions.group.hide') : t('import.exceptions.group.show')}
    </button>
  );
}

/** Section A, one reason: the two ways side by side, each with its consequence and the button for every open document; then the documents. */
export function ChoiceBlock({ group, toggled, onToggle, actions }: { group: ExceptionGroup; toggled: boolean; onToggle: () => void; actions: Actions }) {
  const i18n = useI18n();
  const { t } = i18n;
  const base = useId();
  const { total, undecided } = choiceCount(group);
  /** How many of the documents that offer the choice are issued invoices (they come in as income receipts, with their own sentence and, for some reasons, a hint). */
  const invoices = group.withAlternative.invoices;
  const hintKey = `import.exceptions.choice.hint.${group.reason}`;
  // A short list is open at first; the person can close it, a long one can be opened.
  const open = (total <= FILTER_FROM) !== toggled;
  const ways = ['leave_out', 'as_receipt_for_review'] as const;
  /** The documents decided each way, for the way back of the group button (and of single decisions made one by one). */
  const decided = { leave_out: group.withAlternative.leftOut, as_receipt_for_review: group.withAlternative.forReview };
  return (
    <section className={styles['exBlock']} aria-labelledby={`${base}-title`} data-testid={`import-exception-group-${group.reason}`} data-open={open}>
      <div className={styles['blockHead']}>
        <h4 id={`${base}-title`} className="h4">
          {reasonText(i18n, group.reason)}
        </h4>
        <Tags total={total} undecided={undecided} />
      </div>
      <div className={styles['ways']}>
        {ways.map((choice) => (
          <div key={choice} className={styles['way']} data-testid={`import-exception-way-${choice}`}>
            <p className="h5">{t(`import.exceptions.choice.${choice}.title`)}</p>
            {choice === 'as_receipt_for_review' ? (
              <>
                {invoices < total && <p>{t('import.exceptions.choice.as_receipt_for_review.body')}</p>}
                {invoices > 0 && <p data-testid="import-exception-way-invoice">{t('import.exceptions.choice.as_receipt_for_review.bodyInvoice')}</p>}
                {invoices < total && <p className="hint">{t('import.exceptions.choice.as_receipt_for_review.closedYear')}</p>}
                {invoices > 0 && i18n.has(hintKey) && (
                  <p className="hint" data-testid="import-exception-way-hint">
                    {t(hintKey)}
                  </p>
                )}
              </>
            ) : (
              <p>{t(`import.exceptions.choice.${choice}.body`)}</p>
            )}
            {actions.canWrite && undecided > 0 && (
              <div>
                <button type="button" className="btn" disabled={actions.busy} onClick={() => actions.decideGroup({ reason: group.reason, alternative: true, choice })} data-testid={`import-exceptions-all-${choice}`}>
                  {t(`import.exceptions.choice.all.${choice}`, { count: undecided })}
                </button>
              </div>
            )}
            {decided[choice] > 0 && (
              <div className="cluster" data-testid={`import-exceptions-decided-${choice}`}>
                <p role="status">{t(`import.exceptions.choice.decided.${choice}`, { count: decided[choice] })}</p>
                {actions.canWrite && (
                  <button type="button" className="btn btn-quiet btn-sm" disabled={actions.busy} onClick={() => actions.undecideGroup({ reason: group.reason, choice })} data-testid={`import-exceptions-undo-${choice}`}>
                    {t(`import.exceptions.choice.undo.${choice}`, { count: decided[choice] })}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <div>
        <OpenToggle open={open} listId={`${base}-list`} onToggle={onToggle} />
      </div>
      <div id={`${base}-list`} hidden={!open}>
        {open && <DocumentList reason={group.reason} alternative count={total} readOnly={false} actions={actions} labelledBy={`${base}-title`} />}
      </div>
    </section>
  );
}

/**
 * Block "waits for your input", one reason. Foreign currency: the question itself, right here. A mapping: the sentence of what happens once it is applied,
 * the way to it and, quieter, the way to leave the documents in the old system knowingly. The documents are read-only.
 */
export function WaitingBlock({ group, draft, toggled, onToggle, actions }: { group: ExceptionGroup; draft: Draft; toggled: boolean; onToggle: () => void; actions: Actions }) {
  const i18n = useI18n();
  const { t } = i18n;
  const base = useId();
  const { total, undecided } = waitingCount(group);
  const currency = group.waiting.waitsFor.includes('foreign_currency');
  const insteadKey = `import.exceptions.instead.${group.reason}`;
  const left = total - undecided;
  return (
    <section className={styles['exBlock']} aria-labelledby={`${base}-title`} data-testid={`import-exception-waiting-${group.reason}`} data-open={toggled}>
      <div className={styles['blockHead']}>
        <h4 id={`${base}-title`} className="h4">
          {reasonText(i18n, group.reason)}
        </h4>
        {currency ? (
          <span className={styles['tags']}>
            <span className={styles['tag']}>{t('import.exceptions.group.total', { count: total, number: i18n.number(total) })}</span>
          </span>
        ) : (
          <Tags total={total} undecided={undecided} />
        )}
      </div>
      {currency ? (
        <ForeignCurrencyQuestion draft={draft} canWrite={actions.canWrite} />
      ) : (
        <>
          {i18n.has(insteadKey) && <p>{t(insteadKey)}</p>}
          <div className="cluster">
            {group.waiting.waitsFor.includes('account_mapping') && (
              <Link to="/settings/import" search={{ step: 'accounts' }} className="btn btn-primary" data-testid="import-exceptions-waiting-accounts">
                {t('import.exceptions.waiting.toAccounts')}
              </Link>
            )}
            {group.waiting.waitsFor.includes('invoice_mapping') && (
              <Link to="/settings/import" search={{ step: 'invoices' }} className="btn btn-primary" data-testid="import-exceptions-waiting-invoices">
                {t('import.exceptions.waiting.toInvoices')}
              </Link>
            )}
          </div>
          {actions.canWrite && undecided > 0 && (
            <div className="stack-sm">
              <div>
                <button type="button" className="btn btn-quiet btn-sm" disabled={actions.busy} onClick={() => actions.decideGroup({ choice: 'leave_out', reason: group.reason, waiting: true })} data-testid="import-exceptions-waiting-leave">
                  {t('import.exceptions.waiting.leave')}
                </button>
              </div>
              <p className="hint">{t('import.exceptions.waiting.leave.hint')}</p>
            </div>
          )}
          {left > 0 && (
            <div className="cluster" data-testid="import-exceptions-waiting-left">
              <p role="status">{t('import.exceptions.waiting.left', { count: left })}</p>
              {actions.canWrite && (
                <button type="button" className="btn btn-quiet btn-sm" disabled={actions.busy} onClick={actions.undecideWaiting}>
                  {t('import.exceptions.waiting.undo')}
                </button>
              )}
            </div>
          )}
        </>
      )}
      <div>
        <OpenToggle open={toggled} listId={`${base}-list`} onToggle={onToggle} />
      </div>
      <div id={`${base}-list`} hidden={!toggled}>
        {toggled && <DocumentList reason={group.reason} waiting count={total} readOnly actions={actions} labelledBy={`${base}-title`} />}
      </div>
    </section>
  );
}

/** Section B, one reason: what it says, what a person can do instead, and (behind a button) the documents, read-only. */
export function StayBlock({ group, toggled, onToggle, actions }: { group: ExceptionGroup; toggled: boolean; onToggle: () => void; actions: Actions }) {
  const i18n = useI18n();
  const { t } = i18n;
  const base = useId();
  const { total, undecided } = stayCount(group);
  const open = toggled;
  const insteadKey = `import.exceptions.instead.${group.reason}`;
  return (
    <section className={styles['exBlock']} aria-labelledby={`${base}-title`} data-testid={`import-exception-stay-${group.reason}`} data-open={open}>
      <div className={styles['blockHead']}>
        <h4 id={`${base}-title`} className="h4">
          {reasonText(i18n, group.reason)}
        </h4>
        <Tags total={total} undecided={undecided} />
      </div>
      <p>
        <strong>{t('import.exceptions.instead.title')}</strong> {i18n.has(insteadKey) ? t(insteadKey) : t('import.exceptions.instead.default')}
      </p>
      <div>
        <OpenToggle open={open} listId={`${base}-list`} onToggle={onToggle} />
      </div>
      <div id={`${base}-list`} hidden={!open}>
        {open && <DocumentList reason={group.reason} alternative={false} count={total} readOnly actions={actions} labelledBy={`${base}-title`} />}
      </div>
    </section>
  );
}

/** The one confirmation for everything that stays in the old system, or the line that it is confirmed, with the way back. */
export function StayConfirmation({ total, undecided, actions }: { total: number; undecided: number; actions: Actions }) {
  const { t } = useI18n();
  if (undecided > 0) {
    return actions.canWrite ? (
      <div>
        <button type="button" className="btn btn-primary" disabled={actions.busy} onClick={() => actions.decideGroup({ choice: 'leave_out', alternative: false })} data-testid="import-exceptions-stay-confirm">
          {t('import.exceptions.stay.confirm', { count: undecided })}
        </button>
      </div>
    ) : null;
  }
  return (
    <div className="cluster" data-testid="import-exceptions-stay-confirmed">
      <p role="status">{t('import.exceptions.stay.confirmed', { count: total })}</p>
      {actions.canWrite && (
        <button type="button" className="btn btn-quiet btn-sm" disabled={actions.busy} onClick={actions.undecideStay}>
          {t('import.exceptions.stay.undo')}
        </button>
      )}
    </div>
  );
}
