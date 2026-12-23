import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n, type Translator } from '../../i18n';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import { Icon } from '../../ui/Icon';
import styles from './Amounts.module.css';
import { LINE_DESCRIPTION_MAX, descriptionAfterCategory, emptyLine, type Derived, type LineForm, type OverrideForm } from './reviewForm';
import { AssetFields, type AssetRules } from './AssetFields';
import { FieldHead, InfoTip, isShown } from '../../ui/FieldHead';
import { infoParts, lineMark } from './FieldMark';
import type { LineMark } from './extractionModel';
import { PrivateShareFields } from './PrivateShareFields';
import { PrivateSplit, type PrivateSplitProps } from './PrivateSplitFields';
import { splitPrivatePart } from './privateSplit';
import { parsePercentText } from '../../lib/moneyInput';
import { categoryDefaultOf, type CategoryDefault } from './privateShareModel';
import type { StatedTotals } from './extractionModel';
import { chipRates, documentRateBp, isOwedCode, lineTaxState, owedSiblingOf, rateFitsLine, taxCodeLabel, taxCodeLabelOf, type TaxCodeInfo } from './taxCodes';

type DerivedLine = Derived['lines'][number];

/** Format errors show at once; "still missing" errors only after the person tried to save or mark ready. */
const FORMAT_ERRORS = new Set(['invalidAmount', 'ambiguousAmount', 'invalidRate']);

/** The mark of a proposal and what stands behind the "i" beside it (finished elements). */
export interface MarkWithInfo {
  readonly mark?: ReactNode;
  readonly info?: ReactNode;
}

export interface AmountBlockProps {
  readonly lines: readonly LineForm[];
  readonly onLines: (lines: readonly LineForm[]) => void;
  readonly override: OverrideForm;
  readonly onOverride: (override: OverrideForm) => void;
  /** The server's calculation for the lines as they stand now; undefined until the first answer. */
  readonly derived: Derived | undefined;
  /** The lines changed and the answer is not here yet. */
  readonly pending: boolean;
  readonly accounts: readonly { id: string; key: string; templateKey?: string | null; name: string; defaultTaxCode: string | null; defaultPrivateShareBp?: number | null; defaultPrivateShareNote?: string | null }[];
  /** The accounts are still being fetched: the category field says so and chooses nothing yet. */
  readonly accountsLoading?: boolean;
  readonly taxCodes: readonly TaxCodeInfo[];
  /** Every code list loaded for the receipt: names a stored code that the shown list lacks. */
  readonly labelCodes?: readonly TaxCodeInfo[];
  readonly currency: string;
  /**
   * For the sentence on a line whose tax the recipient owes: the currency of the books, and whether the VAT scheme may deduct input tax
   * (null: not known, the sentence then says nothing about it). Absent: the currency of the books is EUR and the deduction is not known.
   */
  readonly owed?: { readonly baseCurrency: string; readonly mayDeductInputVat: boolean | null } | undefined;
  readonly disabled: boolean;
  readonly showMissing: boolean;
  /** Messages by field key (`line.0.account`, `line.0.amount`, `amounts`, `override`): from saving, from the server's checks. */
  readonly errors: Readonly<Record<string, string>>;
  readonly warnings: Readonly<Record<string, string>>;
  /** The asset choice per line (ADR-0028): the rules of the country, and what the choice needs from the receipt. Absent: no such control. */
  readonly assets?: {
    readonly rules: AssetRules;
    readonly baseCurrency: string;
    readonly creditNote: boolean;
    /** The date put into service that a new asset starts with (the date of the receipt, as typed). */
    readonly defaultInServiceDate: string;
  } | undefined;
  /** The private share per line (ADR-0051): offered on expense receipts only. */
  readonly privateShare?: boolean | undefined;
  /** The mark of a model's proposal (ADR-0030) for the lines; it stands in the row of the heading, its reason behind the "i" there. The marks of the totals stand on `stated`. */
  readonly marks?: { readonly lines?: MarkWithInfo } | undefined;
  /**
   * The totals the document states (ADR-0057 section 1), read-only: the values, their marks with the reasons, and a sentence per total
   * that the lines do not add up to (the server's check, worded by the page). Absent: nothing was read, or nothing is held any more.
   */
  readonly stated?: {
    readonly totals: StatedTotals;
    readonly marks: { readonly net?: MarkWithInfo | undefined; readonly tax?: MarkWithInfo | undefined; readonly gross?: MarkWithInfo | undefined };
    readonly differs: { readonly net?: string; readonly tax?: string; readonly gross?: string };
    readonly hasLines: boolean;
  } | undefined;
  /**
   * Values the supplier history proposed (ADR-0057 section 6), by the key of the line: while a field still holds the proposed value, it carries the
   * mark of the history. The values are in the form already; this only says where they came from.
   */
  readonly proposed?: ReadonlyMap<string, { readonly accountId?: string | undefined; readonly taxCodeKey?: string | undefined; readonly codeFromDocument?: boolean | undefined }> | undefined;
  /**
   * The marks of a model's proposal per line, by the key of the line (ADR-0057 section 6): the category from the content of the document, the tax code from the category's
   * default, or the quiet history mark that stands instead. The history values just filled in (`proposed`) win over these.
   */
  readonly lineMarks?: ReadonlyMap<string, LineMark> | undefined;
  /** One sentence that earlier receipts of the supplier disagreed on the category, shown above the lines. */
  readonly historyNote?: string | undefined;
  /** A field for the description of each line (a blank one is saved as the name of the category). Absent: the lines have none (a booking without a document). */
  readonly descriptions?: boolean | undefined;
  /** No "printed totals differ" section (a booking without a document has no printed totals). */
  readonly hideOverride?: boolean;
  /** Under the totals: the payment difference of a receipt, which is no line of the document. */
  readonly afterTotals?: ReactNode;
}

