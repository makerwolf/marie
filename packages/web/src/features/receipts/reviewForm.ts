/**
 * The review form as the person edits it (text as typed), and its translation to and from what the commands take. There is
 * no arithmetic here: net, tax and gross of every line come from `receipt.derive_amounts` (the server), and the same
 * texts are never interpreted twice in different ways.
 */
import type { ApiError } from '../../api/errors';
import type { CommandInput, CommandOutput } from '../../api/client';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { parseMoneyText, parsePercentText } from '../../lib/moneyInput';
import { statedTotalsOf } from './extractionModel';
import type { DifferenceForm } from './paymentDifferenceModel';
import type { DocumentTotals } from './receiptTotalsModel';
import type { ReceiptDetail } from './receiptModel';

export type Derived = CommandOutput<'receipt.derive_amounts'>;
export type DeriveInput = CommandInput<'receipt.derive_amounts'>;
export type UpdateInput = CommandInput<'receipt.update'>;
export type Kind = ReceiptDetail['kind'];

/** The asset choice of a line as typed (ADR-0028): on when the line is capitalised instead of booked as an expense. */
export interface AssetForm {
  readonly designation: string;
  /** The key of an asset class of the country module; null until one is chosen. */
  readonly assetClass: string | null;
  /** The date put into service as typed. */
  readonly inServiceDate: string;
  /** The useful life in whole years as typed. */
  readonly life: string;
  readonly supplierAddress: string;
}

/**
 * The private share of a line as typed (ADR-0051 section 3): on when part of the line was not for the business. The default of a
 * category fills the same two texts (`fromDefault` remembers it); what is sent is always these two texts, never "the default".
 */
export interface PrivateShareForm {
  /** The percentage as typed (`20`, `12,5`). */
  readonly percent: string;
  /** How the share was determined, free text; empty is no note. */
  readonly note: string;
  /**
   * The id of the category whose default filled these texts and that nobody edited since; absent once the person typed in them (or when the
   * line came from the server). A new category replaces such a share; a typed one stays.
   */
  readonly fromDefault?: string | undefined;
}

export interface LineForm {
  /** Identity of the row for React; not sent. */
  readonly key: string;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly description: string;
  /** The amount as printed, and how to read it. */
  readonly amount: string;
  readonly mode: 'gross' | 'net';
  /** The linked pair: the side that was typed is the input, the other one is shown from the server's calculation. */
  readonly rate: string;
  readonly rateTyped: boolean;
  readonly tax: string;
  readonly taxTyped: boolean;
  /** The tax text came from the stored receipt and nobody typed it on this page: a new tax code may still replace it. Never sent. */
  readonly taxStored?: boolean | undefined;
  /** Null: an ordinary expense line. */
  readonly asset: AssetForm | null;
  /** The old system marked the position as an asset (an import): only a hint beside the switch, not sent. */
  readonly importedAsset: boolean;
  /** Null: the line is all business. */
  readonly privateShare: PrivateShareForm | null;
}

export interface HeaderForm {
  readonly kind: Kind;
  readonly supplierName: string;
  readonly supplierVatId: string;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly dueDate: string;
  /** The supplier's IBAN and the payment reference: the payment hints of the receipt. */
  readonly iban: string;
  readonly paymentReference: string;
  /** The tax the document states in the base currency, as typed (a foreign-currency income receipt only, ADR-0045 section 6). */
  readonly statedTax: string;
  /** What the person says the document is, for the Belegerkennung (at most 200 characters); not booked. */
  readonly extractionHint: string;
}

export interface ReviewForm {
  readonly header: HeaderForm;
  readonly lines: readonly LineForm[];
  /**
   * The amounts of the document as far as they are known independent of its lines (a run read them, or they differ from the lines); null when
   * the totals simply follow the lines.
   */
  readonly document: DocumentTotals | null;
  /** The payment difference, kept apart from the lines of the document; null when there is none. */
  readonly difference: DifferenceForm | null;
}

/** The longest description of a line the server takes. */
export const LINE_DESCRIPTION_MAX = 300;

/**
 * The description of a line after its category changed: a blank description is saved as the name of the category, so a description that still
 * equals the name of the category before is that name and follows the new category (it becomes blank again); any other text stays.
 */
