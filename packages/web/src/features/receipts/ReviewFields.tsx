import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../../api/errors';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useSession } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { describeError } from '../../i18n/errors';
import { todayIso } from '../../i18n/format';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import { FieldHead } from '../../ui/FieldHead';
import { AmountBlock, privateShareAfterCategoryOf } from './AmountBlock';
import { historyAgreementOf, lineMarksOf, marksOf, statedTotalsOf, type FieldName, type LineMark, type LineState, type Marks } from './extractionModel';
import { FieldMark, fieldInfo } from './FieldMark';
import styles from './Review.module.css';
import { KINDS_BY_DIRECTION, frozenReason, type ReceiptDetail } from './receiptModel';
import {
  checksByField,
  descriptionAfterCategory,
  fieldOfValidationError,
  privateShareFieldOf,
  formFromReceipt,
  referenceDate,
  toDeriveInput,
  toUpdateInput,
  type Check,
  type FieldErrors,
  type Kind,
  type LineForm,
  type ReviewForm,
} from './reviewForm';
import { parsePercentText } from '../../lib/moneyInput';
import { bookingEntryOf, useTaxCodes, isOwedCode, owedSiblingOf } from './taxCodes';
import { useRememberAutoBooked } from '../bank/AutoBookedNotice';
import { useDebounced } from './useDebounced';
import { PaymentCard, usePaymentChoice } from './PaymentCard';
import { differenceAllowed, newDifference } from './paymentDifferenceModel';
import { PaymentDifference } from './PaymentDifference';
import { useLineProposals } from './useLineProposals';

function whollyPrivate(line: LineForm): boolean {
  const share = line.privateShare === null ? undefined : parsePercentText(line.privateShare.percent);
  return share?.ok === true && share.basisPoints === 10_000;
}

/** The text of a server check in the current language; a check this app has no sentence for shows the server's own. */
export function checkMessage(i18n: Translator, check: Check): string {
  const key = `check.${check.code}`;
  return i18n.has(key) ? i18n.t(key, { line: check.line ?? 0 }) : check.message;
}

/** The lines and the printed totals as typed, without the identity of the rows. */
function signatureOfLines(form: ReviewForm): string {
  return JSON.stringify({ lines: form.lines.map(({ key: _key, ...rest }) => rest), override: form.override });
}

/** A form-state signature that ignores the identity of rows: what the person would call "changed". */
function signature(form: ReviewForm): string {
  const difference = form.difference === null ? null : { ...form.difference, preselect: undefined };
  return JSON.stringify({ header: form.header, lines: form.lines.map(({ key: _key, ...rest }) => rest), override: form.override, difference });
}

export interface ReviewApi {
  /** Saves (when there are changes); resolves true when the receipt is saved or there was nothing to save. */
  readonly save: () => Promise<boolean>;
  readonly markReady: () => void;
  /** Saves when needed, marks the receipt ready and opens the booking dialog (unless the rule of ADR-0020 booked it by itself). */
  readonly readyAndBook: () => void;
  readonly book: () => void;
  readonly dirty: boolean;
  readonly canMarkReady: boolean;
  readonly canBook: boolean;
  /** Opens the block of the payment difference with this amount (minor units) as what was paid; false where it is not allowed. */
  readonly takeDifference: (paid: number) => boolean;
}

/**
 * The fields of the review: header, amount block, and the actions. All figures come from the server; this holds the text as
 * typed. Editable while the receipt is not frozen (booked, with a booking draft, or imported) and not rejected.
 */
