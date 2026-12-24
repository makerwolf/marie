import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useNearViewport } from '../../lib/useNearViewport';
import { useAccounts } from '../journal/shared';
import { labelFiles, pageRangeOf } from '../receipts/receiptFilesModel';
import { taxCodeLabelOf, useTaxCodes } from '../receipts/taxCodes';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import type { Reason } from './bankModel';
import { EntryFacts } from './EntryParts';
import { chargesOfRow, type StrongRow } from './listProposals';
import { ChargesLine, reasonText } from './Matching';
import styles from './Bank.module.css';

type Kind = 'invoice' | 'receipt';

/** What the proposal itself says about a document: shown until the document is read, and when reading it fails. */
interface Known {
  readonly kind: Kind;
  readonly id: string;
  readonly number: string | null;
  readonly name: string | null;
  readonly date: string | null;
  readonly openAmount: number;
  readonly currency: string;
}

/** Every reason of a proposal, in words. */
export function useReasonLines(): (row: StrongRow) => string[] {
  const i18n = useI18n();
  return (row) => {
    const reasons = (row.kind === 'entry' ? row.entry.reasons : row.kind === 'settlement' ? row.settlement.reasons : row.suggestion.reasons) as unknown as readonly Reason[];
    // The date of an entry is that of the booking, not of a document.
    return reasons.map((reason) => (row.kind === 'entry' && reason.code === 'date_distance' ? i18n.t('bankEntry.reason.date', { days: reason.days }) : reasonText(i18n, reason, row.currency)));
  };
}

function knownOf(row: StrongRow): Known[] {
  if (row.kind === 'document') {
    const { kind, id, number, name, date, openAmount, currency } = row.suggestion;
    return [{ kind, id, number, name, date, openAmount, currency }];
  }
  if (row.kind === 'settlement') {
    return row.settlement.documents.map((document) => ({ kind: document.kind, id: document.id, number: document.number, name: document.name, date: document.date, openAmount: document.openAmount, currency: row.currency }));
  }
  return [];
}

const keyOf = (document: { kind: Kind; id: string }): string => `${document.kind}-${document.id}`;