/**
 * The private share a line has after its category changed (ADR-0051, default per category): the default of the new category fills a line
 * without a share or with one that an earlier default filled and nobody edited; a share the person typed stays. Never on an asset line.
 * A category proposed from the supplier history counts as a chosen one.
 */
export function privateShareAfterCategoryOf(
  i18n: Pick<Translator, 'percentBp'>,
  enabled: boolean,
  line: LineForm,
  account: { readonly defaultPrivateShareBp?: number | null | undefined; readonly defaultPrivateShareNote?: string | null | undefined } | undefined,
  accountId: string | null,
): Partial<LineForm> {
  if (!enabled || line.asset !== null) return {};
  const untouched = line.privateShare === null || line.privateShare.fromDefault !== undefined;
  if (!untouched) return {};
  const bp = account?.defaultPrivateShareBp ?? null;
  if (account === undefined || accountId === null || bp === null) return line.privateShare === null ? {} : { privateShare: null };
  return { privateShare: { percent: i18n.percentBp(bp).replace(/\s*%/u, ''), note: account.defaultPrivateShareNote ?? '', fromDefault: accountId } };
}

function rateText(i18n: Translator, bp: number | null): string {
  return bp === null ? '' : i18n.number(bp / 100, { maximumFractionDigits: 2 });
}

/**
 * The amount block, as the owner shaped it on real receipts: one line per tax rate; the amount as printed with a gross/net
 * switch; the category and the tax code; tax rate and tax as a linked pair (type one, the server calculates the other);
 * one-click rates; totals as plain text, always the sums of the lines. Every number shown is the server's.
 */
