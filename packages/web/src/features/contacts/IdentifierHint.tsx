import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { useDebounced } from '../receipts/useDebounced';
import { localized } from './model';

/**
 * What the country module says about the format of a VAT ID or a tax number, next to the field. It is a format check and says
 * so: never "valid". Whether a number is assigned to anybody is not checked by MARIE (there is no online check).
 */
export function IdentifierHint({ kind, value, country }: { kind: 'vat_id' | 'tax_number'; value: string; country?: string | null }) {
  const { t, locale } = useI18n();
  const settled = useDebounced(value.trim(), 400);
  const check = useQuery({
    ...commandQuery('identifier.check', { kind, value: settled, ...(country !== undefined && country !== null && country !== '' && { country }) }, 60_000),
    enabled: settled !== '',
  });
  if (value.trim() === '' || check.data === undefined) return null;
  if (check.data.looksRight) {
    return (
      <span data-testid="identifier-hint" data-state="ok">
        {t('identifier.formatOk')}
        {check.data.message !== null && ` ${localized(check.data.message, locale)}`}
      </span>
    );
  }
  return (
    <span data-testid="identifier-hint" data-state="hint">
      {t('identifier.formatHint')} {check.data.message === null ? '' : localized(check.data.message, locale)}
    </span>
  );
}
