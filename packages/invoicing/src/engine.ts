/**
 * The shared logic of the document commands: the country module and tax environment of a date, turning what a person
 * typed into stored lines with amounts, checking a document (the country rules plus MARIE's own technical checks),
 * and turning a stored document into command output.
 */
import { checkImagePixels, type ImagePurpose } from './logo-image.js';
import type { CountryRegistry, HandlerContext } from '@marie/core';
import {
  OutsideKnowledgeError,
  type CountryModule,
  type InvoiceIssue,
  type IsoDate,
  type SupplyKind,
  type TaxCode,
  type VatScheme,
} from '@marie/country-api';
import { FILE_STORE, FileError, sha256Hex } from '@marie/files';
import { LEDGER_STORE, TAX_PROFILE_STORE, organizationOf, type Account, type OrganizationInfo, type TaxProfilePeriod } from '@marie/ledger';
import { clipLineName } from '@marie/richtext';
import type { z } from 'zod';
import { leftByRate, receivedByRate } from './deductions.js';
import { InvoicingError } from './errors.js';
import {
  CONTACT_STORE,
  DOCUMENT_STORE,
  ITEM_STORE,
  ORGANIZATION_PROFILE_STORE,
  type ContactRecord,
  type DocumentDetail,
  type DocumentLineRecord,
  type DocumentSummary,
  type DocumentTotals,
  type ItemRecord,
  type Language,
  type NewDocumentLine,
  type OrganizationProfile,
  type OrganizationProfileFields,
  type RenderInput,
  type Unit,
} from './repository.js';
import { effectiveLayoutOf } from './layout-choice.js';
import { buyerParty, electronicAddressOf, factsOf, sellerParty, type DocumentView } from './snapshot.js';
import { mayDemandXRechnung } from '@marie/einvoice';
import { computeDocumentAmounts, discountOf, type DocumentDiscountInput, type LineInput, type PriceMode } from './totals.js';
import { LINE_NAME_MAX, documentOutput, lineInput, parseQuantity, quantityString, totalsOutput, type issueOutput } from './schemas.js';

export type LineInputData = z.output<typeof lineInput>;
export type DocumentOutput = z.output<typeof documentOutput>;
export type IssueOutput = z.output<typeof issueOutput>;

export const todayOf = (context: HandlerContext): IsoDate => context.now.toISOString().slice(0, 10);

export function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export interface TaxEnvironment {
  readonly organization: OrganizationInfo;
  readonly module: CountryModule;
  readonly taxPeriod: TaxProfilePeriod;
  readonly scheme: VatScheme;
  /** The tax codes valid on the date of supply. */
  readonly codes: readonly TaxCode[];
}

/** The country module and the tax profile of the organization for a date of supply. */
export async function taxEnvironment(context: HandlerContext, countries: CountryRegistry, supplyDate: IsoDate): Promise<TaxEnvironment> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const taxPeriod = await context.tx.get(TAX_PROFILE_STORE).at(supplyDate);
  if (taxPeriod === undefined) {
    throw new InvoicingError('profile_missing', `No tax profile period covers ${supplyDate}; set one with tax_profile.set.`);
  }
  const scheme = module.taxProfile.schemes().find((candidate) => candidate.key === taxPeriod.vatScheme);
  if (scheme === undefined) throw new InvoicingError('profile_missing', `The VAT scheme ${taxPeriod.vatScheme} is not offered by the country module.`);
  try {
    const rateDate = module.tax.rateDate({ paymentDate: supplyDate, supplyDate });
    return { organization, module, taxPeriod, scheme, codes: module.tax.codes(rateDate.date) };
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new InvoicingError('outside_knowledge', error.message);
    throw error;
  }
}

export interface HeaderFields {
  readonly contactId: string;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly language: Language;
  readonly priceMode: PriceMode;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
}