export function descriptionAfterCategory(description: string, previousCategoryName: string | null | undefined): string {
  if (previousCategoryName === null || previousCategoryName === undefined) return description;
  const text = description.trim();
  return text !== '' && text === previousCategoryName.trim() ? '' : description;
}

let counter = 0;
export const newKey = (): string => `line-${(counter += 1)}`;

export function emptyLine(overrides: Partial<LineForm> = {}): LineForm {
  return { key: newKey(), accountId: null, taxCodeKey: null, description: '', amount: '', mode: 'gross', rate: '', rateTyped: false, tax: '', taxTyped: false, asset: null, importedAsset: false, privateShare: null, ...overrides };
}

/** A line nothing was typed into: it is not stored (the form of a receipt without lines holds one). */
export const isBlankLine = (line: LineForm): boolean => line.amount.trim() === '' && line.rate.trim() === '' && line.tax.trim() === '';

/**
 * The amounts of the document at load: what a run read and the receipt still holds (`statedTotalsOf`), else a stored total that differs from
 * the sum of the document's lines (printed totals, which must not be lost on saving).
 */
function documentTotalsOf(receipt: ReceiptDetail, sums: { net: number; tax: number }): DocumentTotals | null {
  const stated = statedTotalsOf(receipt);
  const held = (stored: number | null, sum: number): number | null => (stored !== null && stored !== sum ? stored : null);
  const known = {
    net: stated?.net ?? held(receipt.netTotal, sums.net),
    tax: stated?.tax ?? held(receipt.taxTotal, sums.tax),
    gross: stated?.gross ?? held(receipt.grossTotal, sums.net + sums.tax),
  };
  return known.net === null && known.tax === null && known.gross === null ? null : known;
}

/** Number formatting for the texts the form shows back (the locale's way of writing an amount). */
export interface Formatter {
  amount(minor: number): string;
  /** An amount of the base currency (the stated tax); `amount` when absent. */
  baseAmount?(minor: number): string;
  percentBp(bp: number): string;
}

/**
 * The form for a stored receipt. A stored line holds net and tax (not what was printed): it is shown as the gross amount with the
 * tax typed, which gives back exactly the stored net and tax, and the rate is calculated.
 */
export function formFromReceipt(receipt: ReceiptDetail, format: Formatter): ReviewForm {
  const documentLines = receipt.lines.filter((line) => !line.paymentDifference);
  const difference = receipt.lines.find((line) => line.paymentDifference);
  const lines = documentLines.map((line) =>
    emptyLine({
      accountId: line.accountId,
      taxCodeKey: line.taxCodeKey,
      description: line.description,
      amount: format.amount(line.net + line.tax),
      mode: 'gross',
      tax: format.amount(line.tax),
      taxTyped: true,
      taxStored: true,
      importedAsset: line.importedAsset === true,
      privateShare: line.privateShareBp > 0 ? { percent: format.percentBp(line.privateShareBp).replace(/\s*%/u, ''), note: line.privateShareNote ?? '' } : null,
      asset:
        line.asset === null
          ? null
          : {
              designation: line.asset.designation,
              assetClass: line.asset.assetClass,
              inServiceDate: isoToInput(line.asset.inServiceDate),
              life: String(line.asset.usefulLifeYears),
              supplierAddress: line.asset.supplierAddress ?? '',
            },
    }),
  );
  const sums = documentLines.reduce((total, line) => ({ net: total.net + line.net, tax: total.tax + line.tax }), { net: 0, tax: 0 });
  return {
    header: {
      kind: receipt.kind,
      supplierName: receipt.supplierName ?? '',
      supplierVatId: receipt.supplierVatId ?? '',
      documentNumber: receipt.documentNumber ?? '',
      issueDate: isoToInput(receipt.issueDate),
      serviceFrom: isoToInput(receipt.serviceDateFrom),
      serviceTo: isoToInput(receipt.serviceDateTo),
      dueDate: isoToInput(receipt.dueDate),
      iban: receipt.paymentHints.iban ?? '',
      paymentReference: receipt.paymentHints.reference ?? '',
      extractionHint: receipt.extractionHint ?? '',
      statedTax: typeof receipt.statedTaxBase === 'number' ? (format.baseAmount ?? format.amount)(receipt.statedTaxBase) : '',
    },
    lines: lines.length > 0 ? lines : [emptyLine()],
    document: documentTotalsOf(receipt, sums),
    difference:
      difference === undefined
        ? null
        : { paid: format.amount((receipt.grossTotal ?? sums.net + sums.tax) + difference.net), accountId: difference.accountId, taxCodeKey: difference.taxCodeKey, description: difference.description },
  };
}

