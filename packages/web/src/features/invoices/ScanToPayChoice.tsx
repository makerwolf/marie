import { useI18n } from '../../i18n';

interface Props {
  /** The draft's own choice; null follows the organization's setting. */
  choice: boolean | null;
  /** The organization's setting (ADR-0039). */
  setting: boolean;
  hasIban: boolean;
  currency: string;
  disabled: boolean;
  onChange: (choice: boolean | null) => void;
}

/** The switch for the payment code "Zahlen mit Code" on one invoice: shows the value it follows, and says why it is off or without effect. */
export function ScanToPayChoice({ choice, setting, hasIban, currency, disabled, onChange }: Props) {
  const { t } = useI18n();
  const euro = currency === 'EUR';
  const checked = euro && (choice ?? setting);
  const hint = !euro
    ? t('invoice.scanToPay.hint.currency')
    : !hasIban && checked
      ? t('invoice.scanToPay.hint.noIban')
      : choice === null
        ? t(setting ? 'invoice.scanToPay.hint.followsOn' : 'invoice.scanToPay.hint.followsOff')
        : t('invoice.scanToPay.hint.own');
  return (
    <div className="field" data-testid="scan-to-pay">
      <label className="check">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || !euro}
          aria-describedby="invoice-scanToPay-hint"
          // Choosing what the organization's setting says goes back to following it.
          onChange={(event) => onChange(event.target.checked === setting ? null : event.target.checked)}
          data-testid="scan-to-pay-switch"
        />
        <span>{t('invoice.scanToPay')}</span>
      </label>
      <div className="hint" id="invoice-scanToPay-hint">
        {hint}
      </div>
    </div>
  );
}