export async function requireContact(context: HandlerContext, contactId: string, options: { allowArchived?: boolean } = {}): Promise<ContactRecord> {
  const contact = await context.tx.get(CONTACT_STORE).get(contactId);
  if (contact === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
  if (contact.archivedAt !== null && options.allowArchived !== true) throw new InvoicingError('contact_archived', `The contact "${contact.name}" is archived; unarchive it first.`);
  return contact;
}

/** The contact of a document that must have one: a draft and an estimate always do; an imported invoice may have none. */
export function contactIdOf(document: { readonly contactId: string | null }): string {
  if (document.contactId === null) throw new InvoicingError('imported_without_contact', 'This invoice was issued in another system and has no contact in MARIE.');
  return document.contactId;
}

export async function requireDocument(context: HandlerContext, documentId: string, options: { forUpdate?: boolean } = {}): Promise<DocumentDetail> {
  const document = await context.tx.get(DOCUMENT_STORE).get(documentId, options);
  if (document === undefined) throw new InvoicingError('not_found', `No document ${documentId}.`);
  return document;
}

/** The income account new lines are booked on: the organization's choice, else the country module's account for the kind of supply. */
async function defaultIncomeAccount(context: HandlerContext, environment: TaxEnvironment, profile: OrganizationProfileFields | undefined, kind: SupplyKind, accounts: readonly Account[]): Promise<Account | undefined> {
  if (profile?.defaultIncomeAccountId !== null && profile?.defaultIncomeAccountId !== undefined) {
    return accounts.find((account) => account.id === profile.defaultIncomeAccountId);
  }
  const templateKey = environment.module.invoiceRules.defaultIncomeAccount(environment.scheme.key, kind);
  return templateKey === undefined ? undefined : accounts.find((account) => account.templateKey === templateKey && account.active);
}

export function supplyContextOf(environment: TaxEnvironment, contact: ContactRecord, supplyDate: IsoDate, organizationCountry: string) {
  return {
    sellerScheme: environment.scheme.key,
    supplyDate,
    buyerCountry: contact.country ?? organizationCountry,
    buyerIsBusiness: contact.isBusiness,
    buyerHasVatId: contact.vatId !== null && contact.vatId.trim() !== '',
    kind: 'service' as SupplyKind,
  };
}

const NOT_FOR_INVOICES: ReadonlySet<string> = new Set(['reverse_charge', 'intra_community']);

/** Turns what a person typed into stored lines: defaults filled, rates fixed for the date of supply, amounts computed. */
/** The name of a unit goes with the unit `own` and with no other; null for every other unit. */
export function unitNameOf(input: { readonly unit: Unit; readonly unitName?: string | null | undefined }, code: 'invalid_line' | 'invalid_input', at = ''): string | null {
  const name = input.unitName ?? null;
  if (input.unit === 'own' && name === null) throw new InvoicingError(code, `${at}the unit "own" needs its name in unitName.`);
  if (input.unit !== 'own' && name !== null) throw new InvoicingError(code, `${at}unitName is only for the unit "own"; the unit here is "${input.unit}".`);
  return name;
}

export async function materializeLines(
  context: HandlerContext,
  environment: TaxEnvironment,
  contact: ContactRecord,
  header: Pick<HeaderFields, 'serviceTo' | 'priceMode'>,
  inputs: readonly LineInputData[],
  profile: OrganizationProfileFields | undefined,
  /** Lines the new ones replace: an item they name may be archived since (a line that is kept as it is must not fail for it). */
  existing: readonly Pick<DocumentLineRecord, 'itemId'>[] = [],
  /** The discount on the whole document (ADR-0037), already allowed for the kind of document (see `assertDiscountAllowed`). */
  discount: DocumentDiscountInput | null = null,
): Promise<{ lines: NewDocumentLine[]; totals: ReturnType<typeof computeDocumentAmounts> }> {
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  const resolution = environment.module.tax.resolve(supplyContextOf(environment, contact, header.serviceTo, environment.organization.country));
  const suggested = resolution.suggestions.find((suggestion) => suggestion.isDefault)?.taxCodeKey;
  const fallbackAccount = await defaultIncomeAccount(context, environment, profile, 'service', accounts);

  const kept = new Set(existing.flatMap((line) => (line.itemId === undefined || line.itemId === null ? [] : [line.itemId])));
  const items = new Map<string, ItemRecord>();
  for (const [index, input] of inputs.entries()) {
    if (input.itemId === undefined || items.has(input.itemId)) continue;
    const item = await context.tx.get(ITEM_STORE).get(input.itemId);
    if (item === undefined) throw new InvoicingError('item_not_found', `Line ${index + 1}: no item ${input.itemId}.`);
    if (item.archivedAt !== null && !kept.has(item.id)) {
      throw new InvoicingError('item_archived', `Line ${index + 1}: the item ${item.name} is archived. Restore it (item.restore) or leave itemId out.`);
    }
    items.set(item.id, item);
  }
  const offered = new Set(resolution.suggestions.map((suggestion) => suggestion.taxCodeKey));

  const prepared = inputs.map((input, index) => {
    const at = `Line ${index + 1}`;
    const item = input.itemId === undefined ? undefined : items.get(input.itemId);
    // ADR-0036 point 4: the item's preferred code only where the resolver offers it for this line; otherwise the resolver's default.
    const preferred = item?.taxCodeKey != null && offered.has(item.taxCodeKey) ? item.taxCodeKey : undefined;
    const taxCodeKey = input.taxCodeKey ?? preferred ?? suggested;
    if (taxCodeKey === undefined) {
      const reason = resolution.noSuggestionReason?.['en'] ?? 'no suggestion';
      throw new InvoicingError('tax_code_not_allowed', `${at}: the country module suggests no tax code (${reason}). Choose taxCodeKey yourself.`);
    }
    const code = environment.codes.find((candidate) => candidate.key === taxCodeKey);
    if (code === undefined) throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${taxCodeKey} is not valid on ${header.serviceTo}.`);
    if (code.direction === 'input' || code.forInvoices === false || NOT_FOR_INVOICES.has(code.category)) {
      throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${taxCodeKey} is for purchases and cannot be used on an invoice.`);
    }
    if (!environment.scheme.chargesVat && code.category === 'taxable') {
      throw new InvoicingError('tax_code_not_allowed', `${at}: the scheme ${environment.scheme.key} charges no VAT; ${taxCodeKey} is a taxable code.`);
    }
    const account = input.accountId === undefined ? fallbackAccount : accounts.find((candidate) => candidate.id === input.accountId);
    if (account === undefined) {
      throw new InvoicingError('account_not_found', input.accountId === undefined ? `${at}: there is no default income account; give accountId.` : `${at}: no account ${input.accountId}.`);
    }
    if (account.kind !== 'income' || !account.active) throw new InvoicingError('invalid_line', `${at}: account ${account.key} must be an active income account.`);
    const unitName = unitNameOf(input, 'invalid_line', `${at}: `);
    const quantityMilli = parseQuantity(input.quantity);
    if (quantityMilli <= 0) throw new InvoicingError('invalid_line', `${at}: the quantity must be above zero.`);
    if (input.discountBp !== undefined && input.discountAmount !== undefined) {
      throw new InvoicingError('invalid_line', `${at}: give a discount in percent or an amount, not both.`);
    }
    const amountInput: LineInput = { quantityMilli, unitPrice: input.unitPrice, discountBp: input.discountBp ?? null, discountAmount: input.discountAmount ?? null, taxCodeKey, rateBp: code.rate };
    return { input, unitName, account, quantityMilli, amountInput };
  });

  let totals: ReturnType<typeof computeDocumentAmounts>;
  try {
    totals = computeDocumentAmounts(
      prepared.map((line) => line.amountInput),
      header.priceMode,
    );
  } catch (error) {
    if (error instanceof RangeError) throw new InvoicingError('invalid_line', error.message);
    throw error;
  }
  if (discount !== null) {
    try {
      totals = computeDocumentAmounts(
        prepared.map((line) => line.amountInput),
        header.priceMode,
        discount,
      );
    } catch (error) {
      if (error instanceof RangeError) throw new InvoicingError('invalid_input', `The discount on the document: ${error.message}`);
      throw error;
    }
  }
  const lines = prepared.map((line, index): NewDocumentLine => {
    const amounts = totals.lines[index] as (typeof totals.lines)[number];
    return {
      position: index + 1,
      name: line.input.name,
      description: line.input.description ?? null,
      quantityMilli: line.quantityMilli,
      unit: line.input.unit,
      unitName: line.unitName,
      unitPrice: line.input.unitPrice,
      discountBp: line.input.discountBp ?? null,
      discountAmount: line.input.discountAmount ?? null,
      accountId: line.account.id,
      taxCodeKey: line.amountInput.taxCodeKey,
      rateBp: line.amountInput.rateBp,
      itemId: line.input.itemId ?? null,
      ...amounts,
    };
  });
  return { lines, totals };
}