/** The date that selects the tax codes: the end of the service period, else the issue date (the date the booking command uses), else today. */
export function referenceDate(header: HeaderForm, today: string): string {
  for (const text of [header.serviceTo, header.issueDate]) {
    const parsed = parseDateText(text);
    if (parsed.ok) return parsed.iso;
  }
  return today;
}

export function toDeriveInput(form: ReviewForm, on: string, currency?: string): DeriveInput {
  const lines = form.lines.map((line) => ({
    amount: line.amount,
    mode: line.mode,
    rate: line.rate,
    rateTyped: line.rateTyped,
    tax: line.tax,
    taxTyped: line.taxTyped,
    taxCodeKey: line.taxCodeKey,
  }));
  return { on, ...(currency !== undefined && { currency }), lines };
}

export type FieldErrors = Record<string, string>;

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/**
 * What `receipt.update` takes: the header texts, the dates read, and the lines as the server calculated them. Problems that stop
 * saving (a date that cannot be read, a line the server cannot calculate) are returned by field, in terms of keys the screen translates.
 */
export function toUpdateInput(
  receiptId: string,
  form: ReviewForm,
  derived: Derived | undefined,
  options: {
    currency: string;
    accountName: (id: string) => string | undefined;
    /** The classes of the country module, for the minimum life of a class; without them the server alone checks it. */
    assetClasses?: readonly { key: string; minLifeYears: number | null }[];
    /** The hints as stored: the other parts of them (paid already, note) are kept when the IBAN or the reference change. */
    paymentHints?: ReceiptDetail['paymentHints'];
    /** The form offers the tax stated in the base currency (an income receipt in a foreign currency): it is read and sent, empty clears it. */
    offersStatedTax?: boolean;
    /** The description a payment difference without one is saved with. */
    differenceName?: string;
  },
): { input: UpdateInput } | { problems: FieldErrors } {
  const problems: FieldErrors = {};
  const date = (field: string, text: string): string | null | undefined => {
    if (text.trim() === '') return null;
    const parsed = parseDateText(text);
    if (parsed.ok) return parsed.iso;
    problems[field] = parsed.code === 'impossible' ? 'date.error.impossible' : 'date.error.invalid';
    return undefined;
  };
  const issueDate = date('issueDate', form.header.issueDate);
  const serviceDateFrom = date('serviceFrom', form.header.serviceFrom);
  const serviceDateTo = date('serviceTo', form.header.serviceTo);
  const dueDate = date('dueDate', form.header.dueDate);
  let statedTaxBase: number | null | undefined;
  if (options.offersStatedTax === true) {
    const parsed = parseMoneyText(form.header.statedTax);
    if (parsed.ok) statedTaxBase = parsed.minor;
    else if (parsed.code === 'empty') statedTaxBase = null;
    else problems['statedTax'] = parsed.code === 'ambiguous' ? 'amounts.error.ambiguousAmount' : 'amounts.error.invalidAmount';
  }

  const lines: NonNullable<UpdateInput['lines']> = [];
  form.lines.forEach((line, index) => {
    const result = derived?.lines[index];
    if (result === undefined || result.blank) {
      if (result === undefined && (line.amount.trim() !== '' || line.rate.trim() !== '' || line.tax.trim() !== '')) problems[`line.${index}.amount`] = 'amounts.error.pending';
      return;
    }
    if (!result.complete || result.net === null || result.tax === null) {
      problems[`line.${index}.amount`] = result.errors.amount ?? result.errors.rate ?? result.errors.tax ?? 'amounts.error.incomplete';
      return;
    }
    const description = line.description.trim() !== '' ? line.description.trim() : ((line.accountId === null ? undefined : options.accountName(line.accountId)) ?? '');
    let asset: NonNullable<UpdateInput['lines']>[number]['asset'] = null;
    if (line.asset !== null) {
      const choice = line.asset;
      const inService = date(`line.${index}.asset.inServiceDate`, choice.inServiceDate);
      if (choice.inServiceDate.trim() === '') problems[`line.${index}.asset.inServiceDate`] = 'asset.error.date';
      const life = Number(choice.life.trim());
      const minimum = options.assetClasses?.find((candidate) => candidate.key === choice.assetClass)?.minLifeYears ?? null;
      if (choice.assetClass === null) problems[`line.${index}.asset.assetClass`] = 'asset.error.class';
      if (!/^\d+$/u.test(choice.life.trim()) || life < 1 || life > 100) problems[`line.${index}.asset.life`] = 'asset.error.life';
      else if (minimum !== null && life < minimum) problems[`line.${index}.asset.life`] = 'asset.error.lifeTooShort';
      const designation = choice.designation.trim() !== '' ? choice.designation.trim() : description;
      if (designation === '') problems[`line.${index}.asset.designation`] = 'asset.error.designation';
      if (inService !== undefined && inService !== null && choice.assetClass !== null) {
        asset = { designation, assetClass: choice.assetClass, inServiceDate: inService, usefulLifeYears: life, supplierAddress: orNull(choice.supplierAddress) };
      }
    }
    let privateShareBp = 0;
    let privateShareNote: string | null = null;
    if (line.privateShare !== null) {
      const share = parsePercentText(line.privateShare.percent);
      if (share.ok) {
        privateShareBp = share.basisPoints;
        privateShareNote = orNull(line.privateShare.note);
      } else problems[`line.${index}.privateShare`] = share.code === 'empty' ? 'privateShare.error.empty' : share.code === 'range' ? 'privateShare.error.range' : 'privateShare.error.invalid';
    }
    lines.push({ description: description !== '' ? description : (line.asset?.designation.trim() ?? ''), accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: result.net, tax: result.tax, asset, privateShareBp, privateShareNote });
  });
  const sums = derived?.sums ?? null;
  const documentGross = form.document?.gross ?? sums?.gross ?? null;
  // The payment difference: what was paid minus the gross of the document. Equal amounts mean there is none.
  let differenceNet = 0;
  if (form.difference !== null) {
    const paid = parseMoneyText(form.difference.paid);
    if (!paid.ok) problems['difference'] = paid.code === 'empty' ? 'payDiff.error.required' : paid.code === 'ambiguous' ? 'amounts.error.ambiguousAmount' : 'amounts.error.invalidAmount';
    else if (documentGross === null || lines.length === 0) problems['difference'] = 'payDiff.error.noLines';
    else differenceNet = paid.minor - documentGross;
  }
  if (Object.keys(problems).length > 0) return { problems };
  const stored = options.paymentHints ?? {};
  const iban = orNull(form.header.iban);
  const paymentReference = orNull(form.header.paymentReference);
  const hintsChanged = (iban ?? undefined) !== stored.iban || (paymentReference ?? undefined) !== stored.reference;
  const { iban: _iban, reference: _reference, ...otherHints } = stored;
  // What the document states wins; else the totals follow the lines.
  const lineSums = lines.length === 0 ? null : sums;
  const totalOf = (key: 'net' | 'tax' | 'gross'): number | null => form.document?.[key] ?? lineSums?.[key] ?? null;
  if (form.difference !== null && differenceNet !== 0) {
    const { accountId, taxCodeKey, description } = form.difference;
    lines.push({ description: description.trim() !== '' ? description : (options.differenceName ?? 'Zahlungsdifferenz'), accountId, taxCodeKey, net: differenceNet, tax: 0, paymentDifference: true, privateShareBp: 0, privateShareNote: null });
  }
  const input: UpdateInput = {
    id: receiptId,
    kind: form.header.kind,
    supplierName: orNull(form.header.supplierName),
    supplierVatId: orNull(form.header.supplierVatId),
    documentNumber: orNull(form.header.documentNumber),
    issueDate: issueDate ?? null,
    serviceDateFrom: serviceDateFrom ?? null,
    serviceDateTo: serviceDateTo ?? null,
    dueDate: dueDate ?? null,
    currency: options.currency,
    netTotal: totalOf('net'),
    taxTotal: totalOf('tax'),
    grossTotal: totalOf('gross'),
    ...(statedTaxBase !== undefined && { statedTaxBase }),
    extractionHint: orNull(form.header.extractionHint),
    lines,
    ...(hintsChanged && { paymentHints: { ...otherHints, ...(iban !== null && { iban }), ...(paymentReference !== null && { reference: paymentReference }) } }),
  };
  return { input };
}