export function ReviewFields({
  receipt,
  onDirtyChange,
  onApi,
  onBook,
  locked = false,
  externalErrors,
  paidFromAddress,
  onPaidTaken,
}: {
  /** `?paid=` of the address (minor units): the block of the payment difference opens with it, once. */
  paidFromAddress?: number | undefined;
  onPaidTaken?: () => void;
  /** Codes of refusals by field key from outside the form (the booking refused a private share, ADR-0051): worded here, in the current language. */
  externalErrors?: Readonly<Record<string, string>>;
  /** The person may not change receipts (read-only role). */
  locked?: boolean;
  receipt: ReceiptDetail;
  onDirtyChange: (dirty: boolean) => void;
  onApi: (api: ReviewApi) => void;
  /** `autoDraft: false` opens the dialog at its form, without the draft it makes by itself ("Andere Zahlung"). */
  onBook: (options?: { readonly autoDraft: boolean }) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const session = useSession();
  // The amounts are in the currency of the document (a foreign one is kept when the receipt is saved), else in the base currency.
  const storedCurrency = receipt.currency ?? session.organization.baseCurrency;
  // The person can change it (a document in a foreign currency, ADR-0026); an incomplete code keeps the stored one until it is three letters.
  const [currencyText, setCurrencyText] = useState(storedCurrency);
  const typedCurrency = currencyText.trim().toUpperCase();
  const currencyValid = /^[A-Z]{3}$/.test(typedCurrency);
  const currency = currencyValid ? typedCurrency : storedCurrency;
  const today = todayIso();
  const frozen = frozenReason(receipt);
  const rejected = receipt.status === 'rejected';
  // `frozen` covers a receipt imported as booked (status imported); a receipt of an open year has origin import and is ordinary
  const readOnly = locked || frozen !== undefined || rejected;
  // The hint is for a model reading: not for a receipt of a series or one read from a structured e-invoice, which no model reads.
  const offersHint = !readOnly && (receipt.series === null || receipt.series === undefined) && receipt.extraction?.method !== 'structured';

  const baseCurrency = session.organization.baseCurrency;
  const [form, setForm] = useState<ReviewForm>(() => formFromReceipt(receipt, { amount: (minor) => i18n.amount(minor, currency), baseAmount: (minor) => i18n.amount(minor, baseCurrency), percentBp: (bp) => i18n.percentBp(bp) }));
  const [baseline, setBaseline] = useState(() => signature(form));
  const dirty = signature(form) !== baseline || currency !== storedCurrency;
  const [showMissing, setShowMissing] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  // What the supplier history proposed (ADR-0057 section 6): the values, by the key of the line, that went into empty fields; and how the form looked right
  // after. A form that holds nothing but these proposals asks nothing on leaving: they come again.
  const [proposed, setProposed] = useState<ReadonlyMap<string, ProposedValues>>(() => new Map());
  const [proposedSignature, setProposedSignature] = useState<string | null>(null);
  const onlyProposals = proposedSignature !== null && signature(form) === proposedSignature && currency === storedCurrency;
  const dirtyForLeave = dirty && !onlyProposals;
  useEffect(() => onDirtyChange(dirtyForLeave), [dirtyForLeave, onDirtyChange]);
  useEffect(() => {
    if (dirty) setSaved(false);
  }, [dirty]);

  const proposals = useLineProposals(receipt.id, !readOnly && receipt.series === null);

  // The lines of the document: the payment difference is no line of it, and the form holds it apart.
  const documentLines = useMemo(() => receipt.lines.filter((line) => !line.paymentDifference), [receipt.lines]);

  // --- the marks of a model's proposal (ADR-0030): only while the receipt holds the proposed value and the person has not changed it here
  const reference = useMemo(() => formFromReceipt(receipt, { amount: (minor) => i18n.amount(minor, storedCurrency), baseAmount: (minor) => i18n.amount(minor, baseCurrency), percentBp: (bp) => i18n.percentBp(bp) }), [receipt, i18n, storedCurrency, baseCurrency]);
  const untouched = (name: FieldName): boolean => {
    const was = reference.header;
    const now = form.header;
    const linesSame = signatureOfLines(form) === signatureOfLines(reference);
    switch (name) {
      case 'kind':
        return now.kind === was.kind;
      case 'supplierName':
      case 'supplierVatId':
      case 'documentNumber':
      case 'issueDate':
      case 'dueDate':
      case 'iban':
      case 'paymentReference':
        return now[name] === was[name];
      case 'servicePeriod':
        return now.serviceFrom === was.serviceFrom && now.serviceTo === was.serviceTo;
      case 'currency':
        return currencyText === storedCurrency;
      case 'lines':
        return linesSame;
      case 'netTotal':
      case 'taxTotal':
      case 'grossTotal':
        // The marks of the totals stand on the totals the document states (ADR-0057), not on the sums of the lines: they stay while the server says unchanged.
        return true;
      default:
        return false;
    }
  };
  // The marks of the lines (ADR-0057 section 6): a category from the content of the document stands until the person changes it; the quiet mark of the supplier history
  // stands instead when the history proposes the same category. Both the marks and the note's count come from `marksOf` and `lineMarksOf` with this state.
  const historyAgreement = useMemo(() => historyAgreementOf(documentLines, proposals.data), [documentLines, proposals.data]);
  const lineState: LineState = {
    untouched: (position, field) => {
      const index = documentLines.findIndex((line) => line.position === position);
      const now = form.lines[index];
      const was = reference.lines[index];
      if (now === undefined || was === undefined) return false;
      return field === 'lineCategories' ? now.accountId === was.accountId : now.taxCodeKey === was.taxCodeKey;
    },
    historyAgrees: (position) => historyAgreement.has(position),
  };
  const marks: Marks = readOnly ? {} : marksOf(receipt.extraction, untouched, lineState);
  const lineMarkByKey = useMemo(() => {
    const byKey = new Map<string, LineMark>();
    if (readOnly) return byKey;
    for (const [position, mark] of lineMarksOf(receipt.extraction, lineState)) {
      const line = form.lines[documentLines.findIndex((candidate) => candidate.position === position)];
      if (line !== undefined) byKey.set(line.key, mark);
    }
    return byKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lineState is rebuilt every render from the form and the history agreement
  }, [readOnly, receipt.extraction, documentLines, form.lines, reference.lines, historyAgreement]);
  /** The mark beside the label of a field, with its reason and the help of the field behind the "i". */
  const proposal = (name: FieldName, help?: string): { mark: ReactNode; info: ReactNode } => {
    const info = marks[name];
    return { mark: info === undefined ? undefined : <FieldMark info={info} />, info: fieldInfo(info, help, t) };
  };
  const kindProposal = proposal('kind');
  const statedTotals = statedTotalsOf(receipt);

  // --- the server's calculation -------------------------------------------------------------------------------------
  const on = referenceDate(form.header, today);
  const income = receipt.direction === 'income';
  // A date before what the country module knows: the codes of the booking's date (or the first known day) are shown, because the booking takes the rate by the payment day.
  const taxCodeList = useTaxCodes(on, receipt.direction, bookingEntryOf(receipt.entries)?.entryDate);
  const taxCodes = taxCodeList.codes;
  // The tax a foreign-currency document states in the base currency (ADR-0045 section 6): asked for an income receipt only.
  const offersStatedTax = income && currency !== baseCurrency;
  const deriveText = JSON.stringify(toDeriveInput(form, taxCodeList.effectiveOn, currency));
  const debounced = useDebounced(deriveText, 300);
  const derive = useQuery({
    queryKey: ['command', 'receipt.derive_amounts', debounced],
    queryFn: ({ signal }) => callCommand('receipt.derive_amounts', JSON.parse(debounced) as Parameters<typeof callCommand<'receipt.derive_amounts'>>[1], { signal }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    // the date is the substitute one when the receipt's own date lies before the codes the country knows: wait for the code list to say
    enabled: !taxCodeList.isPending && debounced === deriveText,
  });
  const pending = debounced !== deriveText || derive.isFetching || taxCodeList.isPending;

  // The asset rules of the country: without them (a country with no asset rules answers with a refusal) no line offers the choice.
  const assetClasses = useQuery({ ...commandQuery('asset.classes', {}, 10 * 60_000), retry: false });
  const assetRules = assetClasses.data;

  const accountsQuery = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const accounts = useMemo(() => (accountsQuery.data?.accounts ?? []).filter((account) => account.kind === (income ? 'income' : 'expense')).map((account) => ({ id: account.id, key: account.key, templateKey: account.templateKey, name: account.name, defaultTaxCode: account.defaultTaxCode, defaultPrivateShareBp: account.defaultPrivateShareBp, defaultPrivateShareNote: account.defaultPrivateShareNote })), [accountsQuery.data, income]);

  // --- proposals from the supplier history (ADR-0057 sections 4 to 6): into empty fields only, once, never over a value
  const applied = useRef(false);
  const formIsStored = signature(form) === baseline;
  useEffect(() => {
    const data = proposals.data;
    // without history there is still something to do when the e-invoice states the tax category of a line
    if (data === undefined || (data.source === null && !data.lines.some((line) => line.taxCodeSource === 'document')) || applied.current || readOnly || !formIsStored || accountsQuery.data === undefined || taxCodeList.isPending) return;
    const stored = [...data.lines].sort((a, b) => a.position - b.position);
    const targets = form.lines.filter((line) => !isBlankLine(line));
    // the proposals are for the stored lines; the form is the stored receipt (nothing typed), so line n is line n
    if (stored.length === 0 || stored.length !== targets.length || stored.length !== documentLines.length) return;
    applied.current = true;
    const marks = new Map<string, ProposedValues>();
    const changes = new Map<string, Partial<LineForm>>();
    stored.forEach((proposal, index) => {
      const line = targets[index] as LineForm;
      const values: { accountId?: string; taxCodeKey?: string; codeFromDocument?: boolean } = {};
      let change: Partial<LineForm> = {};
      let accountNow = line.accountId;
      // a wholly private line needs no category (ADR-0051), so none is proposed for it
      if (line.accountId === null && proposal.accountId !== null && !whollyPrivate(line)) {
        const account = accounts.find((candidate) => candidate.id === proposal.accountId);
        if (account !== undefined) {
          accountNow = account.id;
          values.accountId = account.id;
          // a proposed category behaves like a chosen one: it brings its default private share, and a description that was the name of the category before follows it
          const description = descriptionAfterCategory(line.description, accounts.find((candidate) => candidate.id === line.accountId)?.name);
          change = { accountId: account.id, ...privateShareAfterCategoryOf(i18n, !income, line, account, account.id), ...(description === line.description ? {} : { description }) };
        }
      }
      // an owed code from a note on the document follows the category that arrives now (ADR-0070 section 2)
      const owed = taxCodes.find((code) => code.key === line.taxCodeKey);
      if (values.accountId !== undefined && owed !== undefined && isOwedCode(owed) && ['document', 'foreign'].includes(lineMarkByKey.get(line.key)?.code ?? '')) {
        const usual = accounts.find((candidate) => candidate.id === accountNow)?.defaultTaxCode;
        const sibling = owedSiblingOf(taxCodes, owed, taxCodes.find((code) => code.key === usual));
        if (sibling !== undefined) {
          values.taxCodeKey = sibling.key;
          change = { ...change, taxCodeKey: sibling.key };
        }
      }
      // a code of the history goes with the category that was proposed with it, never with another one; a code from the tax category the
      // e-invoice states stands by itself
      const fromDocument = proposal.taxCodeSource === 'document';
      if (line.taxCodeKey === null && proposal.taxCodeKey !== null && (fromDocument || accountNow === proposal.accountId) && taxCodes.some((code) => code.key === proposal.taxCodeKey)) {
        values.taxCodeKey = proposal.taxCodeKey;
        values.codeFromDocument = fromDocument;
        change = { ...change, taxCodeKey: proposal.taxCodeKey };
      }
      if (values.accountId !== undefined || values.taxCodeKey !== undefined) {
        marks.set(line.key, values);
        changes.set(line.key, change);
      }
    });
    if (changes.size === 0) return;
    const next: ReviewForm = { ...form, lines: form.lines.map((line) => (changes.has(line.key) ? { ...line, ...changes.get(line.key) } : line)) };
    setForm(next);
    setProposed(marks);
    setProposedSignature(signature(next));
  }, [proposals.data, readOnly, formIsStored, accountsQuery.data, taxCodeList.isPending, form, accounts, taxCodes, income, i18n, documentLines.length, lineMarkByKey]);
  // Earlier receipts of the supplier disagreed and nothing could be proposed: one sentence, while a line still lacks its category.
  const historyNote =
    !readOnly && proposals.data?.mixed === true && proposals.data.lines.every((line) => line.accountId === null) && form.lines.some((line) => line.accountId === null && !whollyPrivate(line))
      ? t('amounts.history.mixed', { supplier: receipt.supplierName ?? receipt.supplierVatId ?? '' })
      : undefined;

  // --- errors by field ---------------------------------------------------------------------------------------------
  const checks = useMemo(() => checksByField(dirty ? [] : receipt.checks, receipt.lines.findIndex((line) => line.paymentDifference) + 1), [dirty, receipt.checks, receipt.lines]);
  const errors: Record<string, string> = { ...Object.fromEntries(Object.entries(externalErrors ?? {}).map(([field, code]) => [field, i18n.has(`error.domain.${code}`) ? i18n.t(`error.domain.${code}` as 'error.domain.asset_on_credit_note') : code])), ...serverErrors };
  const warnings: Record<string, string> = {};
  // A total the lines do not add up to is said beside the stated total, where the document's value stands; elsewhere in the amount block.
  const statedDiffers: { net?: string; tax?: string; gross?: string } = {};
  const saidBesideStated = new Set<Check>();
  for (const check of checks['amounts'] ?? []) {
    const key = check.code === 'net_total_differs' ? 'net' : check.code === 'tax_total_differs' ? 'tax' : check.code === 'gross_total_differs' ? 'gross' : undefined;
    if (key !== undefined && statedTotals?.[key] !== undefined) {
      statedDiffers[key] = checkMessage(i18n, check);
      saidBesideStated.add(check);
    }
  }
  for (const [field, list] of Object.entries(checks)) {
    for (const check of list) {
      const text = checkMessage(i18n, check);
      if (saidBesideStated.has(check)) continue;
      // Only what blocks "ready" is an error, and only once the person asked for it; the rest are hints.
      if (check.severity === 'error' && (showMissing || receipt.status === 'ready' || receipt.status === 'needs_review')) errors[field] ??= text;
      else if (check.severity === 'warning') warnings[field] ??= text;
    }
  }

  const reload = useCallback(async () => {
    await client.invalidateQueries({ queryKey: ['command', 'receipt.get', { id: receipt.id }] });
    await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
  }, [client, receipt.id]);

  // --- save ----------------------------------------------------------------------------------------------------------
  const save = useMutation({
    mutationFn: async (): Promise<CommandOutput<'receipt.update'>> => {
      const built = toUpdateInput(receipt.id, form, derive.data, {
        currency,
        paymentHints: receipt.paymentHints,
        offersStatedTax,
        differenceName: t('payDiff.defaultName'),
        accountName: (id) => accounts.find((account) => account.id === id)?.name,
        ...(assetRules !== undefined && { assetClasses: assetRules.classes }),
      });
      if ('problems' in built) {
        const translated: FieldErrors = {};
        for (const [field, key] of Object.entries(built.problems)) translated[field] = i18n.has(key) ? i18n.t(key) : i18n.has(`amounts.error.${key}`) ? i18n.t(`amounts.error.${key}` as 'amounts.error.invalidAmount') : key;
        setServerErrors(translated);
        throw new FormProblems();
      }
      const updated = await callCommand('receipt.update', built.input);
      // An amount paid equal to the document's is no difference: the block closes.
      if (form.difference !== null && built.input.lines?.some((line) => line.paymentDifference) !== true) {
        const without = { ...form, difference: null };
        setForm(without);
        setBaseline(signature(without));
      } else setBaseline(signature(form));
      return updated;
    },
    onSuccess: async (updated) => {
      setServerErrors({});
      setProposedSignature(null);
      setSaved(true);
      void client.invalidateQueries({ queryKey: ['command', 'receipt.line_proposals'] });
      void client.invalidateQueries({ queryKey: ['command', 'bank_transaction.suggest_for_receipt'] });
      client.setQueryData(['command', 'receipt.get', { id: receipt.id }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    },
    onError: (error) => {
      if (error instanceof FormProblems) return;
      if (error instanceof ApiError) {
        if (error.code?.startsWith('payment_difference') === true) {
          setServerErrors({ difference: describeError(error, i18n).message });
          return;
        }
        let mapped = fieldOfValidationError(error);
        // The payment difference is sent after the lines of the document.
        if (mapped !== undefined && form.difference !== null && mapped.field.startsWith(`line.${form.lines.filter((line) => !isBlankLine(line)).length}.`)) mapped = { field: 'difference', message: mapped.message };
        const shareField = privateShareFieldOf(error);
        if (mapped !== undefined) setServerErrors({ [mapped.field]: mapped.message });
        else if (shareField !== undefined) setServerErrors({ [shareField]: describeError(error, i18n).message });
      }
    },
  });

  const remember = useRememberAutoBooked();
  // `andBook`: the primary button "Buchen" marks the receipt ready and goes straight on to the booking dialog; a receipt that the
  // rule of ADR-0020 booked by itself has no dialog (the notice on the page says so).
  const markReady = useMutation({
    mutationFn: async (_andBook: boolean | 'form') => {
      setShowMissing(true);
      if (dirty) await save.mutateAsync();
      return callCommand('receipt.mark_ready', { id: receipt.id });
    },
    onSuccess: (updated, andBook) => {
      remember('receipt', receipt.id, updated.autoBooked);
      client.setQueryData(['command', 'receipt.get', { id: receipt.id }], updated);
      if (andBook !== false && (updated.autoBooked?.booked.length ?? 0) === 0) onBook(andBook === 'form' ? { autoDraft: false } : undefined);
    },
    onError: () => void reload(),
  });

  const saveNow = useCallback(async (): Promise<boolean> => {
    if (readOnly) return true;
    if (!dirty) return true;
    try {
      await save.mutateAsync();
      return true;
    } catch {
      return false;
    }
  }, [readOnly, dirty, save]);

  const canMarkReady = !readOnly && (receipt.status === 'needs_review' || receipt.status === 'inbox' || (receipt.status === 'ready' && dirty));
  // With the owed tax booked (ADR-0070) the data is frozen, and the payment can still be booked.
  const canBook = (!readOnly || (frozen === 'owedTax' && !locked)) && receipt.status === 'ready' && !dirty;
  const paymentChoice = usePaymentChoice(receipt, dirty, receipt.currency !== null && receipt.currency !== session.organization.baseCurrency, canMarkReady || canBook, differenceAllowed(receipt, baseCurrency));
  const bookNow = () => (canMarkReady ? markReady.mutate(true) : onBook());
  const bookOther = () => (canMarkReady ? markReady.mutate('form') : onBook({ autoDraft: false }));
  // --- the payment difference (no line of the document) --------------------------------------------------------------
  const allowsDifference = !readOnly && differenceAllowed({ direction: receipt.direction, kind: form.header.kind, currency }, baseCurrency);
  const [differenceFocus, setDifferenceFocus] = useState(0);
  const setDifference = useCallback((difference: ReviewForm['difference']) => setForm((current) => ({ ...current, difference })), []);
  const takeDifference = useCallback(
    (paid: number): boolean => {
      if (!allowsDifference) return false;
      const text = i18n.amount(paid, currency);
      setForm((current) => ({ ...current, difference: current.difference === null ? newDifference(text) : { ...current.difference, paid: text } }));
      setDifferenceFocus((value) => value + 1);
      return true;
    },
    [allowsDifference, i18n, currency],
  );
  // `?paid=`: once, only where allowed and no difference is stored; the parameter leaves the address either way.
  const paidTaken = useRef(false);
  useEffect(() => {
    if (paidFromAddress === undefined || paidTaken.current) return;
    paidTaken.current = true;
    if (form.difference === null) takeDifference(paidFromAddress);
    onPaidTaken?.();
  }, [paidFromAddress, form.difference, takeDifference, onPaidTaken]);

  useEffect(() => {
    onApi({ save: saveNow, markReady: () => markReady.mutate(false), readyAndBook: () => markReady.mutate(true), book: () => onBook(), dirty, canMarkReady, canBook, takeDifference });
  }, [onApi, saveNow, markReady, onBook, dirty, canMarkReady, canBook, takeDifference]);

  const setHeader = (change: Partial<ReviewForm['header']>): void => setForm((current) => ({ ...current, header: { ...current.header, ...change } }));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void saveNow();
  };

  const kindId = useId();
  const formId = useId();
  const header = form.header;
  const fieldError = (name: string): string | undefined => errors[name];
  const fieldWarning = (name: string): string | undefined => (errors[name] === undefined ? warnings[name] : undefined);

  return (
    <>
    <form id={formId} className={styles['fields']} onSubmit={submit} noValidate data-testid="review-form">
      {save.error !== null && !(save.error instanceof FormProblems) && <ErrorNotice error={save.error} />}
      {markReady.error !== null && !(markReady.error instanceof FormProblems) && <ErrorNotice error={markReady.error} />}
      {receipt.paymentHints.note === 'import:zero_rate_reinterpreted' && (
        <Alert kind="warn" live={false}>
          <span data-testid="import-zero-rate-note">{t('review.import.zeroRateReinterpreted')}</span>
        </Alert>
      )}
      {receipt.status === 'ready' && dirty && !readOnly && (
        <Alert kind="warn" live={false}>
          <span>{t('review.changeUnreadies')}</span>
        </Alert>
      )}

      <DirectionBlock receipt={receipt} canChange={!readOnly && !dirty} dirty={dirty && !readOnly} />

      <fieldset className={styles['group']} disabled={readOnly}>
        <legend className="h3">{t('review.header.title')}</legend>
        <div className={styles['grid']}>
          <div className="field">
            <FieldHead htmlFor={kindId} label={t('review.kind')} {...kindProposal} infoId={`${kindId}-info`} markId={`${kindId}-mark`} />
            <select id={kindId} className="select" {...(kindProposal.mark !== undefined && { 'aria-describedby': kindProposal.info === undefined ? `${kindId}-mark` : `${kindId}-mark ${kindId}-info` })} value={header.kind} onChange={(event) => setHeader({ kind: event.target.value as Kind })}>
              {KINDS_BY_DIRECTION[receipt.direction].map((kind) => (
                <option key={kind} value={kind}>
                  {t(income && kind === 'other' ? 'kind.other.income' : `kind.${kind}`)}
                </option>
              ))}
            </select>
            {header.kind === 'self_billing' && (
              <div className="hint" data-testid="self-billing-note">
                {t('review.selfBilling.note')}
              </div>
            )}
          </div>
          <TextField label={t(income ? 'review.issuer' : 'review.supplier')} {...proposal('supplierName')} value={header.supplierName} onChange={(event) => setHeader({ supplierName: event.target.value })} error={fieldError('supplierName')} hint={fieldWarning('supplierName')} autoComplete="off" name="supplierName" />
          <TextField label={t(income ? 'review.issuerVatId' : 'review.supplierVatId')} {...proposal('supplierVatId')} value={header.supplierVatId} onChange={(event) => setHeader({ supplierVatId: event.target.value })} error={fieldError('supplierVatId')} autoComplete="off" spellCheck={false} name="supplierVatId" />
          <TextField label={t('review.documentNumber')} {...proposal('documentNumber')} value={header.documentNumber} onChange={(event) => setHeader({ documentNumber: event.target.value })} error={fieldError('documentNumber')} hint={fieldWarning('documentNumber')} autoComplete="off" name="documentNumber" />
          <TextField label={t('review.currency')} {...proposal('currency', t('review.currency.hint'))} value={currencyText} onChange={(event) => setCurrencyText(event.target.value)} error={currencyValid ? undefined : t('review.currency.error')} autoComplete="off" spellCheck={false} maxLength={3} name="currency" />
          <DateField label={t('review.issueDate')} {...proposal('issueDate')} text={header.issueDate} onTextChange={(text) => setHeader({ issueDate: text })} error={fieldError('issueDate')} readOnly={readOnly} name="issueDate" />
          <div className={styles['pair']}>
            <DateField label={t('review.serviceFrom')} {...proposal('servicePeriod', t('review.service.hint'))} text={header.serviceFrom} onTextChange={(text) => setHeader({ serviceFrom: text })} error={fieldError('serviceFrom')} readOnly={readOnly} name="serviceFrom" />
            <DateField label={t('review.serviceTo')} {...proposal('servicePeriod', t('review.serviceTo.hint'))} text={header.serviceTo} onTextChange={(text) => setHeader({ serviceTo: text })} error={fieldError('serviceTo')} readOnly={readOnly} name="serviceTo" />
          </div>
          <DateField label={t('review.dueDate')} {...proposal('dueDate')} text={header.dueDate} onTextChange={(text) => setHeader({ dueDate: text })} error={fieldError('dueDate')} readOnly={readOnly} name="dueDate" />
          {offersHint && <TextField label={t('review.extractionHint')} info={t('review.extractionHint.help')} value={header.extractionHint} onChange={(event) => setHeader({ extractionHint: event.target.value })} maxLength={200} autoComplete="off" name="extractionHint" data-testid="extraction-hint" />}
          <TextField label={t('review.iban')} {...proposal('iban')} value={header.iban} onChange={(event) => setHeader({ iban: event.target.value })} error={fieldError('iban')} autoComplete="off" spellCheck={false} name="iban" />
          <TextField label={t('review.paymentReference')} {...proposal('paymentReference')} value={header.paymentReference} onChange={(event) => setHeader({ paymentReference: event.target.value })} error={fieldError('paymentReference')} autoComplete="off" name="paymentReference" />
        </div>
      </fieldset>

      <fieldset className={styles['group']} disabled={readOnly}>
        <legend className="visually-hidden">{t('amounts.title')}</legend>
        {taxCodeList.substitute !== null && (
          <p className="hint" data-testid="tax-code-substitute">
            {t('amounts.taxCode.substitute', { date: i18n.date(taxCodeList.substitute.knownFrom) })}
          </p>
        )}
        {taxCodeList.outsideAfter !== null && (
          <p className="hint" data-testid="tax-code-outside">
            {t('amounts.taxCode.outside', { date: i18n.date(taxCodeList.outsideAfter) })}
          </p>
        )}
        <AmountBlock
          lines={form.lines}
          onLines={(lines) => setForm((current) => ({ ...current, lines }))}
          override={form.override}
          onOverride={(override) => setForm((current) => ({ ...current, override }))}
          derived={derive.data}
          pending={pending}
          accounts={accounts}
          accountsLoading={accountsQuery.isPending}
          taxCodes={taxCodes}
          labelCodes={taxCodeList.labelCodes}
          currency={currency}
          disabled={readOnly}
          showMissing={showMissing}
          privateShare={!income}
          descriptions
          owed={{ baseCurrency: session.organization.baseCurrency, mayDeductInputVat: assetRules?.mayDeductInputVat ?? null }}
          afterTotals={
            <PaymentDifference
              value={form.difference}
              onChange={setDifference}
              gross={derive.data?.totals?.gross ?? null}
              accounts={accounts}
              accountsLoading={accountsQuery.isPending}
              taxCodes={taxCodes}
              labelCodes={taxCodeList.labelCodes}
              currency={currency}
              readOnly={readOnly}
              allowed={allowsDifference}
              error={errors['difference']}
              warning={warnings['difference']}
              focusKey={differenceFocus}
            />
          }
          assets={
            assetRules === undefined || income
              ? undefined
              : { rules: assetRules, baseCurrency: session.organization.baseCurrency, creditNote: header.kind === 'credit_note', defaultInServiceDate: header.issueDate }
          }
          errors={errors}
          warnings={warnings}
          marks={{ lines: proposal('lines') }}
          proposed={readOnly ? undefined : proposed}
          lineMarks={lineMarkByKey}
          historyNote={historyNote}
          stated={
            statedTotals === null
              ? undefined
              : {
                  totals: statedTotals,
                  marks: { net: statedTotals.net === undefined ? undefined : proposal('netTotal'), tax: statedTotals.tax === undefined ? undefined : proposal('taxTotal'), gross: statedTotals.gross === undefined ? undefined : proposal('grossTotal') },
                  differs: statedDiffers,
                  hasLines: documentLines.length > 0,
                }
          }
        />
        {offersStatedTax && (
          <TextField
            label={t('review.statedTax', { currencyName: currencyName(baseCurrency, i18n.locale) })}
            value={header.statedTax}
            onChange={(event) => setHeader({ statedTax: event.target.value })}
            error={fieldError('statedTax')}
            info={t('review.statedTax.hint')}
            inputMode="decimal"
            autoComplete="off"
            name="statedTax"
            style={{ maxWidth: '14rem' }}
          />
        )}
      </fieldset>
    </form>
      {(!readOnly || canBook) && (
        <div className={styles['dock']}>
        {(paymentChoice.chosen !== undefined || paymentChoice.near !== undefined) && (
          <PaymentCard choice={paymentChoice} busy={markReady.isPending || save.isPending} ready={!canMarkReady} onBook={bookNow} onOther={bookOther} onDifference={takeDifference} />
        )}
        <div className={styles['actions']} role="group" aria-label={t('review.actions')}>
          <div className={styles['actionsStatus']} role="status">
            {save.isPending ? t('review.saving') : saved && !dirty ? t('review.saved') : dirty ? t('review.unsaved') : ''}
          </div>
          <div className={styles['actionButtons']}>
            {(canMarkReady || canBook) && paymentChoice.chosen === undefined && (
              <button type="button" className="btn btn-primary btn-sm" disabled={markReady.isPending || save.isPending} onClick={bookNow} data-testid={canMarkReady ? 'ready-and-book' : 'book'}>
                {t('review.book')} <kbd>{isMacKey() ? '⌘↵' : 'Ctrl ↵'}</kbd>
              </button>
            )}
            {!readOnly && <button type="submit" form={formId} className="btn btn-sm" disabled={save.isPending || !dirty} data-testid="save">
              {t('review.save')} <kbd>{isMacKey() ? '⌘S' : 'Ctrl S'}</kbd>
            </button>}
            {canMarkReady && (
              <button type="button" className="btn btn-sm" disabled={markReady.isPending || save.isPending} onClick={() => markReady.mutate(false)} data-testid="mark-ready">
                {t('review.markReady')}
              </button>
            )}
            {!readOnly && (
              <button type="button" className="btn btn-sm btn-danger" onClick={() => setRejectOpen(true)} data-testid="reject">
                {t('review.reject')}
              </button>
            )}
          </div>
        </div>
        </div>
      )}
    <RejectDialog open={rejectOpen} onClose={() => setRejectOpen(false)} receiptId={receipt.id} />
    </>
  );
}

class FormProblems extends Error {}

/** The category and the tax code `receipt.line_proposals` proposed for a line: from the supplier history, the code also from the e-invoice. */
interface ProposedValues {
  readonly accountId?: string | undefined;
  readonly taxCodeKey?: string | undefined;
  readonly codeFromDocument?: boolean | undefined;
}

/** A line nothing was typed into: it is not stored (the form of a receipt without lines holds one). */
const isBlankLine = (line: LineForm): boolean => line.amount.trim() === '' && line.rate.trim() === '' && line.tax.trim() === '';

/** The name of a currency in the language of the screen (`Euro`); the code when the runtime does not know it. */
function currencyName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames(locale === 'de-AT' ? 'de-AT' : 'en-GB', { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The direction of the receipt (ADR-0045): shown always, changeable while the receipt is editable and nothing typed is unsaved
 * (the change reloads the form from the server, so typed input would be lost; the person saves first). The categories and tax
 * codes of the lines are cleared by the change, which the confirmation says before it happens.
 */
function DirectionBlock({ receipt, canChange, dirty }: { receipt: ReceiptDetail; canChange: boolean; dirty: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const target = receipt.direction === 'income' ? 'expense' : 'income';
  const change = useMutation({
    mutationFn: () => callCommand('receipt.update', { id: receipt.id, direction: target }),
    onSuccess: async (updated) => {
      client.setQueryData(['command', 'receipt.get', { id: receipt.id }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      setOpen(false);
    },
  });
  return (
    <div className={styles['direction']} data-testid="direction-block">
      <p>
        <span className="muted">{t('review.direction')}: </span>
        <strong data-testid="direction-value">{t(`receipts.direction.${receipt.direction}`)}</strong>
      </p>
      {canChange && (
        <button type="button" className="btn btn-sm" onClick={() => setOpen(true)} data-testid="direction-change">
          {t(`review.direction.to.${target}`)}
        </button>
      )}
      {dirty && <span className="hint">{t('review.direction.saveFirst')}</span>}
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId}>
        <div className="stack">
          <h2 id={titleId}>{t(`review.direction.to.${target}`)}</h2>
          <p>{t('review.direction.warning')}</p>
          {change.error !== null && <ErrorNotice error={change.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={change.isPending} onClick={() => change.mutate()} data-testid="direction-confirm">
              {t('review.direction.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function isMacKey(): boolean {
  return /Mac|iPhone|iPad/u.test(globalThis.navigator?.platform ?? '');
}

function RejectDialog({ open, onClose, receiptId }: { open: boolean; onClose: () => void; receiptId: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const mutation = useMutation({
    mutationFn: () => callCommand('receipt.reject', { id: receiptId, reason: reason.trim() }),
    onSuccess: async (updated) => {
      client.setQueryData(['command', 'receipt.get', { id: receiptId }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          // This form sits inside the review form's element tree only in React; the dialog is its own form.
          event.preventDefault();
          event.stopPropagation();
          setMissing(reason.trim() === '');
          if (reason.trim() !== '') mutation.mutate();
        }}
      >
        <h2 id={titleId}>{t('reject.title')}</h2>
        <p className="muted">{t('reject.lead')}</p>
        {mutation.error !== null && <ErrorNotice error={mutation.error} />}
        <div className="field">
          <label htmlFor={`${titleId}-reason`}>{t('reject.reason')}</label>
          <textarea id={`${titleId}-reason`} className="input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} {...(missing && { 'aria-invalid': true })} />
          {missing && <div className="field-error">{t('form.required')}</div>}
        </div>
        <div className="cluster">
          <button type="submit" className="btn btn-danger" disabled={mutation.isPending}>
            {t('reject.submit')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
