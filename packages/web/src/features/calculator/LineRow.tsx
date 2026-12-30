import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isQuantityText, minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { ItemNameField } from '../items/ItemNameField';
import type { Item } from '../items/model';
import { UnitField, useUnitText } from '../invoices/UnitField';
import styles from './Calculator.module.css';
import { CommitInput, type Parsed } from './CommitInput';
import { isLarge, useUnsaved, withLine, type Calculation, type Factor, type Line, type LineChange, type Saver } from './model';

/** One factor: the number as it was told, the words it stands in, and a mark where nobody said it. */
function FactorText({ factor, first }: { factor: Factor; first: boolean }) {
  const { t, number, has } = useI18n();
  const unit = (name: string, count: number): string => {
    const key = `calc.toldUnit.${name}`;
    return has(key) ? t(key, { count }) : name;
  };
  return (
    <span className={factor.counted ? undefined : styles['notCounted']}>
      {!first && (factor.op === 'divide' ? ' ÷ ' : ' × ')}
      <strong>
        {number(factor.value, { maximumFractionDigits: 4 })}
        {factor.unit !== 'none' && ` ${unit(factor.unit, factor.value)}`}
        {factor.per !== null && ` ${t('calc.per', { unit: unit(factor.per, 1) })}`}
      </strong>
      {factor.words !== '' && ` („${factor.words}“)`}
      {(factor.origin !== 'told' || factor.doubt !== null) && <span className={factor.origin === 'rule' && factor.doubt === null ? styles['rule'] : styles['assumed']}>{t(factor.origin === 'rule' && factor.doubt === null ? 'calc.origin.rule' : 'calc.origin.assumed')}</span>}
      {factor.doubt !== null && <span className={styles['doubt']}> {t(`calc.doubt.${factor.doubt}`)}</span>}
      {!factor.counted && <span className={styles['doubt']}> ({t('calc.notCounted')})</span>}
    </span>
  );
}

function How({ line }: { line: Line }) {
  const { t, number } = useI18n();
  const { derivation } = line;
  if (derivation === null) return null;
  const { parts, waste, way, assumptions } = derivation;
  if (parts === null && waste === null && assumptions.length === 0) return null;
  // What the code assumed about the way says more than how it was told.
  const wayText = way === null || assumptions.includes('there_and_back') || assumptions.includes('way_not_said') || way === 'not_said' ? undefined : t(`calc.way.${way}`);
  return (
    <div className={styles['how']} data-testid="calc-how">
      <span className="visually-hidden">{t('calc.line.how')}: </span>
      {(parts ?? []).map((part, place) => (
        <span key={place}>
          {(place > 0 || part.sign === 'minus') && (part.sign === 'minus' ? ' − ' : ' + ')}
          {part.factors.map((factor, at) => (
            <FactorText key={at} factor={factor} first={at === 0} />
          ))}
        </span>
      ))}
      {waste !== null && (
        <span>
          {' '}
          {t('calc.waste', { percent: number(waste.percent, { maximumFractionDigits: 2 }) })} („{waste.words}“)
          {waste.doubt !== null && <span className={styles['assumed']}>{t('calc.origin.assumed')}</span>}
        </span>
      )}
      {wayText !== undefined && <span className={styles['note']}>{wayText}</span>}
      {assumptions.map((assumption) => (
        <span key={assumption} className={styles['note']}>
          {t(`calc.assumption.${assumption}`)}
        </span>
      ))}
    </div>
  );
}

/** The name of a line: typing finds items; leaving the field saves the name. */
function NameField({ id, line, disabled, items, loading, change }: { id: string; line: Line; disabled: boolean; items: readonly Item[]; loading: boolean; change: (change: LineChange) => Promise<boolean> }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  useUnsaved(draft !== undefined && draft !== line.name);
  const empty = draft !== undefined && draft.trim() === '';
  const commit = async (next: string, itemId?: string): Promise<void> => {
    if (next.trim() === '') return;
    if (itemId === undefined && next.trim() === line.name) return setDraft(undefined);
    if (await change({ name: next.trim(), ...(itemId !== undefined && { itemId }) })) setDraft((now) => (now === next ? undefined : now));
  };
  return (
    <div className="field" onBlur={() => draft !== undefined && void commit(draft)}>
      <label htmlFor={id}>{t('calc.line.name')}</label>
      <ItemNameField
        id={id}
        value={draft ?? line.name}
        onChange={setDraft}
        onChoose={(item) => {
          setDraft(item.name);
          void commit(item.name, item.id);
        }}
        disabled={disabled}
        invalid={empty}
        describedBy={empty ? `${id}-error` : undefined}
        items={items}
        loading={loading}
      />
      {empty && (
        <div className="field-error" id={`${id}-error`}>
          {t('calc.input.name')}
        </div>
      )}
    </div>
  );
}

