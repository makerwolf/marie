import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { localized } from '../contacts/model';
import type { Suggestion } from './model';

/** The resolver's suggestion with its reason, or - where the country module has no verified rule - the plain statement that the person must choose. */
export function TaxSuggestionNote({ suggestion, loading }: { suggestion: Suggestion | undefined; loading: boolean }) {
  const { t, locale } = useI18n();
  if (loading || suggestion === undefined) return null;
  const best = suggestion.suggestions.find((entry) => entry.isDefault) ?? suggestion.suggestions[0];
  if (best === undefined) {
    return (
      <Alert kind="warn" live={false} title={t('invoice.tax.none.title')}>
        <div className="stack-sm" data-testid="tax-none">
          <span>{suggestion.noSuggestionReason === null ? '' : localized(suggestion.noSuggestionReason, locale)}</span>
          <span>{t('invoice.tax.none.body')}</span>
        </div>
      </Alert>
    );
  }
  const label = suggestion.allowedCodes.find((code) => code.key === best.taxCodeKey);
  const labelText = label === undefined ? best.taxCodeKey : localized(label.labels, locale) || best.taxCodeKey;
  // The common case (a taxable domestic supply, nothing to note) is one calm line; anything else keeps the prominent notice.
  const common = best.isDefault && label?.category === 'taxable' && best.noteKeys.length === 0;
  const reasonText = localized(best.reason, locale);
  // The short form of the reason is what comes before the first colon ("Inlandsleistung"); all of it is behind "Warum?".
  const short = reasonText.includes(':') && reasonText.indexOf(':') < 48 ? reasonText.slice(0, reasonText.indexOf(':')) : reasonText;
  if (common) {
    return (
      <div className="tax-line" data-testid="tax-suggestion">
        <span>
          <strong>{t('invoice.tax.line.title')}</strong> {t('invoice.tax.line.text', { label: labelText })} · {short}
        </span>
        <details>
          <summary>{t('invoice.tax.line.why')}</summary>
          <p>{reasonText}</p>
          <p className="muted">{t('invoice.tax.suggested.note')}</p>
          <p className="muted">
            {best.source.citation}
            {best.source.reviewedByTaxAdvisor ? '' : ` · ${t('invoice.tax.line.unreviewed')}`}
          </p>
        </details>
      </div>
    );
  }
  return (
    <Alert kind="info" live={false} title={t('invoice.tax.suggested.title')}>
      <div className="stack-sm" data-testid="tax-suggestion">
        <span>
          <strong>{labelText}</strong>: {localized(best.reason, locale)}
        </span>
        <span className="muted">{t('invoice.tax.suggested.note')}</span>
      </div>
    </Alert>
  );
}