/** Advance and final invoices take no discount on the whole document yet (ADR-0037, point 1). */
export function assertDiscountAllowed(discount: DocumentDiscountInput | null, kind: string, deducts = false): void {
  if (discount !== null && kind !== 'regular') {
    throw new InvoicingError('document_discount_not_allowed', 'An advance or a final invoice takes no discount on the whole document (ADR-0037). Put the discount on the lines, or take it away.');
  }
  if (discount !== null && deducts) {
    throw new InvoicingError('document_discount_not_allowed', 'An invoice that deducts advance invoices takes no discount on the whole document (ADR-0047). Put the discount on the lines, or take the deductions away.');
  }
}

/** The line inputs that would recreate a stored draft line (used to recompute when the header changes). */
export function inputOfLine(line: DocumentLineRecord): LineInputData {
  // A legacy line whose first line is above 300 characters: cut at a word end, the rest starts the description (ADR-0054 section 8).
  const clipped = line.name.length > LINE_NAME_MAX ? clipLineName(line.name) : undefined;
  return {
    name: clipped === undefined ? line.name : clipped.name,
    description: clipped === undefined || clipped.overflow === '' ? line.description : { blocks: [{ type: 'paragraph', runs: [{ text: clipped.overflow }] }, ...(line.description?.blocks ?? [])] },
    quantity: quantityString(line.quantityMilli),
    unit: line.unit,
    ...(line.unitName != null && { unitName: line.unitName }),
    unitPrice: line.unitPrice,
    ...(line.discountBp !== null && { discountBp: line.discountBp }),
    ...(line.discountAmount !== null && { discountAmount: line.discountAmount }),
    accountId: line.accountId,
    taxCodeKey: line.taxCodeKey,
    ...(line.itemId != null && { itemId: line.itemId }),
  };
}

