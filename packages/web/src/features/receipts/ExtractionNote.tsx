import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import type { ReceiptDetail } from './receiptModel';

type Extraction = NonNullable<ReceiptDetail['extraction']>;

/** The problem codes of the reader the screen can say in words; any other shows the reader's own message. */
const PROBLEM_KEYS = {
  amount_precision: 'extraction.problem.amount_precision',
  amount_invalid: 'extraction.problem.amount_invalid',
  rate_invalid: 'extraction.problem.rate_invalid',
  decimal_invalid: 'extraction.problem.decimal_invalid',
  date_invalid: 'extraction.problem.date_invalid',
  breakdown_differs_from_totals: 'extraction.problem.breakdown_differs_from_totals',
  gross_differs: 'extraction.problem.gross_differs',
  lines_not_taken: 'extraction.problem.lines_not_taken',
} as const;

const isKnownProblem = (code: string): code is keyof typeof PROBLEM_KEYS => Object.hasOwn(PROBLEM_KEYS, code);

/** ebInterface names its version `6p1`; a person reads 6.1. */
const versionLabel = (specification: string | null): string | undefined => (specification === null ? undefined : specification.replace(/p/gu, '.'));

/**
 * Where the values of a receipt come from when a reader took them out of a structured e-invoice (ADR-0029): the format in words, whether
 * the invoice was attached to a PDF, and what the reader doubted. A quiet note above the fields; the fields stay ordinary fields.
 */
export function ExtractionNote({ extraction }: { extraction: Extraction | null }) {
  const { t } = useI18n();
  // A run of a local model (ADR-0030) has a note of its own; until the screens for it exist nothing is shown for it.
  if (extraction === null || extraction.method !== 'structured') return null;
  const version = extraction.syntax === 'ebinterface' ? versionLabel(extraction.specification) : undefined;
  const syntax = version === undefined ? t(`extraction.syntax.${extraction.syntax}`) : t('extraction.syntax.ebinterfaceVersion', { version });
  return (
    <Alert kind="info" title={t('extraction.title')} live={false}>
      <span data-testid="extraction-from">{t(extraction.container === 'pdf' ? 'extraction.from.pdf' : 'extraction.from.xml', { syntax })}</span>
      {extraction.problems.length > 0 && (
        <div className="stack-sm" data-testid="extraction-problems">
          <strong>{t('extraction.problems')}</strong>
          <ul>
            {extraction.problems.map((problem, index) => (
              <li key={`${problem.code}-${index}`} data-code={problem.code}>
                {isKnownProblem(problem.code) ? t(PROBLEM_KEYS[problem.code]) : problem.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Alert>
  );
}
