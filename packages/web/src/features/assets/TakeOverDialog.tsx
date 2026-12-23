import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import type { CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCommandMutation, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { yearsText } from './assetModel';
import { EntryLink } from './DisposeDialog';

export type Candidate = CommandOutput<'asset.take_over_candidates'>['candidates'][number];

/** Refreshes everything taking over an asset, taking it back or dismissing a proposal changes. */
export async function invalidateAfterTakeOver(client: ReturnType<typeof useQueryClient>): Promise<void> {
  for (const name of ['asset.get', 'asset.list', 'asset.take_over_candidates', 'overview.get', 'journal.list']) await client.invalidateQueries({ queryKey: ['command', name] });
}

/** Years as typed: a whole or half number (`3`, `2,5`, `2.5`); null when it is not one. */
export function parseHalfYears(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(value) || value <= 0 || value > 100) return null;
  return Number.isInteger(value * 2) ? value : null;
}

const FIELD_OF: Record<string, 'dates' | 'value' | 'remainingLife' | 'life'> = {
  take_over_date_invalid: 'dates',
  remaining_value_invalid: 'value',
  remaining_life_missing: 'remainingLife',
  asset_life_too_short: 'life',
};

/**
 * Taking over an asset of the old system (ADR-0028, slice 4): what it is, what it cost, and the remaining value on the
 * carry-over date as it was last filed. A proposal of the import fills the form. The refusals of the server appear at the field they are about.
 */