const issueId = (messageKey: string, path: string): string => `${messageKey}@${path}`;

export function fromCountry(issue: InvoiceIssue): IssueOutput {
  return { id: issueId(issue.messageKey, issue.path), severity: issue.severity, path: issue.path, messageKey: issue.messageKey, message: { ...issue.message }, source: { ...issue.source } };
}

const technical = (severity: 'error' | 'warning', path: string, messageKey: string, de: string, en: string): IssueOutput => ({
  id: issueId(messageKey, path),
  severity,
  path,
  messageKey,
  message: { 'de-AT': de, en },
  source: null,
});

/** Refuses an advance or a final invoice where the country module does not support them for the way of taxation (ADR-0023): `outside_knowledge`. */
export function assertKindSupported(environment: TaxEnvironment, kind: string, on: IsoDate): void {
  if (kind === 'regular') return;
  // 'deducting': a regular invoice that deducts advance invoices needs what the country module knows of advance and final invoices
  let support: ReturnType<CountryModule['invoiceRules']['advanceFinalSupport']>;
  try {
    support = environment.module.invoiceRules.advanceFinalSupport({ sellerScheme: environment.scheme.key, on, vatBasis: environment.taxPeriod.vatBasis });
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new InvoicingError('outside_knowledge', error.message);
    throw error;
  }
  if (!support.supported) throw new InvoicingError('outside_knowledge', support.reason['en'] ?? Object.values(support.reason)[0] ?? 'Advance and final invoices are not supported here.');
}

export interface Checked {
  readonly issues: readonly IssueOutput[];
  readonly environment: TaxEnvironment;
  readonly facts: ReturnType<typeof factsOf>;
}

/**
 * Everything the issue step checks, for a draft or a document being issued: the country module's invoice rules and
 * MARIE's technical checks. Read-only.
 */