function UnitOfLine({ line, disabled, change }: { line: Line; disabled: boolean; change: (change: LineChange) => Promise<boolean> }) {
  const { t } = useI18n();
  const unitText = useUnitText();
  const id = useId();
  const [draft, setDraft] = useState<{ unit: NonNullable<Line['unit']>; unitName: string } | undefined>(undefined);
  useUnsaved(draft !== undefined);
  const shown = draft ?? { unit: line.unit, unitName: line.unitName ?? '' };
  const commit = async (next: NonNullable<typeof draft>): Promise<void> => {
    if (next.unit === 'own' && next.unitName.trim() === '') return;
    if (await change({ unit: next.unit, unitName: next.unit === 'own' ? next.unitName.trim() : null })) setDraft((now) => (now === next ? undefined : now));
  };
  if (line.item !== null) {
    return (
      <div className="field">
        <span className="label">{t('calc.line.unit')}</span>
        <span className={styles['fixed']}>{line.unit === null ? '–' : unitText({ unit: line.unit, unitName: line.unitName })}</span>
      </div>
    );
  }
  return (
    <div className="field" onBlur={(event) => draft?.unit === 'own' && !event.currentTarget.contains(event.relatedTarget) && void commit(draft)}>
      <label htmlFor={id}>{t('calc.line.unit')}</label>
      <UnitField
        id={id}
        unit={shown.unit}
        unitName={shown.unitName}
        unset={t('calc.line.unit.choose')}
        invalid={draft?.unit === 'own' && draft.unitName.trim() === ''}
        disabled={disabled}
        aria-invalid={shown.unit === null ? true : undefined}
        aria-describedby={shown.unit === null ? `${id}-missing` : undefined}
        onChange={(patch) => {
          const unit = patch.unit ?? shown.unit;
          if (unit === null) return;
          const next = { unit, unitName: patch.unitName ?? shown.unitName };
          setDraft(next);
          // The name of an own unit is saved when the person leaves it.
          if (unit !== 'own') void commit(next);
        }}
      />
      {shown.unit === null && (
        <div className="field-error" id={`${id}-missing`}>
          {t('calc.line.unit.missing')}
        </div>
      )}
    </div>
  );
}

/** The tick shows at once what the person chose, and goes back when it could not be saved. */
function ReserveTick({ line, disabled, change }: { line: Line; disabled: boolean; change: (change: LineChange) => Promise<boolean> }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={chosen ?? line.reserve}
        disabled={disabled}
        onChange={(event) => {
          setChosen(event.target.checked);
          void change({ reserve: event.target.checked }).then(() => setChosen(undefined));
        }}
      />
      <span>{t('calc.line.reserve')}</span>
    </label>
  );
}

