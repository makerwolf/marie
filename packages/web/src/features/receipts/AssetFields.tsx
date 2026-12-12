import { useId } from 'react';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';
import styles from './Asset.module.css';
import type { Derived, LineForm } from './reviewForm';

export type AssetRules = CommandOutput<'asset.classes'>;
type DerivedLine = Derived['lines'][number];

export type LimitHint = 'above' | 'within' | 'depends';

/**
 * Where a line stands against the low-value limit of the country (ADR-0028). The cost the server compares is the net amount plus
 * the input tax that is not deductible, so it lies between net and gross: net above the limit is above it either way, gross up to
 * it is within it either way, and in between it depends on the deductibility, which the server decides when the receipt is booked.
 */
export function limitHint(limit: number, net: number | null, gross: number | null): LimitHint | undefined {
  if (net === null || gross === null) return undefined;
  const low = Math.min(Math.abs(net), Math.abs(gross));
  const high = Math.max(Math.abs(net), Math.abs(gross));
  if (low === 0) return undefined;
  if (low > limit) return 'above';
  if (high <= limit) return 'within';
  return 'depends';
}

export interface AssetFieldsProps {
  readonly index: number;
  readonly line: LineForm;
  readonly rules: AssetRules;
  readonly result: DerivedLine | undefined;
  /** The hint compares amounts of the base currency only. */
  readonly sameCurrency: boolean;
  readonly baseCurrency: string;
  readonly creditNote: boolean;
  /** What a new asset gets as its date put into service: the date of the receipt, as typed. */
  readonly defaultInServiceDate: string;
  readonly disabled: boolean;
  readonly error: (field: string) => string | undefined;
  readonly onChange: (change: Partial<LineForm>) => void;
}

/**
 * The asset choice of one line: a switch "capitalise as an asset", and when it is on the fields the register needs (designation,
 * class, date put into service, useful life, supplier address). The hint above the switch follows the low-value limit.
 */
export function AssetFields({ index, line, rules, result, sameCurrency, baseCurrency, creditNote, defaultInServiceDate, disabled, error, onChange }: AssetFieldsProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  const asset = line.asset;
  const label = (key: string, labels: Record<string, string>): string => labels[i18n.locale] ?? Object.values(labels)[0] ?? key;
  const hint = !creditNote && sameCurrency ? limitHint(rules.lowValueLimit, result?.net ?? null, result?.gross ?? null) : undefined;
  const chosen = asset === null ? undefined : rules.classes.find((candidate) => candidate.key === asset.assetClass);
  const patch = (change: Partial<NonNullable<LineForm['asset']>>): void => {
    if (asset !== null) onChange({ asset: { ...asset, ...change } });
  };
  const limit = i18n.money(rules.lowValueLimit, baseCurrency);

  return (
    <div className={styles['asset']} data-testid="asset-line">
      {hint !== undefined && (
        <p className={hint === 'above' ? styles['limitAbove'] : styles['limit']} data-testid="asset-limit" data-limit={hint}>
          {t(`asset.limit.${hint}`, { limit })}
        </p>
      )}
      <label className={styles['toggle']}>
        <input
          type="checkbox"
          checked={asset !== null}
          disabled={disabled || (creditNote && asset === null) || (line.privateShare !== null && asset === null)}
          aria-describedby={`${id}-toggle`}
          onChange={(event) =>
            onChange({
              asset: event.target.checked ? { designation: line.description, assetClass: null, inServiceDate: defaultInServiceDate, life: '', supplierAddress: '' } : null,
            })
          }
        />
        <span>{t('asset.toggle')}</span>
      </label>
      {line.importedAsset && (
        <p className="hint" data-testid="asset-imported">
          {t('asset.imported')}
        </p>
      )}
      <p className="hint" id={`${id}-toggle`}>
        {line.privateShare !== null && asset === null ? t('asset.blockedByPrivateShare') : t('asset.toggle.hint')}
      </p>
      {creditNote && asset !== null && <p className="field-error">{t('asset.creditNote')}</p>}

      {asset !== null && (
        <fieldset className={styles['fields']} disabled={disabled} aria-label={t('asset.group', { number: index + 1 })}>
          <TextField label={t('asset.designation')} value={asset.designation} onChange={(event) => patch({ designation: event.target.value })} error={error('asset.designation')} autoComplete="off" name={`asset-designation-${index}`} />
          <Field label={t('asset.class')} error={error('asset.assetClass')}>
            {(aria) => (
              <select
                className="select"
                {...aria}
                value={asset.assetClass ?? ''}
                onChange={(event) => {
                  const next = rules.classes.find((candidate) => candidate.key === event.target.value);
                  patch({ assetClass: next?.key ?? null, ...(next !== undefined && { life: String(next.proposedLifeYears) }) });
                }}
              >
                <option value="">{t('asset.class.placeholder')}</option>
                {rules.classes.map((candidate) => (
                  <option key={candidate.key} value={candidate.key}>
                    {label(candidate.key, candidate.labels)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <DateField label={t('asset.inService')} text={asset.inServiceDate} onTextChange={(text) => patch({ inServiceDate: text })} error={error('asset.inServiceDate')} hint={t('asset.inService.hint')} readOnly={disabled} name={`asset-in-service-${index}`} />
          <TextField
            label={t('asset.life')}
            value={asset.life}
            onChange={(event) => patch({ life: event.target.value })}
            error={error('asset.life')}
            hint={
              chosen?.minLifeYears === null || chosen?.minLifeYears === undefined
                ? t('asset.life.hint')
                : chosen.citation === null
                  ? t('asset.life.minOnly', { years: chosen.minLifeYears })
                  : t('asset.life.min', { years: chosen.minLifeYears, citation: chosen.citation })
            }
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            name={`asset-life-${index}`}
          />
          <div className={styles['wide']}>
            <TextField label={t('asset.supplierAddress')} value={asset.supplierAddress} onChange={(event) => patch({ supplierAddress: event.target.value })} hint={t('asset.supplierAddress.hint')} autoComplete="off" name={`asset-address-${index}`} />
          </div>
        </fieldset>
      )}
    </div>
  );
}