export async function checkDocument(
  context: HandlerContext,
  countries: CountryRegistry,
  view: DocumentView,
  contact: Pick<ContactRecord, 'name' | 'addressLine1' | 'addressLine2' | 'postalCode' | 'city' | 'country' | 'vatId' | 'kind' | 'isBusiness'> & { archivedAt?: string | null },
  profile: OrganizationProfileFields | undefined,
): Promise<Checked> {
  const environment = await taxEnvironment(context, countries, view.serviceTo);
  const { module } = environment;
  const issues: IssueOutput[] = [];
  const seller = profile === undefined ? undefined : sellerParty(profile);
  if (profile === undefined || seller === undefined) {
    issues.push(technical('error', 'organization', 'profile_missing', 'Die Stammdaten der Organisation (Name, Anschrift, UID, Bankverbindung) sind nicht erfasst.', 'The organization profile (name, address, VAT ID, bank details) has not been entered.'));
  }
  if (view.type === 'invoice' && view.kind !== undefined && (view.kind !== 'regular' || view.advanceFinal != null)) assertKindSupported(environment, view.kind === 'regular' ? 'deducting' : view.kind, view.issueDate);
  for (const problem of view.advanceFinal?.problems ?? []) {
    issues.push(technical('error', 'advance', problem.code, problem.message, problem.message));
  }
  const buyer = buyerParty(contact);
  const facts = factsOf(view, seller ?? sellerParty({ legalName: '', addressLine1: '', addressLine2: null, postalCode: '', city: '', country: environment.organization.country, vatId: null, taxNumber: null, email: null, phone: null, web: null, bankAccountHolder: null, iban: null, bic: null, companyRegisterNumber: null, invoiceFooterText: null, defaultPaymentDays: null, defaultIncomeAccountId: null, logoFileId: null, scanToPay: false }), buyer, environment.codes);
  // An estimate is not an invoice: the invoice rules (mandatory details, simplified form) do not apply to it.
  if (profile !== undefined && view.type !== 'estimate') {
    try {
      for (const issue of module.invoiceRules.validate(facts, { sellerScheme: environment.scheme.key, on: view.issueDate, vatBasis: environment.taxPeriod.vatBasis })) issues.push(fromCountry(issue));
    } catch (error) {
      if (error instanceof OutsideKnowledgeError) throw new InvoicingError('outside_knowledge', error.message);
      throw error;
    }
  }
  if (contact.archivedAt !== null && contact.archivedAt !== undefined) {
    issues.push(technical('error', 'contactId', 'contact_archived', 'Der Kontakt ist archiviert.', 'The contact is archived.'));
  }
  if (view.currency !== environment.organization.baseCurrency) {
    issues.push(technical('error', 'currency', 'foreign_currency_unsupported', 'Fremdwährungen werden noch nicht unterstützt.', 'Foreign currencies are not supported yet.'));
  }
  if (view.type === 'estimate' && view.validUntil != null && view.validUntil < view.issueDate) {
    issues.push(technical('error', 'validUntil', 'valid_until_before_issue', 'Die Gültigkeit endet vor dem Angebotsdatum.', 'The validity ends before the estimate date.'));
  }
  if (view.type === 'estimate' && view.lines.length === 0) {
    issues.push(technical('error', 'lines', 'no_lines', 'Das Angebot hat keine Positionen.', 'The estimate has no lines.'));
  }
  if (view.type === 'invoice' && view.totals.gross <= 0) {
    issues.push(technical('error', 'lines', 'total_not_positive', 'Der Gesamtbetrag muss größer als null sein.', 'The total must be above zero.'));
  }
  if (view.dueDate !== null && view.dueDate < view.issueDate) {
    issues.push(technical('error', 'dueDate', 'due_before_issue', 'Das Zahlungsziel liegt vor dem Rechnungsdatum.', 'The due date is before the issue date.'));
  }
  // Identifiers: syntax hints. Never an error: the formats are not verified against an official source.
  const identifierHints: Array<[string, string | null | undefined, 'vat_id' | 'tax_number', string]> = [
    ['seller.vatId', profile?.vatId, 'vat_id', environment.organization.country],
    ['seller.taxNumber', profile?.taxNumber, 'tax_number', environment.organization.country],
    ['buyer.vatId', contact.vatId, 'vat_id', contact.country ?? environment.organization.country],
  ];
  for (const [path, value, kind, countryCode] of identifierHints) {
    if (value === null || value === undefined || value.trim() === '') continue;
    const check = module.identifiers.validate(kind, value, countryCode);
    if (!check.valid) {
      issues.push({ id: issueId('identifier_format', path), severity: 'warning', path, messageKey: 'identifier_format', message: { ...(check.message ?? { en: 'The identifier does not look right.' }) }, source: null });
    }
  }
  // E-invoice data needs a seller identifier (EN 16931 BR-CO-26): without it the invoice is a plain PDF.
  if (view.type !== 'estimate' && profile !== undefined && (profile.vatId ?? '').trim() === '' && (profile.taxNumber ?? '').trim() === '') {
    issues.push(technical('warning', 'seller.taxNumber', 'einvoice_seller_identifier_missing', 'Ohne UID und ohne Steuernummer enthält die Rechnung keine E-Rechnungs-Daten (reines PDF).', 'Without a VAT ID and a tax number the invoice carries no e-invoice data (plain PDF).'));
  }
  // The chosen tax codes against what the module can verify.
  const resolution = module.tax.resolve({
    sellerScheme: environment.scheme.key,
    supplyDate: view.serviceTo,
    buyerCountry: contact.country ?? environment.organization.country,
    buyerIsBusiness: contact.isBusiness,
    buyerHasVatId: contact.vatId !== null && contact.vatId.trim() !== '',
    kind: 'service',
  });
  // An invoice does not say whether a line is goods or a service: a code the module verifies for either is a known one (an intra-Community supply of goods, ADR-0051 slice 5).
  const goodsResolution = module.tax.resolve({
    sellerScheme: environment.scheme.key,
    supplyDate: view.serviceTo,
    buyerCountry: contact.country ?? environment.organization.country,
    buyerIsBusiness: contact.isBusiness,
    buyerHasVatId: contact.vatId !== null && contact.vatId.trim() !== '',
    kind: 'goods',
  });
  const known = new Set([...resolution.suggestions, ...goodsResolution.suggestions].map((suggestion) => suggestion.taxCodeKey));
  const codes = [...new Set(view.lines.map((line) => line.taxCodeKey))];
  for (const code of codes) {
    if (known.has(code)) continue;
    const path = `taxCode:${code}`;
    if (known.size === 0) {
      issues.push(technical('warning', path, 'tax_code_without_verified_rule', `Für diesen Fall gibt es keine verifizierte Regel; der Steuercode ${code} wurde von Hand gewählt.`, `There is no verified rule for this case; tax code ${code} was chosen by hand.`));
    } else {
      issues.push(technical('warning', path, 'tax_code_differs_from_suggestion', `Der Steuercode ${code} entspricht nicht dem Vorschlag für diesen Kunden.`, `Tax code ${code} is not what is suggested for this customer.`));
    }
  }
  return { issues, environment, facts };
}