export function TakeOverDialog({ carryOverDate, candidate, onClose }: { carryOverDate: string; candidate?: Candidate | undefined; onClose: () => void }) {
  const { t, date, money, locale } = useI18n();
  const titleId = useId();
  const client = useQueryClient();
  const { baseCurrency } = useSession().organization;
  const classes = useCommandQuery('asset.classes', {}, { staleTime: 10 * 60_000 });
  const sameCurrency = candidate === undefined || candidate.currency === null || candidate.currency === baseCurrency;
  const old = candidate?.oldSystem;
  const [designation, setDesignation] = useState(old?.designation ?? candidate?.description ?? '');
  const [assetClass, setAssetClass] = useState('');
  // 0 years: written off at once, which the form cannot take: left empty
  const oldLife = old?.usefulLifeYears != null && old.usefulLifeYears > 0 ? String(old.usefulLifeYears) : null;
  const [life, setLife] = useState(oldLife ?? '');
  const [supplierName, setSupplierName] = useState(candidate?.supplierName ?? '');
  const [supplierAddress, setSupplierAddress] = useState('');
  const acquiredOn = old?.acquisitionDate ?? candidate?.date ?? null;
  const [acquired, setAcquired] = useState(acquiredOn !== null ? isoToInput(acquiredOn) : '');
  const [inService, setInService] = useState(acquiredOn !== null ? isoToInput(acquiredOn) : '');
  // in a foreign receipt it is not known which currency the old figures are in: the money stays empty
  const [cost, setCost] = useState(candidate !== undefined && sameCurrency ? minorToInput(old?.cost ?? candidate.net, locale) : '');
  const [value, setValue] = useState(sameCurrency && old?.remainingValue != null ? minorToInput(old.remainingValue, locale) : '');
  const [remainingLife, setRemainingLife] = useState('');
  const [tried, setTried] = useState(false);
  const takeOver = useCommandMutation('asset.take_over', { onSuccess: () => invalidateAfterTakeOver(client) });

  const chosen = classes.data?.classes.find((entry) => entry.key === assetClass);
  const acquiredParsed = parseDateText(acquired);
  const inServiceParsed = parseDateText(inService);
  const costParsed = parseMoneyText(cost);
  const valueParsed = parseMoneyText(value);
  const lifeNumber = Number(life);
  const lifeOk = /^\d+$/u.test(life.trim()) && lifeNumber >= 1 && lifeNumber <= 100;
  const lifeShort = lifeOk && chosen?.minLifeYears != null && lifeNumber < chosen.minLifeYears;
  const remainingLifeParsed = remainingLife.trim() === '' ? undefined : parseHalfYears(remainingLife);
  const remainingLifeBad = remainingLife.trim() !== '' && remainingLifeParsed === null;
  const datesLate = (acquiredParsed.ok && acquiredParsed.iso >= carryOverDate) || (inServiceParsed.ok && inServiceParsed.iso >= carryOverDate);
  const valueTooHigh = costParsed.ok && valueParsed.ok && valueParsed.minor > costParsed.minor;

  const serverMessage = (code: string): string | undefined => {
    if (code === 'take_over_date_invalid') return t('error.domain.take_over_date_invalid');
    if (code === 'remaining_value_invalid') return t('error.domain.remaining_value_invalid');
    if (code === 'remaining_life_missing') return t('error.domain.remaining_life_missing');
    if (code === 'asset_life_too_short') return t('error.domain.asset_life_too_short');
    return undefined;
  };
  const code = takeOver.error instanceof ApiError ? takeOver.error.code : undefined;
  const serverField = code === undefined ? undefined : FIELD_OF[code];
  const serverText = code === undefined ? undefined : serverMessage(code);
  const result = takeOver.data;

  const errors = {
    designation: tried && designation.trim() === '' ? t('asset.error.designation') : undefined,
    assetClass: tried && assetClass === '' ? t('asset.error.class') : undefined,
    life: tried && !lifeOk ? t('asset.error.life') : lifeShort ? t('asset.error.lifeTooShort') : serverField === 'life' ? serverText : undefined,
    acquired: tried && !acquiredParsed.ok ? t('asset.error.date') : undefined,
    inService: tried && !inServiceParsed.ok ? t('asset.error.date') : undefined,
    dates: datesLate ? t('asset.takeOver.error.dates', { date: date(carryOverDate) }) : serverField === 'dates' ? serverText : undefined,
    cost: tried && !costParsed.ok ? t('asset.takeOver.error.amount') : undefined,
    value: tried && !valueParsed.ok ? t('asset.takeOver.error.amount') : valueTooHigh ? t('asset.takeOver.error.valueHigh') : serverField === 'value' ? serverText : undefined,
    remainingLife: remainingLifeBad ? t('asset.takeOver.error.remainingLife') : serverField === 'remainingLife' ? serverText : undefined,
  };

  const submit = (): void => {
    setTried(true);
    if (designation.trim() === '' || assetClass === '' || !lifeOk || lifeShort || !acquiredParsed.ok || !inServiceParsed.ok || datesLate) return;
    if (!costParsed.ok || !valueParsed.ok || valueTooHigh || remainingLifeBad) return;
    takeOver.mutate({
      designation: designation.trim(),
      assetClass,
      acquisitionDate: acquiredParsed.iso,
      inServiceDate: inServiceParsed.iso,
      cost: costParsed.minor,
      usefulLifeYears: lifeNumber,
      remainingValue: valueParsed.minor,
      ...(supplierName.trim() !== '' && { supplierName: supplierName.trim() }),
      ...(supplierAddress.trim() !== '' && { supplierAddress: supplierAddress.trim() }),
      ...(remainingLifeParsed != null && { remainingLifeYears: remainingLifeParsed }),
      ...(candidate !== undefined && { receiptId: candidate.receiptId, candidateKey: candidate.key }),
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          {result === undefined && (
            <button type="submit" form="take-over-form" className="btn btn-primary" disabled={takeOver.isPending} data-testid="confirm-take-over">
              {takeOver.isPending ? t('asset.takeOver.working') : t('asset.takeOver.confirm')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={takeOver.isPending}>
            {result === undefined ? t('common.cancel') : t('common.close')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('asset.takeOver.title')}</h2>
        {result === undefined ? (
          <form
            id="take-over-form"
            className="stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <p data-testid="take-over-date">{t('asset.takeOver.carryOver', { date: date(carryOverDate) })}</p>
            <ul className="hint stack-sm">
              <li>{t('asset.takeOver.note.noExpense')}</li>
              <li>{t('asset.takeOver.note.noEarlier')}</li>
              <li>{t('asset.takeOver.note.zero')}</li>
            </ul>
            {old !== undefined && (
              <p data-testid="take-over-old-system">{t('asset.takeOver.oldSystem')}</p>
            )}
            {old?.saleDate != null && <Alert kind="warn">{t('asset.takeOver.oldSystem.sold', { date: date(old.saleDate) })}</Alert>}
            {candidate !== undefined && !sameCurrency && <Alert kind="warn">{t('asset.takeOver.foreign', { currency: candidate.currency ?? '' })}</Alert>}
            <TextField label={t('asset.designation')} value={designation} onChange={(event) => setDesignation(event.target.value)} error={errors.designation} autoComplete="off" name="take-over-designation" />
            <Field label={t('asset.class')} error={errors.assetClass}>
              {(aria) => (
                <select
                  className="select"
                  {...aria}
                  value={assetClass}
                  onChange={(event) => {
                    const next = classes.data?.classes.find((entry) => entry.key === event.target.value);
                    setAssetClass(next?.key ?? '');
                    if (next !== undefined && oldLife === null) setLife(String(next.proposedLifeYears));
                  }}
                >
                  <option value="">{t('asset.class.placeholder')}</option>
                  {(classes.data?.classes ?? []).map((entry) => (
                    <option key={entry.key} value={entry.key}>
                      {entry.labels[locale] ?? Object.values(entry.labels)[0] ?? entry.key}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <TextField label={t('asset.takeOver.supplierName')} value={supplierName} onChange={(event) => setSupplierName(event.target.value)} autoComplete="off" name="take-over-supplier" />
            <TextField label={t('asset.supplierAddress')} value={supplierAddress} onChange={(event) => setSupplierAddress(event.target.value)} hint={t('asset.supplierAddress.hint')} autoComplete="off" name="take-over-address" />
            <DateField label={t('assets.col.acquired')} text={acquired} onTextChange={setAcquired} error={errors.acquired ?? errors.dates} required name="take-over-acquired" />
            <DateField label={t('asset.inService')} text={inService} onTextChange={setInService} error={errors.inService ?? errors.dates} required name="take-over-in-service" />
            <TextField label={t('asset.takeOver.cost')} value={cost} onChange={(event) => setCost(event.target.value)} error={errors.cost} inputMode="decimal" autoComplete="off" name="take-over-cost" />
            <TextField
              label={t('asset.life')}
              value={life}
              onChange={(event) => setLife(event.target.value)}
              error={errors.life}
              hint={chosen?.minLifeYears != null ? t('asset.life.minOnly', { years: chosen.minLifeYears }) : t('asset.life.hint')}
              inputMode="numeric"
              autoComplete="off"
              name="take-over-life"
            />
            <TextField
              label={t('asset.takeOver.value', { date: date(carryOverDate) })}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              error={errors.value}
              hint={t('asset.takeOver.value.hint')}
              inputMode="decimal"
              autoComplete="off"
              name="take-over-value"
            />
            <TextField
              label={t('asset.takeOver.remainingLife')}
              value={remainingLife}
              onChange={(event) => setRemainingLife(event.target.value)}
              error={errors.remainingLife}
              hint={t('asset.takeOver.remainingLife.hint')}
              inputMode="decimal"
              autoComplete="off"
              name="take-over-remaining-life"
            />
            {takeOver.isError && serverField === undefined && <ErrorNotice error={takeOver.error} />}
          </form>
        ) : (
          <div className="stack" data-testid="take-over-result">
            <Alert kind="ok" title={t('asset.takeOver.done', { designation })} />
            <ul className="stack-sm">
              <li>{t('asset.takeOver.done.value', { amount: money(result.remainingValue, baseCurrency), date: date(result.carryOverDate) })}</li>
              <li>{t('asset.takeOver.done.life', { years: yearsText(result.remainingLifeYears, locale) })}</li>
              <li>
                {t('asset.takeOver.done.entry')} <EntryLink id={result.entryId} />
              </li>
              <li>
                <Link to="/assets/$assetId" params={{ assetId: result.id }}>
                  {t('asset.takeOver.done.open')}
                </Link>
              </li>
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
