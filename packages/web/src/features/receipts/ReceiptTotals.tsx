import { useRef, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { InfoTip } from '../../ui/FieldHead';
import { FieldMark, infoParts } from './FieldMark';
import type { TotalsMarkInfo } from './extractionModel';
import { missingLine, totalsView, type DocumentTotals, type Sums, type TotalsKey, type TotalsView } from './receiptTotalsModel';
import styles from './ReceiptTotals.module.css';

/** What a receipt adds to the plain sums: the amounts of its document. */
export interface DocumentCompare {
  readonly totals: DocumentTotals | null;
  readonly expense: boolean;
  /** A credit note of a supplier: what is recorded is no expense. */
  readonly creditNote?: boolean | undefined;
  /** The reading of the totals was not sure, on a receipt whose marks are no longer shown (read only): nothing then says that they match. */
  readonly unsureReading?: boolean | undefined;
  /** How sure the reading of the totals is; absent: nothing was read, or the marks are not shown. */
  readonly mark?: TotalsMarkInfo | undefined;
  /** "Misread": the totals follow the lines from now on. */
  readonly onDrop: () => void;
}

export interface ReceiptTotalsProps {
  /** Absent: a booking or a template without a document, which shows the sums only. */
  readonly document?: DocumentCompare | undefined;
  readonly sums: Sums | null;
  readonly lineCount: number;
  readonly hasUntaxedLine: boolean;
  /** A line has a private share or is an asset: what is booked is then not simply the expense. */
  readonly splitBooking: boolean;
  /** The sums are still those of older input. */
  readonly pending: boolean;
  readonly currency: string;
  readonly readOnly: boolean;
  readonly rates: readonly number[];
  readonly onAddLine: (line: { readonly gross: number; readonly tax: number | null }) => void;
}

const ROWS = ['net', 'tax', 'gross'] as const;

/** The one place under the lines where the amounts of a receipt stand. */
export function ReceiptTotals(props: ReceiptTotalsProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { document, sums, pending, currency, readOnly } = props;
  const area = useRef<HTMLDivElement>(null);
  const money = (value: number): string => i18n.money(value, currency);
  const shownMoney = (value: number | null | undefined): string => (value === null || value === undefined ? '–' : money(value));

  // While the server calculates, what was said before stays: a difference computed from old sums would only flash.
  const settled = useRef<TotalsView | undefined>(undefined);
  const current = totalsView({ sums, lineCount: props.lineCount, document: document?.totals ?? null, expense: document?.expense ?? false, hasUntaxedLine: props.hasUntaxedLine });
  // Without lines no sum is used, so there is nothing to wait for.
  if (!pending || current.kind === 'empty') settled.current = current;
  const view: TotalsView = settled.current ?? { kind: 'rows', sums, match: null };

  const mark = document?.totals != null && document.mark !== undefined && document.mark.level !== 'supported' ? document.mark : undefined;
  const markInfo = mark === undefined ? undefined : infoParts(...mark.reasons.map((reason) => t(`extraction.reason.${reason}`)));
  const markNode = (): ReactNode =>
    mark === undefined ? null : (
      <span className={styles['mark']}>
        <FieldMark info={mark} />
        {markInfo !== undefined && (
          <InfoTip id="totals-mark-info" about={t('amounts.totals')}>
            {markInfo}
          </InfoTip>
        )}
      </span>
    );

  /** Under the rows: the reading to look at, or that they agree with the document. */
  const verdict = (match: 'exact' | 'rounding' | null): ReactNode => {
    if (mark !== undefined) {
      return (
        <div className={styles['unsure']} data-testid="totals-unsure">
          {markNode()}
          <p>{t('totals.unsure')}</p>
        </div>
      );
    }
    if (match === null || document?.unsureReading === true) return null;
    return (
      <p className={styles['matches']} data-testid="totals-match">
        <Icon name="check" size={16} />
        <span>{t(match === 'exact' ? 'totals.matches' : 'totals.matchesRounded')}</span>
      </p>
    );
  };

  const row = (key: TotalsKey, label: ReactNode, value: string, options: { large?: boolean; testId?: string; note?: ReactNode } = {}): ReactNode => (
    <div key={key} className={options.large === true ? styles['large'] : undefined}>
      <dt>
        {label}
        {options.note !== undefined && <span className={styles['note']}>{options.note}</span>}
      </dt>
      <dd className="num" data-testid={options.testId ?? `total-${key}`}>
        {value}
      </dd>
    </div>
  );
  const plainRows = (values: Sums | null): ReactNode => (
    <dl className={styles['rows']}>{ROWS.map((key) => row(key, t(`amounts.${key}`), shownMoney(values?.[key]), { large: key === 'gross' }))}</dl>
  );

  const addButton = (gross: number, label: 'totals.addLine' | 'totals.createLine'): ReactNode => {
    const totals = document?.totals;
    if (readOnly || totals == null) return null;
    const line = missingLine(totals, label === 'totals.addLine' ? sums : null, gross, props.rates);
    return (
      <button type="button" className="btn btn-sm" disabled={pending} onClick={() => props.onAddLine(line)} data-testid="totals-add-line">
        {t(label, { amount: money(line.gross) })}
      </button>
    );
  };

  let content: ReactNode;
  if (view.kind === 'empty') {
    const [before, after] = t(`totals.empty.${view.field}`, { amount: '{}' }).split('{}');
    content = (
      <div className={styles['empty']}>
        <p data-testid="totals-empty">
          {before}
          <strong className="num" data-testid={`document-${view.field}`}>
            {money(view.value)}
          </strong>
          {after}
        </p>
        {mark !== undefined && verdict(null)}
        {view.field === 'gross' && addButton(view.value, 'totals.createLine')}
      </div>
    );
  } else if (view.kind === 'differs') {
    const stated = document?.totals;
    const amount = money(Math.abs(view.document - view.recorded));
    const title = view.title === 'missing' || view.title === 'excess' ? t(`totals.title.${view.title}`, { amount }) : t(`totals.title.${view.title}`);
    content = (
      <>
        <div className={styles['box']} data-testid="totals-differ">
          <p className={styles['boxTitle']}>
            <Icon name="warning" size={18} />
            <strong>{title}</strong>
          </p>
          <p>{t('totals.compared', { document: money(view.document), recorded: money(view.recorded) })}</p>
        </div>
        <table className={styles['table']}>
          <caption className="visually-hidden">{t('totals.compare')}</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">{t('totals.amount')}</span>
              </th>
              <th scope="col" className="num">
                {t('totals.onDocument')}
                {markNode()}
              </th>
              <th scope="col" className="num">
                {t('totals.recorded')}
              </th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((key) => (
              <tr key={key} className={key === 'gross' ? styles['large'] : undefined}>
                <th scope="row">{t(`amounts.${key}`)}</th>
                <td className="num" data-testid={`document-${key}`}>
                  {shownMoney(stated?.[key])}
                </td>
                <td className="num" data-testid={`total-${key}`}>
                  {money(view.sums[key])}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {mark !== undefined && <p className="hint">{t('totals.unsure')}</p>}
        {!readOnly && document !== undefined && (
          <>
            <div className="cluster">
              {view.title === 'missing' && addButton(view.document, 'totals.addLine')}
              <button
                type="button"
                className="btn btn-sm"
                disabled={pending}
                onClick={() => {
                  // The button goes away with the click: the focus stays at what it was about.
                  area.current?.focus();
                  document.onDrop();
                }}
                data-testid="totals-drop"
              >
                {t('totals.drop', { amount: money(view.recorded) })}
              </button>
            </div>
            <p className="hint">{t('totals.bookAnyway')}</p>
          </>
        )}
      </>
    );
  } else if (view.kind === 'notDeducted' && view.sums.tax === 0) {
    content = (
      <>
        <dl className={styles['rows']}>
          {row('net', t('totals.onReceipt'), money(view.gross), { testId: 'document-gross', note: t('totals.including', { amount: money(view.tax) }) })}
          {row('tax', t('totals.deductible'), money(0), { note: t('totals.notDeducted') })}
          {row('gross', t(props.splitBooking || document?.creditNote === true ? 'totals.booked' : 'totals.expense'), money(view.sums.gross), { large: true })}
        </dl>
        {verdict(view.match)}
      </>
    );
  } else if (view.kind === 'notDeducted') {
    content = (
      <>
        {plainRows(view.sums)}
        {verdict(view.match)}
        <p className="hint" data-testid="totals-rest">
          {t('totals.rest', { document: money(view.tax), recorded: money(view.sums.tax) })}
        </p>
      </>
    );
  } else {
    content = (
      <>
        {plainRows(view.sums)}
        {document !== undefined && verdict(view.match)}
      </>
    );
  }

  return (
    <div ref={area} className={styles['totals']} role="group" aria-label={t('amounts.totals')} tabIndex={-1} data-testid="totals">
      {content}
    </div>
  );
}
