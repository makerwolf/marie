import { useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { useNearViewport } from '../../lib/useNearViewport';
import { DocumentActions, DocumentFacts, DocumentPreview, Facts, keyOf, type KnownDocument } from './DocumentParts';
import type { Reason } from './bankModel';
import { EntryFacts } from './EntryParts';
import { chargesOfRow, type StrongRow } from './listProposals';
import { ChargesLine, reasonText } from './Matching';
import styles from './Bank.module.css';

/** Every reason of a proposal, in words. */
export function useReasonLines(): (row: StrongRow) => string[] {
  const i18n = useI18n();
  return (row) => {
    const reasons = (row.kind === 'entry' ? row.entry.reasons : row.kind === 'settlement' ? row.settlement.reasons : row.suggestion.reasons) as unknown as readonly Reason[];
    // The date of an entry is that of the booking, not of a document.
    return reasons.map((reason) => (row.kind === 'entry' && reason.code === 'date_distance' ? i18n.t('bankEntry.reason.date', { days: reason.days }) : reasonText(i18n, reason, row.currency)));
  };
}

function knownOf(row: StrongRow): KnownDocument[] {
  if (row.kind === 'document') {
    const { kind, id, number, name, date, openAmount, currency } = row.suggestion;
    return [{ kind, id, number, name, date, openAmount, currency }];
  }
  if (row.kind === 'settlement') {
    return row.settlement.documents.map((document) => ({ kind: document.kind, id: document.id, number: document.number, name: document.name, date: document.date, openAmount: document.openAmount, currency: row.currency }));
  }
  return [];
}

/** The card of one match in the dialog: the movement and what it is matched with, all reasons, and the files on request. */
export function StrongCard({ row }: { row: StrongRow }) {
  const { t, money, date } = useI18n();
  const reasons = useReasonLines();
  const root = useRef<HTMLDivElement>(null);
  const near = useNearViewport(root);
  const [shown, setShown] = useState<string | undefined>(undefined);
  const documents = knownOf(row);
  // The documents of an entry are linked by its facts; their files open here too.
  const files = row.kind === 'entry' ? row.entry.documents.map((document) => ({ kind: document.kind, id: document.id, number: document.number })) : documents;
  const preview = files.find((document) => keyOf(document) === shown);
  const charges = chargesOfRow(row);
  const column = row.kind === 'entry' ? t('bankStrongList.kind.entry') : row.kind === 'settlement' ? t('bankStrongList.column.settlement') : t(`bankSuggest.kind.${row.suggestion.kind}`);
  const several = files.length > 1;
  const actions = (document: Pick<KnownDocument, 'kind' | 'id' | 'number'>) => (
    <DocumentActions known={document} near={near} several={several} shown={shown === keyOf(document)} onToggle={() => setShown((current) => (current === keyOf(document) ? undefined : keyOf(document)))} />
  );
  return (
    <div ref={root} className="stack-sm">
      <div className={styles['matchColumns']}>
        <div className={styles['matchColumn']}>
          <h4 className={styles['subhead']}>{t('bankStrongList.movement')}</h4>
          <Facts
            rows={[
              [t('bankStrongList.amount'), <span key="a" className="num">{money(row.amount, row.currency)}</span>],
              [t('bankStrongList.openAmount'), row.openAmount === row.amount ? null : <span className="num">{money(row.openAmount, row.currency)}</span>],
              [t('bankTx.bookingDate'), date(row.bookingDate)],
              [t('bankTx.valueDate'), row.valueDate === null ? null : date(row.valueDate)],
              [t('bankTx.counterparty'), row.counterpartyName === null || row.counterpartyName === row.counterpartyIban ? null : <span className={styles['plain']}>{row.counterpartyName}</span>],
              [t('bankTx.iban'), row.counterpartyIban === null ? null : <span className={`mono ${styles['plain']}`}>{row.counterpartyIban}</span>],
              [t('bankTx.remittance'), row.remittance === null ? null : <span className={styles['plain']}>{row.remittance}</span>],
              [t('bankTx.endToEnd'), row.endToEndId === null ? null : <span className={`mono ${styles['plain']}`}>{row.endToEndId}</span>],
              [t('bankTx.reference'), row.bankReference === null ? null : <span className={`mono ${styles['plain']}`}>{row.bankReference}</span>],
            ]}
          />
          {charges !== undefined && (
            <p>
              <ChargesLine charges={charges} currency={row.currency} credit={row.openAmount > 0} />
            </p>
          )}
          {row.kind !== 'entry' && (
            <div className="stack-sm">
              <h4 className={styles['subhead']}>{t('bankStrongList.reasons')}</h4>
              <ul className={styles['reasons']} aria-label={t('bankSuggest.reasons')}>
                {reasons(row).map((reason, index) => (
                  <li key={`${index}-${reason}`}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className={styles['matchColumn']}>
          <h4 className={styles['subhead']}>{column}</h4>
          {row.kind === 'entry' ? (
            <>
              <EntryFacts entry={row.entry} transaction={row} newTab />
              {files.map((document) => (
                <div key={keyOf(document)}>{actions(document)}</div>
              ))}
            </>
          ) : (
            documents.map((document) => (
              <div key={keyOf(document)} className="stack-sm" data-testid="bank-strong-document">
                <DocumentFacts known={document} near={near} bookingDate={row.bookingDate} />
                {actions(document)}
              </div>
            ))
          )}
        </div>
      </div>
      {preview !== undefined && <DocumentPreview document={preview} />}
    </div>
  );
}