function Facts({ rows }: { rows: ReadonlyArray<readonly [label: string, value: ReactNode]> }) {
  return (
    <dl className={styles['facts']}>
      {rows.map(([label, value]) =>
        value === null || value === undefined || value === '' ? null : (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function ReceiptLines({ receipt, currency, bookingDate }: { receipt: CommandOutput<'receipt.get'>; currency: string; bookingDate: string }) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const accounts = useAccounts();
  const codes = useTaxCodes(receipt.serviceDateTo ?? receipt.issueDate ?? bookingDate, receipt.direction, bookingDate);
  if (receipt.lines.length === 0) return null;
  return (
    <div>
      <h5 className={styles['subhead']}>{t('bankStrongList.doc.lines')}</h5>
      <ul className={styles['docLines']} data-testid="bank-strong-lines">
        {receipt.lines.map((line) => (
          <li key={line.position} className={styles['docLine']}>
            <span>
              <span className={styles['plain']}>{line.description}</span>
              <span className="muted">
                {line.accountId === null ? t('bankStrongList.doc.noCategory') : (accounts.data?.accounts.find((account) => account.id === line.accountId)?.name ?? '')}
                {' · '}
                {line.taxCodeKey === null ? t('bankStrongList.doc.noTaxCode') : taxCodeLabelOf(i18n, codes.labelCodes, line.taxCodeKey)}
                {line.privateShareBp > 0 && ` · ${t('bankStrongList.doc.privateShare', { percent: line.privateShareBp / 100 })}`}
              </span>
            </span>
            <span className="num">{money(line.net + line.tax, currency)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The queries of one document; `enabled` once the card is near the visible area (a list can hold 200). */
function useDocument(document: Pick<Known, 'kind' | 'id'>, enabled: boolean) {
  const receipt = useQuery({ ...commandQuery('receipt.get', { id: document.id }), enabled: enabled && document.kind === 'receipt' });
  const invoice = useQuery({ ...commandQuery('invoice.get', { id: document.id }), enabled: enabled && document.kind === 'invoice' });
  return document.kind === 'receipt' ? { kind: 'receipt' as const, query: receipt, receipt: receipt.data } : { kind: 'invoice' as const, query: invoice, invoice: invoice.data?.document };
}

/** The values of one document: those of the proposal at once, the whole of the document once it is read. */
function DocumentFacts({ known, near, bookingDate }: { known: Known; near: boolean; bookingDate: string }) {
  const { t, money, date } = useI18n();
  const loaded = useDocument(known, near);
  const day = (value: string | null | undefined): string | null => (value === null || value === undefined ? null : date(value));
  const amount = (value: number | null | undefined, currency: string): string | null => (value === null || value === undefined ? null : money(value, currency));
  const receipt = loaded.kind === 'receipt' ? loaded.receipt : undefined;
  const invoice = loaded.kind === 'invoice' ? loaded.invoice : undefined;
  const open = [t('bankStrongList.doc.open'), money(known.openAmount, known.currency)] as const;

  let facts: ReadonlyArray<readonly [string, ReactNode]>;
  if (receipt !== undefined) {
    const currency = receipt.currency ?? known.currency;
    const from = receipt.serviceDateFrom;
    const to = receipt.serviceDateTo;
    facts = [
      [t(receipt.direction === 'income' ? 'bankStrongList.doc.customer' : 'bankStrongList.doc.supplier'), receipt.supplierName],
      [t('bankStrongList.doc.number'), receipt.documentNumber],
      [t('bankStrongList.doc.receiptDate'), day(receipt.issueDate)],
      [t('bankStrongList.doc.service'), from !== null && to !== null && from !== to ? `${date(from)} – ${date(to)}` : day(from ?? to)],
      [t('bankStrongList.doc.due'), day(receipt.dueDate)],
      [t('bankStrongList.doc.gross'), amount(receipt.grossTotal, currency)],
      [t('bankStrongList.doc.net'), amount(receipt.netTotal, currency)],
      [t('bankStrongList.doc.tax'), amount(receipt.taxTotal, currency)],
      open,
    ];
  } else if (invoice !== undefined) {
    facts = [
      [t('bankStrongList.doc.customer'), invoice.contactName],
      [t('bankStrongList.doc.number'), invoice.number],
      [t('bankStrongList.doc.invoiceDate'), day(invoice.issueDate)],
      [t('bankStrongList.doc.due'), day(invoice.dueDate)],
      [t('bankStrongList.doc.total'), amount(invoice.totals.gross, invoice.currency)],
      [t('bankStrongList.doc.open'), money(invoice.openAmount, invoice.currency)],
      [t('bankStrongList.doc.title'), invoice.title],
    ];
  } else {
    facts = [
      [t(known.kind === 'invoice' ? 'bankStrongList.doc.customer' : 'bankStrongList.doc.supplier'), known.name],
      [t('bankStrongList.doc.number'), known.number],
      [t('bankStrongList.doc.date'), day(known.date)],
      open,
    ];
  }
  return (
    <div className="stack-sm">
      <Facts rows={facts} />
      {near && loaded.query.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {loaded.query.isError && <ErrorNotice error={loaded.query.error} />}
      {receipt !== undefined && <ReceiptLines receipt={receipt} currency={receipt.currency ?? known.currency} bookingDate={bookingDate} />}
    </div>
  );
}

/** "Beleg hier anzeigen" and "Beleg in neuem Tab öffnen" for one document. Nothing of its file is asked for before the click: every opening is logged. */
function DocumentActions({ known, near, several, shown, onToggle }: { known: Pick<Known, 'kind' | 'id' | 'number'>; near: boolean; several: boolean; shown: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  const canFiles = useCan('files:read');
  const loaded = useDocument(known, near);
  const hasFile = loaded.kind === 'receipt' ? (loaded.receipt === undefined ? undefined : loaded.receipt.files.length > 0) : loaded.invoice === undefined ? undefined : loaded.invoice.pdfFileId !== null;
  const toggle = t(`bankStrongList.${shown ? 'hide' : 'show'}.${known.kind}`);
  const named = (text: string): string => (several ? `${text}: ${known.number ?? t('bankSuggest.noNumber')}` : text);
  return (
    <div className={styles['docActions']}>
      {canFiles && hasFile === true && (
        <button type="button" className="btn btn-sm" aria-expanded={shown} aria-label={named(toggle)} onClick={onToggle}>
          {toggle}
        </button>
      )}
      {known.kind === 'invoice' ? (
        <Link to="/invoices/$invoiceId" params={{ invoiceId: known.id }} target="_blank" rel="noopener" aria-label={named(t('bankStrongList.newTab.invoice'))}>
          {t('bankStrongList.newTab.invoice')}
        </Link>
      ) : (
        <Link to="/receipts/$receiptId" params={{ receiptId: known.id }} target="_blank" rel="noopener" aria-label={named(t('bankStrongList.newTab.receipt'))}>
          {t('bankStrongList.newTab.receipt')}
        </Link>
      )}
      {canFiles && hasFile === false && <span className="muted">{t(known.kind === 'receipt' ? 'review.noFile' : 'bankStrongList.noFile.invoice')}</span>}
    </div>
  );
}

/** The file of a document inside its card. */
function Preview({ document }: { document: Pick<Known, 'kind' | 'id' | 'number'> }) {
  const { t } = useI18n();
  const loaded = useDocument(document, true);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (loaded.kind === 'invoice') {
    const fileId = loaded.invoice?.pdfFileId;
    if (fileId === null || fileId === undefined) return null;
    return (
      <div className={styles['preview']} data-testid="bank-strong-preview">
        <DocumentViewer fileId={fileId} mimeType="application/pdf" fileName={`${loaded.invoice?.number ?? 'invoice'}.pdf`} defaultFit="width" />
      </div>
    );
  }
  const files = loaded.receipt?.files ?? [];
  const file = files.find((candidate) => candidate.id === chosen) ?? files[0];
  if (file === undefined) return null;
  return (
    <div className="stack-sm" data-testid="bank-strong-preview">
      {files.length > 1 && (
        <div className="cluster" role="group" aria-label={t('bankStrongList.files')}>
          {labelFiles(files).map((entry) => (
            <button key={entry.file.id} type="button" className="btn btn-sm" aria-pressed={entry.file.id === file.id} onClick={() => setChosen(entry.file.id)}>
              {t(entry.role === 'page' ? 'rfiles.page' : 'rfiles.attachment', { number: entry.number })}
            </button>
          ))}
        </div>
      )}
      <div className={styles['preview']}>
        <DocumentViewer key={file.id} fileId={file.id} mimeType={file.mimeType} fileName={file.originalName} pageRange={pageRangeOf(file)} defaultFit="width" />
      </div>
    </div>
  );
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
  const actions = (document: Pick<Known, 'kind' | 'id' | 'number'>) => (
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
      {preview !== undefined && <Preview document={preview} />}
    </div>
  );
}