const PATHS = ['statedTaxBase', 'iban', 'paymentReference', 'supplierName', 'supplierVatId', 'documentNumber', 'issueDate', 'serviceDateFrom', 'serviceDateTo', 'dueDate', 'currency'] as const;

/**
 * Maps the server's rejection of an input to a field of the form: the message of an `invalid_input` starts with the path
 * ("lines.1.accountId: ..."). Returns undefined when the message names no field the screen has; the caller then shows it as a message.
 */
export function fieldOfValidationError(error: ApiError): { field: string; message: string } | undefined {
  if (error.reason !== 'invalid_input') return undefined;
  const text = error.message;
  const asset = /lines\.(\d+)\.asset\.(designation|assetClass|inServiceDate|usefulLifeYears)/u.exec(text);
  if (asset !== null) return { field: `line.${asset[1]}.asset.${asset[2] === 'usefulLifeYears' ? 'life' : asset[2]}`, message: text };
  const line = /lines\.(\d+)\.(accountId|taxCodeKey|net|tax|description)/u.exec(text);
  if (line !== null) {
    const column = line[2] === 'accountId' ? 'account' : line[2] === 'taxCodeKey' ? 'taxCode' : line[2] === 'description' ? 'description' : 'amount';
    return { field: `line.${line[1]}.${column}`, message: text };
  }
  for (const path of PATHS) {
    if (new RegExp(`(^|[^\\w.])${path}\\b`, 'u').test(text)) {
      const field = path === 'iban' || path === 'paymentReference' ? path : path === 'statedTaxBase' ? 'statedTax' : path === 'serviceDateFrom' ? 'serviceFrom' : path === 'serviceDateTo' ? 'serviceTo' : path;
      return { field, message: text };
    }
  }
  return undefined;
}