/**
 * ADR-0071: a business customer in Germany who takes XRechnung refuses a file without an electronic address of the buyer and a buyer reference. The file MARIE
 * writes (Factur-X, EN 16931) is valid without them, so these are warnings.
 */
export function germanBuyerWarnings(contact: Pick<ContactRecord, 'isBusiness' | 'country' | 'email' | 'eInvoiceAddress' | 'eInvoiceAddressScheme'>, buyerReference: string | null | undefined): IssueOutput[] {
  if (!contact.isBusiness || contact.country === null || !mayDemandXRechnung(contact.country)) return [];
  const missing = [
    ...(electronicAddressOf(contact) !== undefined ? [] : [technical('warning', 'buyer', 'buyer_electronic_address_missing',
      'Für den Kunden in Deutschland ist keine elektronische Adresse erfasst (Adresse für E-Rechnungen oder E-Mail-Adresse). Empfänger, die XRechnung verlangen, weisen die Datei ohne sie ab.',
      'No electronic address is stored for the customer in Germany (address for e-invoices or e-mail address). Recipients who take XRechnung refuse a file without one.')]),
    ...((buyerReference ?? '').trim() !== '' ? [] : [technical('warning', 'buyerReference', 'buyer_reference_missing',
      'Die Referenz des Kunden („Ihre Referenz“) fehlt. Empfänger in Deutschland, die XRechnung verlangen, weisen die Datei ohne sie ab.',
      "The customer's reference (\"Your reference\") is missing. Recipients in Germany who take XRechnung refuse a file without it.")]),
  ];
  return missing.map((issue) => ({ ...issue, advisory: true }));
}

export const hasErrors = (issues: readonly IssueOutput[]): boolean => issues.some((issue) => issue.severity === 'error');

