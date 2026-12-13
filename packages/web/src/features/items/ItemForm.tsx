import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { callCommand, type CommandInput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { descriptionDraftOf, descriptionPayload } from '../../lib/descriptionText';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { ErrorNotice } from '../../ui/Alert';
import { Field, TextField } from '../../ui/Field';
import { UNITS } from '../invoices/model';
import { localized } from '../contacts/model';
import type { Item } from './model';

type Input = CommandInput<'item.create'>;

interface FormState {
  number: string;
  name: string;
  /** The plain text of the description as the person edits it; the stored structure goes back unchanged while it is as loaded (ADR-0054). */
  description: string;
  descriptionBase: string;
  descriptionRich: Item['description'];
  unit: Item['unit'];
  price: string;
  accountId: string;
  taxCodeKey: string;
}

const blank = (text: string): string | null => (text.trim() === '' ? null : text.trim());

function initialState(item: Item | undefined, locale: string): FormState {
  const description = descriptionDraftOf(item?.description);
  return {
    number: item?.number ?? '',
    name: item?.name ?? '',
    description: description.text,
    descriptionBase: description.base,
    descriptionRich: description.rich,
    unit: item?.unit ?? 'piece',
    price: item === undefined ? '' : minorToInput(item.unitPriceNet, locale),
    accountId: item?.accountId ?? '',
    taxCodeKey: item?.taxCodeKey ?? '',
  };
}

const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Create or change an item of the catalogue. The price is the net price: a line copies it, and a document in gross prices shows
 * it with the rate of the line's tax code. Changing an item changes no draft and no issued document. A change made meanwhile by
 * someone else (version conflict) is said so, and the current version can be loaded.
 */
export function ItemForm({ item, onSaved, onCancel, onReload }: { item?: Item | undefined; onSaved: (item: Item) => void; onCancel?: () => void; onReload?: () => void }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const canLedger = useCan('ledger:read');
  const [state, setState] = useState<FormState>(() => initialState(item, locale));
  const [showMissing, setShowMissing] = useState(false);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]): void => setState((current) => ({ ...current, [key]: value }));
  const accounts = useQuery({ ...commandQuery('account.list', { activeOnly: true }, 5 * 60_000), enabled: canLedger });
  const taxCodes = useQuery({ ...commandQuery('tax_code.list', { on: today() }, 10 * 60_000), enabled: canLedger });
  const incomeAccounts = useMemo(() => (accounts.data?.accounts ?? []).filter((account) => account.kind === 'income'), [accounts.data]);
  const outputCodes = useMemo(() => (taxCodes.data?.codes ?? []).filter((code) => code.direction === 'output' || code.direction === 'both'), [taxCodes.data]);
  const price = state.price.trim() === '' ? undefined : parseMoneyText(state.price);

  const save = useMutation({
    mutationFn: async (): Promise<Item> => {
      const parsed = parseMoneyText(state.price);
      if (!parsed.ok) throw new Error('price');
      const input: Input = {
        number: blank(state.number),
        name: state.name.trim(),
        description: descriptionPayload({ text: state.description, base: state.descriptionBase, rich: state.descriptionRich }),
        unit: state.unit,
        unitPriceNet: parsed.minor,
        accountId: state.accountId === '' ? null : state.accountId,
        taxCodeKey: state.taxCodeKey === '' ? null : state.taxCodeKey,
      };
      const result = item === undefined ? await callCommand('item.create', input) : await callCommand('item.update', { ...input, id: item.id, expectedVersion: item.version });
      return result.item;
    },
    onSuccess: async (saved) => {
      await client.invalidateQueries({ queryKey: ['command', 'item.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'item.get'] });
      onSaved(saved);
    },
  });
  const conflict = save.error instanceof ApiError && save.error.code === 'item_version_conflict';

  const nameError = showMissing && state.name.trim() === '' ? t('form.required') : undefined;
  const priceError = price === undefined ? (showMissing ? t('form.required') : undefined) : price.ok ? undefined : price.code === 'ambiguous' ? t('invoice.line.price.ambiguous') : t('invoice.line.price.invalid');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (state.name.trim() === '' || price === undefined || !price.ok) return;
    save.mutate();
  };

  return (
    <form id="item-form" className="stack" onSubmit={submit} noValidate data-testid="item-form">
      {save.error !== null && <ErrorNotice error={save.error} />}
      {conflict && onReload !== undefined && (
        <div>
          <button type="button" className="btn" onClick={onReload}>
            {t('item.reload')}
          </button>
        </div>
      )}
      <TextField label={t('item.name')} value={state.name} onChange={(event) => set('name', event.target.value)} error={nameError} required autoComplete="off" maxLength={300} />
      <TextField label={t('item.number')} value={state.number} onChange={(event) => set('number', event.target.value)} hint={t('item.number.hint')} autoComplete="off" maxLength={50} />
      <Field label={t('item.description')} hint={t('item.description.hint')}>
        {(aria) => <textarea className="input" rows={3} {...aria} value={state.description} onChange={(event) => set('description', event.target.value)} maxLength={4000} />}
      </Field>
      <div className="cluster">
        <Field label={t('item.unit')}>
          {(aria) => (
            <select className="select" {...aria} value={state.unit} onChange={(event) => set('unit', event.target.value as Item['unit'])}>
              {UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {t(`invoice.unit.${unit}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <TextField label={t('item.price')} inputMode="decimal" value={state.price} onChange={(event) => set('price', event.target.value)} error={priceError} hint={t('item.price.hint')} autoComplete="off" required />
      </div>
      {canLedger && (
        <>
          <Field label={t('item.account')} hint={t('item.account.hint')}>
            {(aria) => (
              <select className="select" {...aria} value={state.accountId} onChange={(event) => set('accountId', event.target.value)}>
                <option value="">{t('item.account.default')}</option>
                {state.accountId !== '' && !incomeAccounts.some((account) => account.id === state.accountId) && <option value={state.accountId}>{state.accountId}</option>}
                {incomeAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('item.taxCode')} hint={t('item.taxCode.hint')}>
            {(aria) => (
              <select className="select" {...aria} value={state.taxCodeKey} onChange={(event) => set('taxCodeKey', event.target.value)}>
                <option value="">{t('item.taxCode.none')}</option>
                {state.taxCodeKey !== '' && !outputCodes.some((code) => code.key === state.taxCodeKey) && <option value={state.taxCodeKey}>{state.taxCodeKey}</option>}
                {outputCodes.map((code) => (
                  <option key={code.key} value={code.key}>
                    {localized(code.labels, locale) || code.key}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </>
      )}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {t('common.save')}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}
