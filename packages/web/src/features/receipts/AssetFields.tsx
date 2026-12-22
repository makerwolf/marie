import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';
import { InfoTip } from '../../ui/FieldHead';
import styles from './Asset.module.css';
import { assetChoice, type AssetRules } from './assetChoice';
import type { Derived, LineForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

export type { AssetRules } from './assetChoice';
type DerivedLine = Derived['lines'][number];

export interface AssetFieldsProps {
  readonly index: number;
  readonly line: LineForm;
  readonly rules: AssetRules;
  /** Template key of the category of the line: some categories buy no asset. */
  readonly categoryKey: string | null;
  /** The tax code chosen on the line: it decides whether the input tax belongs to the cost. */
  readonly taxCode: TaxCodeInfo | undefined;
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
 * The asset choice of one line, where it is useful (`assetChoice`): a switch "capitalise as an asset", and when it is on the fields
 * the register needs (designation, class, date put into service, useful life, supplier address). Up to the low-value limit the
 * block is folded behind a quiet question, because an asset is in general deducted at once there; below nothing is said at all
 * where no asset can be bought (rent, insurance) or the amount is not known yet.
 */
export function AssetFields({ index, line, rules, categoryKey, taxCode, result, sameCurrency, baseCurrency, creditNote, defaultInServiceDate, disabled, error, onChange }: AssetFieldsProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  // The fold stays as the person left it while the server calculates again; a recalculation changes the figures, not this state.
  const [opened, setOpened] = useState(false);
  const asset = line.asset;
  const choice = assetChoice({ rules, line, categoryKey, code: taxCode, net: result?.net ?? null, gross: result?.gross ?? null, sameCurrency, creditNote, disabled });
  if (choice.visibility === 'hidden') return null;

  const label = (key: string, labels: Record<string, string>): string => labels[i18n.locale] ?? Object.values(labels)[0] ?? key;
  const hint = choice.hint;
  const chosen = asset === null ? undefined : rules.classes.find((candidate) => candidate.key === asset.assetClass);
  const minLife = chosen?.minLifeYears ?? undefined;
  const patch = (change: Partial<NonNullable<LineForm['asset']>>): void => {
    if (asset !== null) onChange({ asset: { ...asset, ...change } });
  };
  const limit = i18n.money(rules.lowValueLimit, baseCurrency);
  // One tree while the switch is turned on inside the fold: the switch is not mounted again and keeps the keyboard focus.
  const folded = choice.visibility === 'folded' || (choice.foldable && asset !== null);
  const isOpen = opened || asset !== null;
  // Why the switch cannot be used stays in sight; what it does stands behind the "i".
  const blocked = line.privateShare !== null && asset === null;

  const body = (
    <>
      {hint !== undefined && (
        <p className={hint === 'above' ? styles['limitAbove'] : styles['limit']} data-testid="asset-limit" data-limit={hint}>
          {t(`asset.limit.${hint}`, { limit })}
        </p>
      )}
      <div className="field-title">
        <label className={styles['toggle']}>
          <input
            type="checkbox"
            checked={asset !== null}
            disabled={disabled || (creditNote && asset === null) || blocked}
            aria-describedby={`${id}-toggle`}
            onChange={(event) => {
              // Also when a stored choice is turned off: the fold stays open, so the switch stays and keeps the keyboard focus.
              setOpened(true);
              onChange({
                asset: event.target.checked ? { designation: line.description, assetClass: null, inServiceDate: defaultInServiceDate, life: '', supplierAddress: '' } : null,
              });
            }}
          />
          <span>{t('asset.toggle')}</span>
        </label>
        {!blocked && (
          <InfoTip id={`${id}-toggle`} about={t('asset.toggle')}>
            {t('asset.toggle.hint')}
          </InfoTip>
        )}
      </div>
      {line.importedAsset && (
        <p className="hint" data-testid="asset-imported">
          {t('asset.imported')}
        </p>
      )}
      {blocked && (
        <p className="hint" id={`${id}-toggle`}>
          {t('asset.blockedByPrivateShare')}
        </p>
      )}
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
          <DateField label={t('asset.inService')} text={asset.inServiceDate} onTextChange={(text) => patch({ inServiceDate: text })} error={error('asset.inServiceDate')} info={t('asset.inService.hint')} readOnly={disabled} name={`asset-in-service-${index}`} />
          <TextField
            label={t('asset.life')}
            value={asset.life}
            onChange={(event) => patch({ life: event.target.value })}
            error={error('asset.life')}
            // A proposal without a source asks for a confirmation, so it stays in sight; the minimum of the law is an explanation.
            hint={minLife === undefined ? t('asset.life.hint') : undefined}
            info={
              chosen === undefined || minLife === undefined
                ? undefined
                : chosen.citation === null
                  ? t('asset.life.minOnly', { years: minLife })
                  : t('asset.life.min', { years: minLife, citation: chosen.citation })
            }
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            name={`asset-life-${index}`}
          />
          <div className={styles['wide']}>
            <TextField label={t('asset.supplierAddress')} value={asset.supplierAddress} onChange={(event) => patch({ supplierAddress: event.target.value })} info={t('asset.supplierAddress.hint')} autoComplete="off" name={`asset-address-${index}`} />
          </div>
        </fieldset>
      )}
    </>
  );

  return (
    <div className={folded && !isOpen ? styles['assetFolded'] : styles['asset']} data-testid="asset-line" data-folded={folded ? 'true' : undefined}>
      {folded ? (
        <details className={styles['fold']} open={isOpen} data-testid="asset-fold">
          <summary
            className={styles['foldSummary']}
            onClick={(event) => {
              // The state is ours: the switch inside keeps the fold open while it is on, and the browser must not decide otherwise.
              event.preventDefault();
              if (asset === null) setOpened(!opened);
            }}
          >
            {t('asset.fold')}
          </summary>
          {isOpen && body}
        </details>
      ) : (
        body
      )}
    </div>
  );
}
