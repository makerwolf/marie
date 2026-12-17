import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import type { Report } from './yearEndModel';

/** What the person must know before typing the figures: one notice per note code of the report, in plain words. */
export function Notices({ report }: { report: Report }) {
  const { t, money } = useI18n();
  const year = String(report.year);
  const items: { code: string; kind: 'info' | 'warn'; body: React.ReactNode }[] = [];
  for (const code of report.notes) {
    switch (code) {
      case 'figures_for_typing':
        items.push({ code, kind: 'info', body: t('yearEnd.note.figures_for_typing') });
        break;
      case 'form_assumed':
        items.push({ code, kind: 'warn', body: t('yearEnd.note.form_assumed', { version: report.form?.version ?? '?', assumedFrom: report.form?.assumedFrom ?? '?' }) });
        break;
      case 'no_form_for_year':
        items.push({ code, kind: 'warn', body: t('yearEnd.note.no_form_for_year', { year }) });
        break;
      case 'previous_year_without_form':
        items.push({ code, kind: 'info', body: t('yearEnd.note.previous_year_without_form') });
        break;
      case 'planned_depreciation':
        items.push({
          code,
          kind: 'warn',
          body: (
            <>
              {t('yearEnd.note.planned_depreciation', { amount: money(report.plannedDepreciation.amount, report.currency), count: report.plannedDepreciation.assets })}{' '}
              <Link to="/assets" search={{ year: report.year }}>
                {t('yearEnd.note.planned_depreciation.link', { year })}
              </Link>
            </>
          ),
        });
        break;
      case 'non_deductible_input_tax_in_vat_paid':
        items.push({ code, kind: 'info', body: t('yearEnd.note.non_deductible_input_tax_in_vat_paid') });
        break;
      case 'non_deductible_without_correction_line':
        items.push({ code, kind: 'warn', body: t('yearEnd.note.non_deductible_without_correction_line') });
        break;
      case 'unassigned_accounts':
        items.push({ code, kind: 'warn', body: t('yearEnd.note.unassigned_accounts') });
        break;
    }
  }
  if (report.profitVatTreatment === 'gross' && report.form !== null) items.splice(1, 0, { code: 'gross_method', kind: 'info', body: t('yearEnd.note.gross_method') });
  return (
    <div className="stack-sm" data-testid="year-end-notes">
      {items.map((item) => (
        <Alert key={item.code} kind={item.kind} live={false}>
          <span data-note={item.code}>{item.body}</span>
        </Alert>
      ))}
    </div>
  );
}