export function describeIssues(issues: readonly IssueOutput[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message['en'] ?? Object.values(issue.message)[0] ?? issue.messageKey}`).join(' ');
}

/** The totals of a stored document as the commands answer them (a document without a discount has 0 where the stored totals say nothing). */
export function totalsOutputOf(totals: DocumentTotals): z.output<typeof totalsOutput> {
  return { net: totals.net, tax: totals.tax, gross: totals.gross, discountNet: totals.discountNet ?? 0, byRate: totals.byRate.map((rate) => ({ ...rate, discountNet: rate.discountNet ?? 0 })) };
}

/** What is left of an advance invoice that has its payments loaded; null for any other document (and for a list row, which carries no payments). */
function creditLeftOf(document: DocumentDetail): z.output<typeof documentOutput>['creditLeft'] {
  if (document.kind !== 'advance' || document.type !== 'invoice' || document.payments === undefined) return null;
  const left = leftByRate(receivedByRate(document.lines ?? [], document.payments), document.deductedBy);
  const net = left.reduce((sum, row) => sum + row.net, 0);
  const tax = left.reduce((sum, row) => sum + row.tax, 0);
  return { net, tax, gross: net + tax, byRate: left.map((row) => ({ ...row })) };
}

function deductedByOf(rows: DocumentDetail['deductedBy']): z.output<typeof documentOutput>['deductedBy'] {
  const byDocument = new Map<string, { documentId: string; number: string | null; gross: number }>();
  for (const row of rows) {
    const entry = byDocument.get(row.documentId) ?? { documentId: row.documentId, number: row.number, gross: 0 };
    entry.gross += row.net + row.tax;
    byDocument.set(row.documentId, entry);
  }
  return [...byDocument.values()];
}

export async function toDocumentOutput(context: HandlerContext, document: DocumentDetail | (DocumentSummary & { lines?: readonly DocumentLineRecord[] })): Promise<DocumentOutput> {
  const detail = document as DocumentDetail;
  const contact = document.contactId === null ? undefined : await context.tx.get(CONTACT_STORE).get(document.contactId);
  const payments = detail.payments ?? [];
  const paid = 'paidAmount' in document ? document.paidAmount : payments.filter((payment) => payment.state === 'posted').reduce((sum, payment) => sum + payment.amount, 0);
  const today = todayOf(context);
  const estimate = document.type === 'estimate';
  const deductions = document.deductions;
  const deducted = deductions.reduce((sum, row) => sum + row.net + row.tax, 0);
  const open = estimate || document.status === 'draft' || document.status === 'cancelled' || document.status === 'reopened' || document.status === 'settled' ? 0 : document.grossTotal - deducted - paid;
  const link = (detail.links ?? []).map((entry) => ({ ...entry }));
  // frozen on an issued document; live on a draft and on a reopened one (the next issue takes the person as they are then)
  const frozen = document.status === 'draft' || document.status === 'reopened' ? undefined : document.contactSnapshot?.contactPerson;
  const person = frozen ?? (document.contactPersonId == null ? undefined : await context.tx.get(CONTACT_STORE).getPerson(document.contactPersonId));
  return documentOutput.parse({
    id: document.id,
    type: document.type,
    status: document.status === 'reopened' ? 'issued' : document.status,
    reopened: document.status === 'reopened',
    overdue: !estimate && (document.status === 'issued' || document.status === 'partly_paid') && document.dueDate !== null && document.dueDate < today,
    expired: estimate && document.status === 'issued' && document.validUntil !== null && document.validUntil < today,
    number: document.number,
    revision: document.revision,
    contactId: document.contactId,
    contactName: document.contactSnapshot?.name ?? contact?.name ?? document.buyerAddress?.split('\n')[0] ?? '',
    contactPersonId: document.contactPersonId ?? null,
    contactPersonName: person?.name ?? person?.department ?? null,
    buyerReference: document.buyerReference ?? null,
    origin: document.origin,
    kind: document.kind,
    expectedSupply: document.expectedSupply,
    advanceInvoiceIds: [...document.advanceInvoiceIds],
    settledBy: document.settledBy === null ? null : { id: document.settledBy.documentId, number: document.settledBy.number },
    advanceDeductions: document.advanceDeductions.map((entry) => ({ advanceInvoiceId: entry.advanceInvoiceId, amount: entry.amount ?? null })),
    creditLeft: creditLeftOf(detail),
    deductedBy: deductedByOf(document.deductedBy),
    deductions: deductions.map((row) => ({ advanceInvoiceId: row.advanceDocumentId, advanceNumber: row.advanceNumber, advanceIssueDate: row.advanceIssueDate, taxCodeKey: row.taxCodeKey, rateBp: row.rateBp, net: row.net, tax: row.tax, gross: row.net + row.tax })),
    deductedAmount: deducted,
    amountDue: document.grossTotal - deducted,
    buyerAddress: document.buyerAddress,
    issueDate: document.issueDate,
    serviceFrom: document.serviceFrom,
    serviceTo: document.serviceTo,
    dueDate: document.dueDate,
    validUntil: document.validUntil,
    currency: document.currency,
    language: document.language,
    priceMode: document.priceMode,
    headerText: document.headerText,
    footerText: document.footerText,
    paymentTerms: document.paymentTerms,
    title: document.title,
    printedTitle: document.rendering?.title ?? null,
    discount: discountOf(document),
    scanToPay: document.scanToPay,
    scanToPayPrinted: document.rendering?.scanToPay === true,
    layoutRef: document.layoutRef,
    effectiveLayout: await effectiveLayoutOf(context, document),
    totals: document.totals,
    paidAmount: paid,
    openAmount: open,
    lines: (detail.lines ?? []).map(({ legacyText: _legacyText, ...line }) => ({ ...line, unitName: line.unitName ?? null, itemId: line.itemId ?? null, quantity: quantityString(line.quantityMilli) })),
    organizationSnapshot: document.organizationSnapshot,
    contactSnapshot: document.contactSnapshot,
    taxProfileSnapshot: document.taxProfileSnapshot,
    legalNotes: document.legalNotes === null ? null : document.legalNotes.map((note) => ({ ...note })),
    acknowledgedWarnings: document.acknowledgedWarnings === null ? null : [...document.acknowledgedWarnings],
    pdfFileId: document.renderedPdfFileId,
    contentHash: document.contentHash,
    embeddedXml: document.rendering?.embeddedXml ?? null,
    xmlSkippedReason: document.rendering?.xmlSkippedReason ?? null,
    issuedAt: document.issuedAt,
    payments: payments.map((payment) => ({ ...payment })),
    links: link,
    createdAt: document.createdAt,
  });
}

/**
 * The contact person a draft newly names or keeps (ADR-0071): an entry of `contactId`; an archived one can stay (`kept`, the person the draft already has), it
 * cannot be chosen.
 */
export async function requireContactPersonOf(context: HandlerContext, personId: string | null, contactId: string, kept?: string | null): Promise<void> {
  if (personId === null) return;
  const person = await context.tx.get(CONTACT_STORE).getPerson(personId);
  if (person === undefined) throw new InvoicingError('contact_person_not_found', `No contact person ${personId}.`);
  if (person.contactId !== contactId) throw new InvoicingError('contact_person_not_of_contact', 'The contact person does not belong to the contact of the document. Choose one of its own (contact.get), or null.');
  if (person.archivedAt !== null && personId !== kept) throw new InvoicingError('contact_person_archived', 'The contact person is archived. Choose another one, or restore it (contact_person.restore).');
}

/** The person a copy of a document takes over: an archived one is not newly chosen, so the copy has none. */
export async function carriedContactPerson(context: HandlerContext, personId: string | null | undefined): Promise<string | null> {
  if (personId == null) return null;
  const person = await context.tx.get(CONTACT_STORE).getPerson(personId);
  return person === undefined || person.archivedAt !== null ? null : personId;
}

export const profileOf = async (context: HandlerContext): Promise<OrganizationProfile | undefined> => context.tx.get(ORGANIZATION_PROFILE_STORE).current();

/** The bytes of a stored logo, checked against the hash recorded with the file; undefined when there is none. */
async function logoBytes(context: HandlerContext, fileId: string): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sha256: string } | undefined> {
  const file = await context.tx.get(ORGANIZATION_PROFILE_STORE).logoFile(fileId);
  if (file === undefined) return undefined;
  const bytes = await context.tx.get(FILE_STORE).read(context.organizationId, file.storageKey);
  if (sha256Hex(bytes) !== file.sha256 || bytes.length !== file.size) throw new FileError('blob_corrupt', 'The stored file does not match what was recorded when it was stored.');
  return { bytes, mimeType: file.mimeType, sha256: file.sha256 };
}

/** The bytes of a stored file that is no image to draw (a font), or an image of which only the header is read: no pixel check. */
export async function storedFileOf(context: HandlerContext, fileId: string | null | undefined): Promise<RenderInput['logo']> {
  if (fileId === null || fileId === undefined) return undefined;
  const file = await logoBytes(context, fileId);
  return file === undefined ? undefined : { bytes: file.bytes, mimeType: file.mimeType };
}

export interface ImageLoader {
  load(fileId: string | null | undefined, purpose: ImagePurpose): Promise<RenderInput['logo']>;
}

/**
 * Loads and checks stored layout images once per distinct `fileId` and SHA-256 within a single render, so referencing the
 * same image across logo, letter paper, or multiple image extras never reads or inflates the same bytes twice.
 */
export function createImageLoader(context: HandlerContext): ImageLoader {
  const byFileId = new Map<string, { readonly bytes: Uint8Array; readonly mimeType: string; readonly sha256: string } | undefined>();
  const checked = new Set<string>();
  return {
    async load(fileId: string | null | undefined, purpose: ImagePurpose): Promise<RenderInput['logo']> {
      if (fileId === null || fileId === undefined) return undefined;
      let file: { readonly bytes: Uint8Array; readonly mimeType: string; readonly sha256: string } | undefined;
      if (byFileId.has(fileId)) {
        file = byFileId.get(fileId);
      } else {
        file = await logoBytes(context, fileId);
        byFileId.set(fileId, file);
      }
      if (file === undefined) return undefined;
      const key = `${file.sha256}:${purpose}`;
      // `logo` pixel limits are strictly tighter than `letter_paper` limits; a SHA-256 checked as `logo` also satisfies `letter_paper`.
      if (!checked.has(key) && !(purpose === 'letter_paper' && checked.has(`${file.sha256}:logo`))) {
        checkImagePixels(file.bytes, file.mimeType, purpose);
        checked.add(key);
      }
      return { bytes: file.bytes, mimeType: file.mimeType };
    },
  };
}

/** An image to draw. One stored before the size check existed must not inflate to a huge image in the server process either. */
async function imageOf(context: HandlerContext, fileId: string | null | undefined, purpose: ImagePurpose): Promise<RenderInput['logo']> {
  const image = await storedFileOf(context, fileId);
  if (image !== undefined) checkImagePixels(image.bytes, image.mimeType, purpose);
  return image;
}

/** The logo a document is rendered with: the one a profile (or a frozen organization snapshot) names. Old snapshots have no field: no logo. Further images of a layout too. */
export const logoOf = (context: HandlerContext, logoFileId: string | null | undefined): Promise<RenderInput['logo']> => imageOf(context, logoFileId, 'logo');

/** The letter paper of a layout: it fills the page and may have more pixels than a logo. */
export const letterPaperOf = (context: HandlerContext, fileId: string | null | undefined): Promise<RenderInput['logo']> => imageOf(context, fileId, 'letter_paper');

/** For the endpoint that shows a logo: only a file that some version of the profile names as logo; undefined for anything else. Writes no file access log row. */
export async function readLogo(context: HandlerContext, fileId: string): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sha256: string } | undefined> {
  if (!(await context.tx.get(ORGANIZATION_PROFILE_STORE).isLogo(fileId))) return undefined;
  return logoBytes(context, fileId);
}