/** One line of the calculation: what it says, what it costs, where both come from, and what has to be looked at. */
export function LineRow({ line, number: place, calculation, saver, disabled, items, itemsLoading, onRemove }: { line: Line; number: number; calculation: Calculation; saver: Saver; disabled: boolean; items: readonly Item[]; itemsLoading: boolean; onRemove: () => void }) {
  const { t, money, number, locale } = useI18n();
  const currency = useSession().organization.baseCurrency;
  const unitText = useUnitText();
  const client = useQueryClient();
  const nameId = useId();
  const canSaveItems = useCan('items:write');
  const change = (patch: LineChange): Promise<boolean> => saver.save(withLine(line.id, patch));

  const quantityInput = line.quantity === null ? '' : locale === 'en' ? line.quantity : line.quantity.replace('.', ',');
  const parseQuantity = (text: string): Parsed<string | null> => {
    if (text.trim() === '') return { ok: true, value: null };
    return isQuantityText(text) ? { ok: true, value: text.trim().replace(',', '.') } : { ok: false, error: t('calc.input.quantity') };
  };
  const parsePrice = (text: string): Parsed<number | null> => {
    const parsed = parseMoneyText(text);
    if (parsed.ok) return { ok: true, value: parsed.minor };
    return parsed.code === 'empty' ? { ok: true, value: null } : { ok: false, error: t(parsed.code === 'ambiguous' ? 'calc.input.moneyAmbiguous' : 'calc.input.money') };
  };
  const saveAsItem = (): Promise<boolean> =>
    saver.exclusive(async () => {
      if (line.unit === null || line.unitPrice === null) return;
      const { item } = await callCommand('item.create', { name: line.name, unit: line.unit, unitName: line.unitName, unitPriceNet: line.unitPrice });
      void client.invalidateQueries({ queryKey: ['command', 'item.list'] });
      const current = (await callCommand('calculation.get', { id: calculation.id })).calculation;
      const wanted = withLine(line.id, { itemId: item.id })(current);
      if (wanted !== undefined) await saver.store((await callCommand('calculation.update', { id: calculation.id, expectedVersion: current.version, ...wanted })).calculation);
    });

  const large = isLarge(line, calculation.lines);
  const known = line.problems.flatMap((problem) => {
    const key = `calc.problem.${problem}` as 'calc.problem.unknown_item';
    return [t(key)];
  });
  const itemName = (item: NonNullable<Line['item']>): string => (item.number === null ? item.name : `${item.number} ${item.name}`);
  return (
    <li className={styles['line']} aria-label={t('calc.line.label', { number: place, name: line.name })} data-testid="calc-line" data-line-id={line.id} data-open={line.amount === null}>
      <div className={styles['fields']}>
        <div className={styles['name']}>
          <NameField id={nameId} line={line} disabled={disabled} items={items} loading={itemsLoading} change={change} />
        </div>
        <CommitInput numeric label={t('calc.line.quantity')} value={quantityInput} parse={parseQuantity} onCommit={(quantity) => change({ quantity })} missing={t('calc.line.quantity.missing')} disabled={disabled} />
        <UnitOfLine line={line} disabled={disabled} change={change} />
        <CommitInput numeric label={t('calc.line.price')} value={line.unitPrice === null ? '' : minorToInput(line.unitPrice, locale)} parse={parsePrice} onCommit={(unitPrice) => change({ unitPrice })} missing={t('calc.line.price.missing')} disabled={disabled} />
        <div className={`field ${styles['amount']}`}>
          <span className="label">{t('calc.line.amount')}</span>
          <span className={`num ${styles['fixed']}`} data-testid="calc-line-amount">
            {line.amount === null ? <em>{t('calc.line.amount.open')}</em> : money(line.amount, currency)}
          </span>
        </div>
      </div>
      <How line={line} />
      {(large || known.length > 0) && (
        <ul className={styles['look']}>
          {large && <li data-testid="calc-line-large">{t('calc.line.large', { percent: line.shareOfSum ?? 0 })}</li>}
          {known.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      <div className={styles['foot']}>
        <div className={styles['facts']}>
          {line.item !== null && (
            <span>
              {t('calc.line.item', { item: itemName(line.item) })}
              {!disabled && (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => void change({ itemId: null })}>
                  {t('calc.line.item.remove')}
                </button>
              )}
            </span>
          )}
          {line.priceFrom !== null && <span>{t(`calc.line.priceFrom.${line.priceFrom}`)}</span>}
          {line.quantityInEstimate !== null && line.quantityInEstimate !== line.quantity && (
            <span data-testid="calc-line-printed">
              {t('calc.line.reserve.printed', { quantity: `${number(Number(line.quantityInEstimate), { maximumFractionDigits: 3 })} ${line.unit === null ? '' : unitText({ unit: line.unit, unitName: line.unitName })}`.trim() })}
            </span>
          )}
          {line.changed && <span>{t('calc.line.changed')}</span>}
        </div>
        {!disabled && (
          <div className="cluster">
            {line.item === null && line.unit !== null && line.unitPrice !== null && line.proposedItem === null && canSaveItems && (
              <button type="button" className="btn btn-sm" aria-label={t('calc.line.item.save.label', { name: line.name })} onClick={() => void saveAsItem()}>
                {t('calc.line.item.save')}
              </button>
            )}
            <button type="button" className="btn btn-sm" aria-label={t('calc.line.remove.label', { name: line.name })} onClick={onRemove}>
              {t('calc.line.remove')}
            </button>
          </div>
        )}
      </div>
      {line.proposedItem !== null && (
        <p className={styles['proposal']}>
          <span>{t('calc.line.item.proposed', { item: itemName(line.proposedItem) })}</span>
          {!disabled && (
            <button type="button" className="btn btn-sm" onClick={() => void change({ itemId: (line.proposedItem as NonNullable<Line['proposedItem']>).id })}>
              {t('calc.line.item.take')}
            </button>
          )}
        </p>
      )}
      <details className={styles['more']}>
        <summary>{t('calc.line.more')}</summary>
        <div className={styles['moreBody']}>
          <CommitInput numeric label={t('calc.line.purchase')} hint={t('calc.line.purchase.hint')} value={line.purchasePrice === null ? '' : minorToInput(line.purchasePrice, locale)} parse={parsePrice} onCommit={(purchasePrice) => change({ purchasePrice })} disabled={disabled} />
          <ReserveTick line={line} disabled={disabled} change={change} />
        </div>
      </details>
    </li>
  );
}