export function AmountBlock(props: AmountBlockProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { lines, derived, pending, taxCodes, disabled } = props;
  const rates = chipRates(taxCodes);
  const accountOptions: ComboOption[] = props.accounts.map((account) => ({ value: account.id, label: account.name, keywords: account.key }));
  const codeByKey = new Map(taxCodes.map((code) => [code.key, code]));

  const update = (index: number, change: Partial<LineForm>): void => props.onLines(lines.map((line, position) => (position === index ? { ...line, ...change } : line)));

  /** Sets the rate (and therefore the typed side of the pair) of a line to the rate a document with this code shows. */
  const withRateOf = (line: LineForm, code: TaxCodeInfo | undefined): Partial<LineForm> =>
    code === undefined ? {} : { rate: rateText(i18n, documentRateBp(code)), rateTyped: true, taxTyped: false, taxStored: false, tax: '' };

  /** The rate text is still the one the previous code gave: nobody typed another, so a new code may replace it. */
  const rateFollowsCode = (line: LineForm): boolean => {
    if (line.rate.trim() === '' || !line.rateTyped) return line.rate.trim() === '' && (!line.taxTyped || line.taxStored === true);
    const previous = line.taxCodeKey === null ? undefined : codeByKey.get(line.taxCodeKey);
    return previous !== undefined && rateText(i18n, documentRateBp(previous)) === line.rate;
  };

  /** What a new code changes in the pair: its rate, unless the tax stored with the receipt already fits that rate (a stated tax off by a cent stays). */
  const rateOfCode = (index: number, line: LineForm, code: TaxCodeInfo | undefined): Partial<LineForm> =>
    !rateFollowsCode(line) || (line.taxStored === true && code !== undefined && rateFitsLine(documentRateBp(code), derived?.lines[index])) ? {} : withRateOf(line, code);

  // The lines (by key) whose tax code was filled in by a category default on this page: not chosen by the person, so a new category may replace it.
  const [autoCodes, setAutoCodes] = useState<ReadonlySet<string>>(() => new Set());
  const setAuto = (key: string, on: boolean): void =>
    setAutoCodes((before) => {
      if (before.has(key) === on) return before;
      const next = new Set(before);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  // The lines whose code the person chose on this page (never changed for them), and those whose proposed owed code followed the category (still a proposal).
  const [handCodes, setHandCodes] = useState<ReadonlySet<string>>(() => new Set());
  const [siblingCodes, setSiblingCodes] = useState<ReadonlySet<string>>(() => new Set());

  const codeOf = (key: string | null): TaxCodeInfo | undefined =>
    key === null ? undefined : (codeByKey.get(key) ?? props.labelCodes?.find((code) => code.key === key));

  /** What a category default changes: an owed code goes only onto a line without tax, so no tax is ever wiped unasked. */
  const fitsAsDefault = (index: number, line: LineForm, code: TaxCodeInfo): boolean =>
    isOwedCode(code) ? lineTaxState(line, derived?.lines[index]) !== 'nonzero' : rateFitsLine(code.rateBp, derived?.lines[index]);
  const pairOfDefault = (index: number, line: LineForm, code: TaxCodeInfo | undefined): Partial<LineForm> =>
    isOwedCode(code) ? withRateOf(line, code) : rateOfCode(index, line, code);

  const chooseCode = (index: number, key: string | null): void => {
    const line = lines[index] as LineForm;
    setAuto(line.key, false);
    setHandCodes((before) => new Set(before).add(line.key));
    const code = key === null ? undefined : codeByKey.get(key);
    // An owed code chosen by the person: the document shows no tax, whatever the line held. Leaving it for no code takes its 0 along.
    const pair = isOwedCode(code)
      ? withRateOf(line, code)
      : code === undefined && isOwedCode(codeOf(line.taxCodeKey)) && line.rate === rateText(i18n, 0)
        ? { rate: '', rateTyped: false, taxTyped: false, taxStored: false, tax: '' }
        : rateOfCode(index, line, code);
    update(index, { taxCodeKey: key, ...pair });
  };

  const chooseAccount = (index: number, accountId: string | null): void => {
    const line = lines[index] as LineForm;
    const account = props.accounts.find((candidate) => candidate.id === accountId);
    const fallback = account?.defaultTaxCode ?? null;
    const share = privateShareAfterCategory(line, account, accountId);
    // A description that is still the name of the category before follows the new one.
    const description = descriptionAfterCategory(line.description, props.accounts.find((candidate) => candidate.id === line.accountId)?.name);
    const text = description === line.description ? {} : { description };
    // A code that was proposed (by the reading, the supplier history or an earlier category default) and not chosen by the person follows the new category: its
    // default when that code is valid here and its rate fits the amounts of the line, else it is cleared. A code the person chose is never touched.
    // A code from the tax category of the e-invoice is what the file states, like one from a note on the document: the default of a category never replaces it.
    const fromFile = line.taxCodeKey !== null && props.proposed?.get(line.key)?.taxCodeKey === line.taxCodeKey && props.proposed.get(line.key)?.codeFromDocument === true;
    const proposedCode =
      !fromFile &&
      line.taxCodeKey !== null &&
      accountId !== null &&
      accountId !== line.accountId &&
      (autoCodes.has(line.key) || props.proposed?.get(line.key)?.taxCodeKey === line.taxCodeKey || ['category', 'history'].includes(props.lineMarks?.get(line.key)?.code ?? ''));
    // An owed code that was only proposed keeps its kind and rate and takes the side of the deduction the new category says (ADR-0070 section 2). A
    // category whose own default is another owed code brings that one; a code that only a default brought follows a default that is not excluded.
    const current = codeOf(line.taxCodeKey);
    const usualCode = fallback === null ? undefined : codeByKey.get(fallback);
    const owedProposal =
      current !== undefined &&
      isOwedCode(current) &&
      accountId !== null &&
      accountId !== line.accountId &&
      !handCodes.has(line.key) &&
      (proposedCode || fromFile || siblingCodes.has(line.key) || ['document', 'foreign'].includes(props.lineMarks?.get(line.key)?.code ?? ''));
    const fromDefault = autoCodes.has(line.key) || props.lineMarks?.get(line.key)?.code === 'category';
    if (owedProposal && !isOwedCode(usualCode) && (!fromDefault || usualCode?.inputDeductible === false)) {
      const sibling = owedSiblingOf(taxCodes, current, usualCode);
      if (sibling !== undefined) {
        setAuto(line.key, false);
        setSiblingCodes((before) => new Set(before).add(line.key));
      }
      update(index, { accountId, ...(sibling !== undefined && { taxCodeKey: sibling.key }), ...share, ...text });
      return;
    }
    if (proposedCode) {
      const fallbackCode = usualCode;
      // The 0 an earlier owed default put on the line is not the document's: the next default sets its own rate.
      const fits = fallbackCode !== undefined && ((autoCodes.has(line.key) && isOwedCode(codeOf(line.taxCodeKey))) || fitsAsDefault(index, line, fallbackCode));
      setAuto(line.key, fits);
      update(index, { accountId, taxCodeKey: fits ? fallback : null, ...share, ...text, ...(fits ? pairOfDefault(index, line, fallbackCode) : {}) });
      return;
    }
    // The category brings its usual tax code, unless one was chosen already.
    const usual = fallback === null ? undefined : codeByKey.get(fallback);
    if (line.taxCodeKey === null && usual !== undefined && (!isOwedCode(usual) || lineTaxState(line, derived?.lines[index]) !== 'nonzero')) {
      setAuto(line.key, true);
      update(index, { accountId, taxCodeKey: fallback, ...share, ...text, ...pairOfDefault(index, line, usual) });
    } else {
      update(index, { accountId, ...share, ...text });
    }
  };

  const privateShareAfterCategory = (line: LineForm, account: AmountBlockProps['accounts'][number] | undefined, accountId: string | null): Partial<LineForm> =>
    privateShareAfterCategoryOf(i18n, props.privateShare === true, line, account, accountId);

  const chooseRate = (index: number, bp: number): void => {
    const line = lines[index] as LineForm;
    // 0 %: the purchase code without tax (direction input, category exempt), if the country offers one; else only the rate is set.
    const matching = bp === 0 ? taxCodes.find((code) => code.rateBp === 0 && code.category === 'exempt' && code.direction === 'input') : taxCodes.find((code) => code.rateBp === bp && code.category === 'taxable');
    const keep = line.taxCodeKey !== null && codeByKey.get(line.taxCodeKey)?.rateBp === bp;
    update(index, { rate: rateText(i18n, bp), rateTyped: true, taxTyped: false, taxStored: false, tax: '', ...(!keep && line.taxCodeKey === null && matching !== undefined && { taxCodeKey: matching.key }) });
  };

  // The line a split made: its description takes the focus once.
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const split = (index: number, amount: string, description: string): ReturnType<PrivateSplitProps['onSplit']> => {
    const made = splitPrivatePart(
      lines,
      index,
      derived?.lines[index],
      { amount, description, defaultDescription: t('privateShare.split.defaultName') },
      { amount: (minor) => i18n.amount(minor, props.currency), percentBp: i18n.percentBp },
    );
    if (!made.ok) return made.problem;
    setFocusKey(made.newKey);
    props.onLines(made.lines);
    return null;
  };

  const totals = derived?.totals ?? null;
  const sums = derived?.sums ?? null;
  return (
    <section className={styles['block']} aria-labelledby="amounts-title" aria-busy={pending}>
      <div className="field-head">
        <span className="field-title">
          <h2 id="amounts-title" className="h3">
            {t('amounts.title')}
          </h2>
          <InfoTip id="amounts-info" about={t('amounts.title')}>
            {props.marks?.lines?.info}
            {infoParts(t('amounts.lead'), t('amounts.totals.hint'))}
          </InfoTip>
        </span>
        {isShown(props.marks?.lines?.mark) && (
          <span id="amounts-lines-mark" className="field-head-mark" data-testid="lines-mark">
            {props.marks?.lines?.mark}
          </span>
        )}
      </div>
      {props.errors['amounts'] !== undefined && <p className="field-error">{props.errors['amounts']}</p>}
      {props.warnings['amounts'] !== undefined && <p className={styles['warn']}>{props.warnings['amounts']}</p>}
      {props.historyNote !== undefined && (
        <p className="hint" data-testid="history-mixed">
          {props.historyNote}
        </p>
      )}
      <ol className={styles['lines']} {...(isShown(props.marks?.lines?.mark) && { 'aria-describedby': 'amounts-lines-mark amounts-info' })}>
        {lines.map((line, index) => (
          <LineEditor
            key={line.key}
            index={index}
            line={line}
            onSplit={(amount, description) => split(index, amount, description)}
            takeFocus={line.key === focusKey}
            onFocused={() => setFocusKey(null)}
            result={derived?.lines[index]}
            pending={pending}
            disabled={disabled}
            accountOptions={accountOptions}
            accountsLoading={props.accountsLoading ?? false}
            taxCodes={taxCodes}
            labelCodes={props.labelCodes ?? taxCodes}
            rates={rates}
            showMissing={props.showMissing}
            error={(field) => props.errors[`line.${index}.${field}`]}
            warning={(field) => props.warnings[`line.${index}.${field}`]}
            canRemove={lines.length > 1 && !disabled}
            onChange={(change) => update(index, change)}
            onAccount={(value) => chooseAccount(index, value)}
            onCode={(value) => chooseCode(index, value)}
            onRate={(bp) => chooseRate(index, bp)}
            onRemove={() => props.onLines(lines.filter((_line, position) => position !== index))}
            currency={props.currency}
            owed={props.owed ?? { baseCurrency: 'EUR', mayDeductInputVat: null }}
            assets={props.assets}
            privateShare={props.privateShare === true}
            descriptions={props.descriptions === true}
            accountName={props.accounts.find((account) => account.id === line.accountId)?.name ?? null}
            categoryKey={props.accounts.find((account) => account.id === line.accountId)?.templateKey ?? null}
            categoryDefault={categoryDefaultOf(props.accounts.find((account) => account.id === line.accountId))}
            accountMark={line.accountId !== null && props.proposed?.get(line.key)?.accountId === line.accountId ? 'history' : line.accountId === null ? undefined : props.lineMarks?.get(line.key)?.account}
            codeMark={line.taxCodeKey !== null && props.proposed?.get(line.key)?.taxCodeKey === line.taxCodeKey ? (props.proposed.get(line.key)?.codeFromDocument === true ? 'einvoice' : 'history') : line.taxCodeKey === null ? undefined : props.lineMarks?.get(line.key)?.code}
          />
        ))}
      </ol>
      {!disabled && (
        <div>
          <button type="button" className="btn btn-sm" onClick={() => props.onLines([...lines, emptyLine()])}>
            <span aria-hidden="true">+</span> {t('amounts.addLine')}
          </button>
        </div>
      )}

      <dl className={styles['totals']} aria-label={t('amounts.totals')} data-testid="totals">
        <div>
          <dt>{t('amounts.net')}</dt>
          <dd className="num" data-testid="total-net">{totals === null ? '–' : i18n.money(totals.net, props.currency)}</dd>
        </div>
        <div>
          <dt>{t('amounts.tax')}</dt>
          <dd className="num" data-testid="total-tax">{totals === null ? '–' : i18n.money(totals.tax, props.currency)}</dd>
        </div>
        <div className={styles['grossTotal']}>
          <dt>{t('amounts.gross')}</dt>
          <dd className="num" data-testid="total-gross">{totals === null ? '–' : i18n.money(totals.gross, props.currency)}</dd>
        </div>
      </dl>
      {props.stated !== undefined && <StatedTotalsBlock stated={props.stated} currency={props.currency} />}
      {props.afterTotals}

      {!disabled && props.hideOverride !== true && (
        <div className="stack-sm">
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-expanded={props.override.open}
            aria-controls="amounts-override"
            onClick={() => props.onOverride({ ...props.override, open: !props.override.open })}
          >
            {t('amounts.override.toggle')}
          </button>
          {props.override.open && (
            <div id="amounts-override" className={styles['override']}>
              <p className="hint">{t('amounts.override.hint')}</p>
              <div className={styles['overrideFields']}>
                {(['net', 'tax', 'gross'] as const).map((field) => (
                  <OverrideInput
                    key={field}
                    label={t(`amounts.${field}`)}
                    value={props.override[field]}
                    onChange={(value) => props.onOverride({ ...props.override, [field]: value })}
                    error={derived?.overrideErrors[field] === undefined ? undefined : t(`amounts.error.${derived.overrideErrors[field]}` as 'amounts.error.invalidAmount')}
                    note={
                      sums !== null && derived !== undefined && derived.warnings.some((warning) => warning.code === 'total_differs' && warning.field === field)
                        ? t('amounts.warn.total_differs', { diff: i18n.money(derived.overrideDiff[field], props.currency) })
                        : undefined
                    }
                  />
                ))}
              </div>
              {props.errors['override'] !== undefined && <p className="field-error">{props.errors['override']}</p>}
            </div>
          )}
        </div>
      )}

      {derived !== undefined && derived.warnings.some((warning) => warning.code !== 'total_differs' && !(warning.code === 'tax_shown_reverse_charge' && isOwedCode(codeOf(lines[warning.line ?? -1]?.taxCodeKey ?? null)))) && (
        <ul className={styles['hints']} aria-label={t('amounts.hints')} data-testid="amount-hints">
          {derived.warnings.map((warning, position) => {
            if (warning.code === 'total_differs' || warning.line === undefined) return null;
            // The line itself says it, with the two ways out (OwedTax).
            if (warning.code === 'tax_shown_reverse_charge' && isOwedCode(codeOf(lines[warning.line]?.taxCodeKey ?? null))) return null;
            const result = derived.lines[warning.line];
            if (result === undefined) return null;
            return (
              <li key={`${warning.code}-${warning.line}-${position}`}>
                <Icon name="info" size={16} />{' '}
                {warning.code === 'rate_differs_from_code'
                  ? t('amounts.warn.rate_differs_from_code', { line: warning.line + 1, rate: i18n.percentBp(result.rateBp ?? 0), codeRate: i18n.percentBp(result.codeRateBp ?? 0) })
                  : warning.code === 'tax_shown_reverse_charge'
                  ? t('amounts.warn.tax_shown_reverse_charge', { line: warning.line + 1, rate: i18n.percentBp(result.rateBp ?? 0) })
                  : t('amounts.warn.rate_snapped', { line: warning.line + 1, from: i18n.percentBp(result.snappedFromBp ?? 0), to: i18n.percentBp(result.rateBp ?? 0) })}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The totals a document states, as read-only values with the marks of the proposal; a total the lines do not add up to says so in a sentence. */
function StatedTotalsBlock({ stated, currency }: { stated: NonNullable<AmountBlockProps['stated']>; currency: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  return (
    <section className={styles['stated']} aria-labelledby={`${id}-title`} data-testid="stated-totals">
      <span className="field-title">
        <h3 id={`${id}-title`} className={styles['statedTitle']}>
          {t('amounts.stated.title')}
        </h3>
        <InfoTip id={`${id}-info`} about={t('amounts.stated.title')}>
          {t('amounts.stated.lead')}
        </InfoTip>
      </span>
      {!stated.hasLines && <p className="hint">{t('amounts.stated.noLines')}</p>}
      <dl className={styles['statedList']}>
        {(['net', 'tax', 'gross'] as const).map((key) => {
          const value = stated.totals[key];
          if (value === undefined) return null;
          const { mark, info } = stated.marks[key] ?? {};
          const differs = stated.differs[key];
          const describedBy = [isShown(mark) ? `${id}-${key}-mark` : undefined, isShown(info) ? `${id}-${key}-info` : undefined, differs !== undefined ? `${id}-${key}-differs` : undefined].filter((entry) => entry !== undefined).join(' ');
          return (
            <div key={key} data-testid={`stated-${key}`}>
              <dt id={`${id}-${key}-label`}>
                {t(`amounts.${key}`)}
                {isShown(info) && (
                  <InfoTip id={`${id}-${key}-info`} about={t(`amounts.${key}`)}>
                    {info}
                  </InfoTip>
                )}
              </dt>
              <dd className="num" {...(describedBy !== '' && { 'aria-describedby': describedBy })} data-testid={`stated-${key}-value`}>
                {i18n.money(value, currency)}
              </dd>
              {isShown(mark) && (
                <dd id={`${id}-${key}-mark`} className={styles['totalMark']}>
                  {mark}
                </dd>
              )}
              {differs !== undefined && (
                <dd id={`${id}-${key}-differs`} className={styles['warn']} data-testid={`stated-${key}-differs`}>
                  {differs}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function OverrideInput({ label, value, onChange, error, note }: { label: string; value: string; onChange: (value: string) => void; error: string | undefined; note: string | undefined }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input num" inputMode="decimal" autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} {...(error !== undefined && { 'aria-invalid': true })} />
      {error !== undefined && <div className="field-error">{error}</div>}
      {note !== undefined && <div className={styles['warn']}>{note}</div>}
    </div>
  );
}

function LineEditor({
  index,
  line,
  result,
  pending,
  disabled,
  accountOptions,
  accountsLoading,
  taxCodes,
  labelCodes,
  rates,
  showMissing,
  error,
  warning,
  canRemove,
  onChange,
  onAccount,
  onCode,
  onRate,
  onRemove,
  currency,
  owed,
  assets,
  privateShare,
  descriptions,
  accountName,
  categoryKey,
  categoryDefault,
  accountMark,
  codeMark,
  onSplit,
  takeFocus,
  onFocused,
}: {
  index: number;
  line: LineForm;
  result: DerivedLine | undefined;
  pending: boolean;
  disabled: boolean;
  accountOptions: readonly ComboOption[];
  accountsLoading: boolean;
  taxCodes: readonly TaxCodeInfo[];
  labelCodes: readonly TaxCodeInfo[];
  rates: readonly number[];
  showMissing: boolean;
  error: (field: string) => string | undefined;
  warning: (field: string) => string | undefined;
  canRemove: boolean;
  onChange: (change: Partial<LineForm>) => void;
  onAccount: (value: string | null) => void;
  onCode: (value: string | null) => void;
  onRate: (bp: number) => void;
  onRemove: () => void;
  currency: string;
  owed: NonNullable<AmountBlockProps['owed']>;
  assets: AmountBlockProps['assets'];
  privateShare: boolean;
  descriptions: boolean;
  accountName: string | null;
  categoryKey: string | null;
  categoryDefault: CategoryDefault | null;
  /** The category / the tax code is a proposal nobody changed: from the supplier history (quiet), from the content of the document, or from the category's default. */
  accountMark: 'history' | 'content' | undefined;
  codeMark: 'history' | 'category' | 'document' | 'noTax' | 'foreign' | 'einvoice' | undefined;
  onSplit: PrivateSplitProps['onSplit'];
  takeFocus: boolean;
  onFocused: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const id = useId();
  const ordinal = index + 1;

  const message = (field: 'amount' | 'rate' | 'tax'): string | undefined => {
    const code = result?.errors[field];
    if (code === undefined) return undefined;
    if (!FORMAT_ERRORS.has(code) && !showMissing) return undefined;
    return t(`amounts.error.${code}` as 'amounts.error.invalidAmount');
  };
  const amountError = message('amount') ?? error('amount');
  const rateError = message('rate');
  const descriptionError = error('description');
  const taxError = message('tax');

  const shownRate = line.rateTyped ? line.rate : result?.rateBp === undefined || result?.rateBp === null ? '' : rateText(i18n, result.rateBp);
  const shownTax = line.taxTyped ? line.tax : result?.tax === undefined || result?.tax === null ? '' : i18n.amount(result.tax, currency);
  const activeRate = result?.rateBp ?? null;

  const share = line.privateShare === null ? undefined : parsePercentText(line.privateShare.percent);
  const allPrivate = privateShare && share?.ok === true && share.basisPoints === 10_000;
  // A wholly private line needs no category; one that is set, or an error on the field, keeps the field.
  const noCategory = allPrivate && line.accountId === null && error('account') === undefined;
  // Not on a line with an asset choice, a wholly private one, or one with a negative amount.
  const offersSplit = !disabled && !allPrivate && line.asset === null && !(result?.complete === true && result.gross !== null && result.gross < 0);

  const chosenCode = taxCodes.find((code) => code.key === line.taxCodeKey) ?? labelCodes.find((code) => code.key === line.taxCodeKey);
  const owedCode = isOwedCode(chosenCode) ? chosenCode : undefined;
  // An owed code on a line that says nothing about tax yet (a proposal filled the code): there is no field to type in, the tax is 0.
  const blankPair = owedCode !== undefined && !disabled && line.rate.trim() === '' && line.tax.trim() === '';
  useEffect(() => {
    if (blankPair) onChange({ rate: rateText(i18n, 0), rateTyped: true, taxTyped: false, taxStored: false, tax: '' });
  });

  const descriptionField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    descriptionField.current?.focus();
    onFocused();
  }, [takeFocus, onFocused]);

  return (
    <li className={styles['line']} data-testid="amount-line">
      <div className={styles['lineHead']}>
        <h3 className={styles['lineTitle']}>{t('amounts.line', { number: ordinal })}</h3>
        {canRemove && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={onRemove} aria-label={t('amounts.removeLine', { number: ordinal })}>
            {t('amounts.remove')}
          </button>
        )}
      </div>

      <div className={styles['lineGrid']}>
        <div>
          {noCategory ? (
            <p className="muted" data-testid="private-no-category">
              {t('privateShare.noCategory')}
            </p>
          ) : (
            <Combobox
              label={t('amounts.category')}
              options={accountOptions}
              loading={accountsLoading}
              value={line.accountId}
              onChange={onAccount}
              disabled={disabled}
              placeholder={t('amounts.category.placeholder')}
              error={error('account')}
              {...lineMark(accountMark, t)}
            />
          )}
        </div>
        <div className="field">
          <FieldHead htmlFor={`${id}-code`} label={t('amounts.taxCode')} {...lineMark(codeMark, t, chosenCode === undefined ? undefined : i18n.percentBp(chosenCode.rateBp))} markId={`${id}-code-mark`} infoId={`${id}-code-info`} />
          <select id={`${id}-code`} className="select" value={line.taxCodeKey ?? ''} disabled={disabled} {...describedByOf([codeMark !== undefined && `${id}-code-mark`, codeMark !== undefined && `${id}-code-info`, owedCode !== undefined && `${id}-owed`])} onChange={(event) => onCode(event.target.value === '' ? null : event.target.value)} {...(error('taxCode') !== undefined && { 'aria-invalid': true })}>
            <option value="">{t('amounts.taxCode.none')}</option>
            {line.taxCodeKey !== null && !taxCodes.some((code) => code.key === line.taxCodeKey) && <option value={line.taxCodeKey}>{taxCodeLabelOf(i18n, labelCodes, line.taxCodeKey)}</option>}
            {taxCodes.map((code) => (
              <option key={code.key} value={code.key}>
                {taxCodeLabel(i18n, code)}
              </option>
            ))}
          </select>
          {/* The server's refusal of tax on an owed line says what OwedTax says beside it, with the button: once is enough. */}
          {error('taxCode') !== undefined && !(owedCode !== undefined && lineTaxState(line, result) === 'nonzero') && <div className="field-error">{error('taxCode')}</div>}
          {warning('taxCode') !== undefined && <div className={styles['warn']}>{warning('taxCode')}</div>}
          {taxCodes.find((code) => code.key === line.taxCodeKey)?.noInputDeduction === true && (
            <div className={styles['warn']} id={`${id}-code-hint`}>
              {t('amounts.taxCode.noInputDeduction')}
            </div>
          )}
        </div>
      </div>

      <div className={styles['amountRow']}>
        <div className="field">
          <label htmlFor={`${id}-amount`}>{t('amounts.printed')}</label>
          <input
            id={`${id}-amount`}
            className="input num"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0,00"
            value={line.amount}
            disabled={disabled}
            onChange={(event) => onChange({ amount: event.target.value })}
            {...(amountError !== undefined && { 'aria-invalid': true, 'aria-describedby': `${id}-amount-error` })}
          />
          {amountError !== undefined && (
            <div className="field-error" id={`${id}-amount-error`}>
              {amountError}
            </div>
          )}
          {warning('amount') !== undefined && <div className={styles['warn']}>{warning('amount')}</div>}
        </div>

        <fieldset className={styles['mode']} disabled={disabled}>
          <legend className="visually-hidden">{t('amounts.mode.legend', { number: ordinal })}</legend>
          {(['gross', 'net'] as const).map((value) => (
            <label key={value} className={styles['modeOption']} data-checked={line.mode === value}>
              <input type="radio" name={`${id}-mode`} value={value} checked={line.mode === value} onChange={() => onChange({ mode: value })} />
              <span>{t(`amounts.mode.${value}`)}</span>
            </label>
          ))}
        </fieldset>

        {owedCode !== undefined ? (
          <OwedTax
            id={`${id}-owed`}
            line={line}
            result={result}
            code={owedCode}
            currency={currency}
            owed={owed}
            disabled={disabled}
            onClear={() => onChange({ rate: rateText(i18n, 0), rateTyped: true, taxTyped: false, taxStored: false, tax: '' })}
          />
        ) : (
          <>
            <div className="field">
              <label htmlFor={`${id}-rate`}>
                {t('amounts.rate')}
              </label>
              <input
                id={`${id}-rate`}
                className={`input num ${line.rateTyped ? '' : styles['derived']}`}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={shownRate}
                disabled={disabled}
                onChange={(event) => onChange({ rate: event.target.value, rateTyped: true, taxTyped: false, taxStored: false, tax: '' })}
                {...(describedByOf([!line.rateTyped && shownRate !== '' && `${id}-rate-calc`, rateError !== undefined && `${id}-rate-error`]))}
                {...(rateError !== undefined && { 'aria-invalid': true })}
              />
              {!line.rateTyped && shownRate !== '' && (
                <div className={styles['calc']} id={`${id}-rate-calc`}>
                  {t('amounts.calculated')}
                </div>
              )}
              {rateError !== undefined && (
                <div className="field-error" id={`${id}-rate-error`}>
                  {rateError}
                </div>
              )}
            </div>

            <div className="field">
              <label htmlFor={`${id}-tax`}>
                {t('amounts.taxAmount')}
              </label>
              <input
                id={`${id}-tax`}
                className={`input num ${line.taxTyped ? '' : styles['derived']}`}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={shownTax}
                disabled={disabled}
                onChange={(event) => onChange({ tax: event.target.value, taxTyped: true, taxStored: false, rateTyped: false, rate: '' })}
                {...(describedByOf([!line.taxTyped && shownTax !== '' && `${id}-tax-calc`, taxError !== undefined && `${id}-tax-error`]))}
                {...(taxError !== undefined && { 'aria-invalid': true })}
              />
              {!line.taxTyped && shownTax !== '' && (
                <div className={styles['calc']} id={`${id}-tax-calc`}>
                  {t('amounts.calculated')}
                </div>
              )}
              {taxError !== undefined && (
                <div className="field-error" id={`${id}-tax-error`}>
                  {taxError}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {!disabled && owedCode === undefined && (
        <div className={styles['chips']} role="group" aria-label={t('amounts.rates.legend', { number: ordinal })}>
          {rates.map((bp) => (
            <button key={bp} type="button" className={styles['rateChip']} aria-pressed={activeRate === bp} onClick={() => onRate(bp)}>
              {i18n.percentBp(bp)}
            </button>
          ))}
        </div>
      )}

      {descriptions && (
        <div className="field">
          <FieldHead htmlFor={`${id}-description`} label={t('amounts.description')} info={t('amounts.description.hint')} infoId={`${id}-description-info`} markId={`${id}-description-mark`} />
          <input
            ref={descriptionField}
            id={`${id}-description`}
            className="input"
            autoComplete="off"
            maxLength={LINE_DESCRIPTION_MAX}
            placeholder={accountName ?? ''}
            value={line.description}
            disabled={disabled}
            onChange={(event) => onChange({ description: event.target.value })}
            {...describedByOf([`${id}-description-info`, descriptionError !== undefined && `${id}-description-error`])}
            {...(descriptionError !== undefined && { 'aria-invalid': true })}
          />
          {descriptionError !== undefined && (
            <div className="field-error" id={`${id}-description-error`}>
              {descriptionError}
            </div>
          )}
        </div>
      )}

      {assets !== undefined && (
        <AssetFields
          index={index}
          line={line}
          rules={assets.rules}
          categoryKey={categoryKey}
          taxCode={taxCodes.find((code) => code.key === line.taxCodeKey)}
          result={result}
          sameCurrency={currency === assets.baseCurrency}
          baseCurrency={assets.baseCurrency}
          creditNote={assets.creditNote}
          defaultInServiceDate={assets.defaultInServiceDate}
          disabled={disabled}
          error={error}
          onChange={onChange}
        />
      )}

      {privateShare && <PrivateShareFields index={index} line={line} result={result} currency={currency} disabled={disabled} error={error} onChange={onChange} accountName={accountName} categoryDefault={categoryDefault} {...(offersSplit && { splitAction: <PrivateSplit number={ordinal} pending={pending} onSplit={onSplit} /> })} />}

      <p className={styles['result']} aria-live="polite" data-testid="line-result">
        {result !== undefined && result.complete && result.net !== null && result.tax !== null && result.gross !== null
          ? t('amounts.result', { net: i18n.money(result.net, currency), tax: i18n.money(result.tax, currency), gross: i18n.money(result.gross, currency) })
          : pending
            ? t('amounts.calculating')
            : ''}
      </p>
    </li>
  );
}

/**
 * In place of rate and tax on a line with an owed code: the document shows no VAT, MARIE computes it for the VAT return. A line that still holds
 * tax (saved so before) is left as it is until the person clicks: the invoice may show VAT, and then the code is wrong.
 */
function OwedTax({ id, line, result, code, currency, owed, disabled, onClear }: {
  id: string;
  line: LineForm;
  result: DerivedLine | undefined;
  code: TaxCodeInfo;
  currency: string;
  owed: NonNullable<AmountBlockProps['owed']>;
  disabled: boolean;
  onClear: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const box = useRef<HTMLDivElement>(null);
  const state = lineTaxState(line, result);
  // The amount only when it is certain: the books' currency, and a calculation without tax on the line.
  let detail = '';
  if (currency !== owed.baseCurrency) detail = t('amounts.owed.foreign', { currency: owed.baseCurrency });
  else if (state === 'zero' && result !== undefined && result.tax === 0 && result.net !== null) {
    const tax = Math.sign(result.net) * Math.round((Math.abs(result.net) * code.rateBp) / 10_000);
    detail = ` (${i18n.money(tax, currency)})`;
  }
  const deducted = code.inputDeductible === false ? false : owed.mayDeductInputVat;
  const key = deducted === null ? 'amounts.owed.unknown' : deducted ? 'amounts.owed.deducted' : 'amounts.owed.cost';
  const still = line.taxTyped && line.tax.trim() !== '' ? line.tax : result?.tax !== null && result?.tax !== undefined && result.tax !== 0 ? i18n.money(result.tax, currency) : `${line.rate} %`;
  return (
    <div className={styles['owed']} id={id} ref={box} tabIndex={-1} data-testid="owed-tax">
      {/* With tax on the line it is open whether the invoice shows VAT: then only the question stands here. */}
      {state !== 'nonzero' && <p>{t(key, { rate: i18n.percentBp(code.rateBp), detail })}</p>}
      {state === 'nonzero' && (
        <>
          <p className="field-error" id={`${id}-wrong`}>
            {t('amounts.owed.wrong', { tax: still })}
          </p>
          {!disabled && (
            <button
              type="button"
              className="btn btn-sm"
              aria-describedby={`${id}-wrong`}
              onClick={() => {
                // The button goes away with the click: the focus stays at what it was about.
                box.current?.focus();
                onClear();
              }}
            >
              {t('amounts.owed.clear')}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** `aria-describedby` from the ids that apply, or nothing. */
function describedByOf(ids: readonly (string | false)[]): { 'aria-describedby'?: string } {
  const present = ids.filter((value): value is string => value !== false);
  return present.length === 0 ? {} : { 'aria-describedby': present.join(' ') };
}