/** The line of a refusal of the private share (`Line 2: …`, from `receipt.update` or `receipt.book`): the key of its field, or undefined. */
export function privateShareFieldOf(error: ApiError): string | undefined {
  if (error.reason !== 'domain_error' || error.code === undefined || !error.code.startsWith('private_share')) return undefined;
  const line = /Line (\d+)/u.exec(error.message);
  return line === null ? undefined : `line.${Number(line[1]) - 1}.privateShare`;
}

export type Check = ReceiptDetail['checks'][number];

/** The server's checks of the saved receipt, attached to the fields they are about. */
export function checksByField(checks: readonly Check[], differenceLine = 0): Record<string, Check[]> {
  const result: Record<string, Check[]> = {};
  const add = (field: string, check: Check): void => {
    (result[field] ??= []).push(check);
  };
  for (const check of checks) {
    // The checks count all stored lines; the form holds the payment difference apart.
    if (check.code.startsWith('payment_difference') || (differenceLine > 0 && check.line === differenceLine)) {
      add('difference', check);
      continue;
    }
    const index = check.line === undefined ? undefined : check.line - (differenceLine > 0 && check.line > differenceLine ? 2 : 1);
    switch (check.code) {
      case 'missing_issue_date':
        add('issueDate', check);
        break;
      case 'missing_supplier':
        add('supplierName', check);
        break;
      case 'missing_document_number':
        add('documentNumber', check);
        break;
      case 'due_before_issue':
        add('dueDate', check);
        break;
      case 'line_missing_account':
        add(`line.${index ?? 0}.account`, check);
        break;
      case 'private_share_on_income':
      case 'private_share_on_asset':
        add(`line.${index ?? 0}.privateShare`, check);
        break;
      case 'line_account_not_income':
        add(`line.${index ?? 0}.account`, check);
        break;
      case 'line_tax_code_not_output':
        add(`line.${index ?? 0}.taxCode`, check);
        break;
      case 'line_missing_tax_code':
      case 'line_tax_on_recipient_owed':
      case 'owed_tax_deducted_on_excluded_category':
        add(`line.${index ?? 0}.taxCode`, check);
        break;
      case 'line_zero_net':
      case 'line_sign_mismatch':
      case 'credit_note_negative':
        add(`line.${index ?? 0}.amount`, check);
        break;
      case 'net_total_differs':
      case 'tax_total_differs':
      case 'gross_total_differs':
      case 'no_lines':
        add('amounts', check);
        break;
      default:
        add('general', check);
    }
  }
  return result;
}
