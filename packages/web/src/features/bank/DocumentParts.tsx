import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useAccounts } from '../journal/shared';
import { labelFiles, pageRangeOf } from '../receipts/receiptFilesModel';
import { taxCodeLabelOf, useTaxCodes } from '../receipts/taxCodes';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import styles from './Bank.module.css';

/** The parts that show a receipt or an invoice: its values and lines, the buttons for its file, and the file itself. */

export type DocumentKind = 'invoice' | 'receipt';

/** What the caller knows about a document before it is read: shown until then, and when reading it fails. */
export interface KnownDocument {
  readonly kind: DocumentKind;
  readonly id: string;
  readonly number: string | null;
  readonly name: string | null;
  readonly date: string | null;
  /** What is still open; left out where there is no open amount to show (an approval). */
  readonly openAmount?: number;
  readonly currency: string;
}

export const keyOf = (document: { kind: DocumentKind; id: string }): string => `${document.kind}-${document.id}`;

export function Facts({ rows }: { rows: ReadonlyArray<readonly [label: string, value: ReactNode]> }) {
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

export function ReceiptLines({ receipt, currency, bookingDate }: { receipt: CommandOutput<'receipt.get'>; currency: string; bookingDate: string }) {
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
export function useDocument(document: Pick<KnownDocument, 'kind' | 'id'>, enabled: boolean) {
  const receipt = useQuery({ ...commandQuery('receipt.get', { id: document.id }), enabled: enabled && document.kind === 'receipt' });
  const invoice = useQuery({ ...commandQuery('invoice.get', { id: document.id }), enabled: enabled && document.kind === 'invoice' });
  return document.kind === 'receipt' ? { kind: 'receipt' as const, query: receipt, receipt: receipt.data } : { kind: 'invoice' as const, query: invoice, invoice: invoice.data?.document };
}

/** The values of one document: those of the proposal at once, the whole of the document once it is read. */
export function DocumentFacts({ known, near, bookingDate }: { known: KnownDocument; near: boolean; bookingDate: string }) {
  const { t, money, date } = useI18n();
  const loaded = useDocument(known, near);
  const day = (value: string | null | undefined): string | null => (value === null || value === undefined ? null : date(value));
  const amount = (value: number | null | undefined, currency: string): string | null => (value === null || value === undefined ? null : money(value, currency));
  const receipt = loaded.kind === 'receipt' ? loaded.receipt : undefined;
  const invoice = loaded.kind === 'invoice' ? loaded.invoice : undefined;
  const open = [t('bankStrongList.doc.open'), known.openAmount === undefined ? null : money(known.openAmount, known.currency)] as const;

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
      [t('bankStrongList.doc.open'), known.openAmount === undefined ? null : money(invoice.openAmount, invoice.currency)],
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
export function DocumentActions({ known, near, several, shown, onToggle, quietNoFile = false }: { known: Pick<KnownDocument, 'kind' | 'id' | 'number'>; near: boolean; several: boolean; shown: boolean; onToggle: () => void; /** The caller says above that there is no file. */ quietNoFile?: boolean }) {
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
      {canFiles && hasFile === false && !quietNoFile && <span className="muted">{t(known.kind === 'receipt' ? 'review.noFile' : 'bankStrongList.noFile.invoice')}</span>}
    </div>
  );
}

/** The file of a document inside its card. */
export function DocumentPreview({ document, keysWithin = false }: { document: Pick<KnownDocument, 'kind' | 'id' | 'number'>; keysWithin?: boolean }) {
  const { t } = useI18n();
  const loaded = useDocument(document, true);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (loaded.kind === 'invoice') {
    const fileId = loaded.invoice?.pdfFileId;
    if (fileId === null || fileId === undefined) return null;
    return (
      <div className={styles['preview']} data-testid="bank-strong-preview" data-file-viewer>
        <DocumentViewer fileId={fileId} mimeType="application/pdf" fileName={`${loaded.invoice?.number ?? 'invoice'}.pdf`} defaultFit="width" keysWithin={keysWithin} />
      </div>
    );
  }
  const files = loaded.receipt?.files ?? [];
  const file = files.find((candidate) => candidate.id === chosen) ?? files[0];
  if (file === undefined) return null;
  return (
    <div className="stack-sm" data-testid="bank-strong-preview" data-file-viewer>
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
        <DocumentViewer key={file.id} fileId={file.id} mimeType={file.mimeType} fileName={file.originalName} pageRange={pageRangeOf(file)} defaultFit="width" keysWithin={keysWithin} />
      </div>
    </div>
  );
}
