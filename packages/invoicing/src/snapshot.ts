/**
 * From the stored facts of a document to what the country rules, the printed page and the EN 16931 file are fed.
 * Pure functions: an issued invoice is rendered only from its frozen snapshots (organization, contact, tax profile,
 * notes, lines, totals), never from live master data.
 */
import type { CountryModule, InvoiceFacts, InvoiceLineFacts, InvoiceParty, TaxCode } from '@marie/country-api';
import {
  formatDateText,
  formatMoney,
  formatRateText,
  type Invoice,
  type InvoiceLine,
  type Party,
  type PrintableAdvanceFinal,
  type PrintableInvoice,
  type PrintableLine,
  type VatCategory,
} from '@marie/einvoice';
import { UNIT_CODES } from './repository.js';
import type {
  ContactSnapshot,
  DocumentKind,
  ExpectedSupply,
  DocumentDetail,
  DocumentLineRecord,
  DocumentTotals,
  LegalNoteSnapshot,
  OrganizationProfileFields,
  OrganizationSnapshot,
} from './repository.js';

/** What a final invoice says about the advance invoices it names (ADR-0023): the plan at the issue, or at a preview. */
export interface AdvanceFinalView {
  readonly advances: readonly {
    readonly documentId: string;
    readonly number: string;
    readonly issueDate: string;
    /** What was deducted per rate; empty when nothing was received on the advance invoice. */
    readonly byRate: readonly { readonly rateBp: number; readonly net: number; readonly tax: number }[];
    readonly receivedGross: number;
  }[];
  readonly deductedNet: number;
  readonly deductedTax: number;
  readonly deductedGross: number;
  readonly amountDue: number;
  /** What stops the issue (the check turns each into an error of its own code). */
  readonly problems: readonly { readonly code: string; readonly message: string }[];
}

/** The part of a document the rendering and the rules read. A draft supplies the live profile and contact. */
export interface DocumentView {
  readonly type: 'invoice' | 'cancellation' | 'estimate';
  /** Invoices only (absent: regular). */
  readonly kind?: DocumentKind | undefined;
  readonly expectedSupply?: ExpectedSupply | null | undefined;
  /** Final invoices: the advance invoices and the deductions. */
  readonly advanceFinal?: AdvanceFinalView | null | undefined;
  readonly number: string | null;
  readonly issueDate: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly dueDate: string | null;
  /** Estimates only. */
  readonly validUntil?: string | null;
  readonly currency: string;
  readonly language: 'de-AT' | 'en';
  readonly priceMode: 'net' | 'gross';
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  readonly totals: DocumentTotals;
  readonly lines: readonly DocumentLineRecord[];
  /** The invoice a cancellation cancels. */
  readonly cancels: { readonly number: string; readonly issueDate: string } | null;
  /** An invoice issued again that replaces a version which had left MARIE: the date of that version. */
  readonly replaces?: { readonly issueDate: string } | null;
}

export function viewOf(document: DocumentDetail, cancels: DocumentView['cancels'], replaces: DocumentView['replaces'] = null, advanceFinal: AdvanceFinalView | null = null): DocumentView {
  return {
    type: document.type === 'cancellation' ? 'cancellation' : document.type === 'estimate' ? 'estimate' : 'invoice',
    kind: document.kind,
    expectedSupply: document.expectedSupply,
    advanceFinal,
    number: document.number,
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
    totals: document.totals,
    lines: document.lines,
    cancels,
    replaces,
  };
}

const blankToUndefined = (value: string | null | undefined): string | undefined => (value === null || value === undefined || value.trim() === '' ? undefined : value);

export function sellerParty(profile: OrganizationProfileFields): InvoiceParty {
  return {
    name: profile.legalName,
    address: { line1: profile.addressLine1, ...(blankToUndefined(profile.addressLine2) !== undefined && { line2: profile.addressLine2 as string }), postCode: profile.postalCode, city: profile.city, countryCode: profile.country },
    ...(blankToUndefined(profile.vatId) !== undefined && { vatId: profile.vatId as string }),
    ...(blankToUndefined(profile.taxNumber) !== undefined && { taxNumber: profile.taxNumber as string }),
    isBusiness: true,
  };
}

export function buyerParty(contact: Pick<ContactSnapshot, 'name' | 'addressLine1' | 'addressLine2' | 'postalCode' | 'city' | 'country' | 'vatId' | 'kind'> & { readonly isBusiness?: boolean | undefined }): InvoiceParty {
  return {
    name: contact.name,
    address: {
      line1: contact.addressLine1 ?? '',
      ...(blankToUndefined(contact.addressLine2) !== undefined && { line2: contact.addressLine2 as string }),
      postCode: contact.postalCode ?? '',
      city: contact.city ?? '',
      countryCode: contact.country ?? '',
    },
    ...(blankToUndefined(contact.vatId) !== undefined && { vatId: contact.vatId as string }),
    isBusiness: contact.isBusiness ?? contact.kind === 'company',
  };
}

function codeOf(codes: readonly TaxCode[], key: string): TaxCode | undefined {
  return codes.find((code) => code.key === key);
}

/** The document as the country rules read it. `codes` are the tax codes valid on the date of supply. */
export function factsOf(view: DocumentView, seller: InvoiceParty, buyer: InvoiceParty, codes: readonly TaxCode[]): InvoiceFacts {
  const lines = view.lines.map((line): InvoiceLineFacts => ({
    description: line.description,
    quantityMilli: line.quantityMilli,
    taxCodeKey: line.taxCodeKey,
    rateBp: line.rateBp,
    category: codeOf(codes, line.taxCodeKey)?.category ?? 'taxable',
    net: line.net,
    tax: line.tax,
  }));
  return {
    // The country rules know invoices; an estimate is read like one (the notes it needs are those of an invoice).
    type: view.type === 'estimate' ? 'invoice' : view.type,
    ...(view.number !== null && { number: view.number }),
    issueDate: view.issueDate,
    serviceFrom: view.serviceFrom,
    serviceTo: view.serviceTo,
    currency: view.currency,
    seller,
    buyer,
    lines,
    netTotal: view.totals.net,
    taxTotal: view.totals.tax,
    grossTotal: view.totals.gross,
    ...(view.kind !== undefined && view.kind !== 'regular' && { kind: view.kind }),
    ...(view.kind === 'advance' && view.expectedSupply != null && { expectedSupply: view.expectedSupply }),
    ...(view.kind === 'final' && view.advanceFinal != null && { advances: view.advanceFinal.advances.map((advance) => ({ number: advance.number, issueDate: advance.issueDate, receivedGross: advance.receivedGross })) }),
    ...(view.cancels !== null && { cancels: view.cancels }),
    ...(view.replaces !== null && view.replaces !== undefined && { replaces: view.replaces }),
  };
}

function regionName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function addressLines(parts: { line1: string | null; line2: string | null; postalCode: string | null; city: string | null; country: string | null }, ownCountry: string, locale: string): string[] {
  return [
    ...(blankToUndefined(parts.line1) === undefined ? [] : [parts.line1 as string]),
    ...(blankToUndefined(parts.line2) === undefined ? [] : [parts.line2 as string]),
    [parts.postalCode, parts.city].filter((part) => blankToUndefined(part) !== undefined).join(' '),
    ...(parts.country !== null && parts.country !== ownCountry ? [regionName(parts.country, locale)] : []),
  ].filter((line) => line !== '');
}

export interface PrintInput {
  readonly view: DocumentView;
  readonly organization: OrganizationSnapshot | OrganizationProfileFields;
  readonly contact: Omit<ContactSnapshot, 'contactId'> & { readonly contactId?: string };
  readonly notes: readonly LegalNoteSnapshot[];
  readonly labels: Readonly<Record<string, string>>;
  readonly isDraft: boolean;
}

/**
 * The data the layout of an advance or a final invoice is built from, and a minimal plain block of text lines with the same content (printed under the totals
 * until the layout exists). Words come from the labels of the country module.
 */
function advanceFinalPrintable(view: DocumentView, labels: Readonly<Record<string, string>>, locale: string): { readonly data: PrintableAdvanceFinal; readonly lines: readonly string[] } | undefined {
  const money = (minor: number): string => formatMoney(minor, view.currency, locale);
  if (view.type !== 'invoice') return undefined;
  if (view.kind === 'advance') {
    const expected = view.expectedSupply ?? undefined;
    const period = view.serviceFrom === view.serviceTo ? formatDateText(view.serviceTo, locale) : `${formatDateText(view.serviceFrom, locale)} – ${formatDateText(view.serviceTo, locale)}`;
    return {
      data: { kind: 'advance', expectedSupply: expected, deductions: [], deductedNet: 0, deductedTax: 0, deductedGross: 0, amountDue: view.totals.gross },
      lines: [expected === 'none_agreed' ? (labels['noSupplyTimeAgreed'] ?? '') : `${labels['expectedSupply'] ?? ''}: ${period}`],
    };
  }
  if (view.kind !== 'final' || view.advanceFinal == null) return undefined;
  const block = view.advanceFinal;
  const lines = [`${labels['deductionsHeading'] ?? ''}:`];
  for (const advance of block.advances) {
    for (const rate of advance.byRate) {
      lines.push(`${labels['advanceInvoice'] ?? ''} ${advance.number} (${formatDateText(advance.issueDate, locale)}), ${formatRateText(rate.rateBp, locale)}: ${labels['net'] ?? ''} ${money(rate.net)}, ${labels['vat'] ?? ''} ${money(rate.tax)}`);
    }
    if (advance.byRate.length === 0) lines.push(`${labels['advanceInvoice'] ?? ''} ${advance.number} (${formatDateText(advance.issueDate, locale)}): ${money(0)}`);
  }
  lines.push(`${labels['deductedTotal'] ?? ''}: ${money(-block.deductedGross)}`, `${labels['amountDue'] ?? ''}: ${money(block.amountDue)}`);
  return {
    data: {
      kind: 'final',
      deductions: block.advances.map((advance) => ({
        number: advance.number,
        issueDate: advance.issueDate,
        byRate: advance.byRate.map((rate) => ({ rateBp: rate.rateBp, net: rate.net, tax: rate.tax })),
        net: advance.byRate.reduce((sum, rate) => sum + rate.net, 0),
        tax: advance.byRate.reduce((sum, rate) => sum + rate.tax, 0),
        gross: advance.byRate.reduce((sum, rate) => sum + rate.net + rate.tax, 0),
      })),
      deductedNet: block.deductedNet,
      deductedTax: block.deductedTax,
      deductedGross: block.deductedGross,
      amountDue: block.amountDue,
    },
    lines,
  };
}

/** What the render input and the frozen rendering summary carry for an advance or a final invoice (the same shape the page is fed). */
export function advanceFinalOf(view: DocumentView, labels: Readonly<Record<string, string>>): PrintableAdvanceFinal | undefined {
  return advanceFinalPrintable(view, labels, view.language)?.data;
}

export function printableOf(input: PrintInput): PrintableInvoice {
  const { view, organization, contact, labels } = input;
  const locale = view.language;
  const money = (minor: number): string => formatMoney(minor, view.currency, locale);
  const lines = view.lines.map((line): PrintableLine => {
    const discountText =
      line.discountBp !== null ? `-${formatRateText(Math.abs(line.discountBp), locale)} ${labels['discount'] ?? ''}`.trim()
      : line.discountAmount !== null ? `${labels['discount'] ?? ''} ${money(-Math.abs(line.discountAmount))}`.trim()
      : undefined;
    return {
      position: line.position,
      description: line.description,
      quantityMilli: line.quantityMilli,
      unitLabel: labels[`unit.${line.unit}`] ?? line.unit,
      unitPrice: line.unitPrice,
      ...(discountText !== undefined && { discountText }),
      rateBp: line.rateBp,
      amount: view.priceMode === 'gross' ? line.gross : line.net,
    };
  });
  const reference = view.cancels === null ? undefined : `${labels['cancelsInvoice'] ?? ''} ${view.cancels.number} (${formatDateText(view.cancels.issueDate, locale)})`.trim();
  const advanceFinal = advanceFinalPrintable(view, labels, locale);
  const titleKey = view.type === 'cancellation' ? 'title.cancellation' : view.type === 'estimate' ? 'title.estimate' : view.kind === 'advance' ? 'title.advance' : view.kind === 'final' ? 'title.final' : 'title.invoice';
  return {
    title: labels[titleKey] ?? view.type,
    ...(view.number !== null && { number: view.number }),
    isDraft: input.isDraft,
    locale,
    currency: view.currency,
    labels,
    issueDate: view.issueDate,
    serviceFrom: view.serviceFrom,
    serviceTo: view.serviceTo,
    ...(view.dueDate !== null && { dueDate: view.dueDate }),
    ...(view.type === 'estimate' && { kind: 'estimate' as const }),
    ...(view.type === 'estimate' && view.validUntil != null && { validUntil: view.validUntil }),
    seller: {
      name: organization.legalName,
      addressLines: addressLines({ line1: organization.addressLine1, line2: organization.addressLine2, postalCode: organization.postalCode, city: organization.city, country: organization.country }, organization.country, locale),
      ...(blankToUndefined(organization.vatId) !== undefined && { vatId: organization.vatId as string }),
      ...(blankToUndefined(organization.taxNumber) !== undefined && { taxNumber: organization.taxNumber as string }),
      ...(blankToUndefined(organization.email) !== undefined && { email: organization.email as string }),
      ...(blankToUndefined(organization.phone) !== undefined && { phone: organization.phone as string }),
      ...(blankToUndefined(organization.web) !== undefined && { web: organization.web as string }),
      ...(blankToUndefined(organization.companyRegisterNumber) !== undefined && { companyRegister: organization.companyRegisterNumber as string }),
      ...(blankToUndefined(organization.iban) !== undefined && {
        bank: {
          iban: organization.iban as string,
          ...(blankToUndefined(organization.bankAccountHolder) !== undefined && { accountHolder: organization.bankAccountHolder as string }),
          ...(blankToUndefined(organization.bic) !== undefined && { bic: organization.bic as string }),
        },
      }),
    },
    buyer: {
      name: contact.name,
      addressLines: addressLines({ line1: contact.addressLine1, line2: contact.addressLine2, postalCode: contact.postalCode, city: contact.city, country: contact.country }, organization.country, locale),
      ...(blankToUndefined(contact.vatId) !== undefined && { vatId: contact.vatId as string }),
    },
    ...(reference !== undefined && { reference }),
    priceModeText: labels[view.priceMode === 'gross' ? 'priceGross' : 'priceNet'] ?? view.priceMode,
    ...(blankToUndefined(view.headerText) !== undefined && { headerText: view.headerText as string }),
    lines,
    byRate: view.totals.byRate.map((rate) => ({ rateBp: rate.rateBp, net: rate.net, tax: rate.tax })),
    netTotal: view.totals.net,
    taxTotal: view.totals.tax,
    grossTotal: view.totals.gross,
    ...(advanceFinal !== undefined && { advanceFinal: advanceFinal.data }),
    ...(view.kind === 'advance' && view.expectedSupply === 'none_agreed' && { hideServiceDate: true }),
    notes: [...advanceFinal?.lines ?? [], ...input.notes.map((note) => note.texts[locale] ?? Object.values(note.texts)[0] ?? '')],
    ...(blankToUndefined(view.paymentTerms) !== undefined && { paymentTerms: view.paymentTerms as string }),
    ...(blankToUndefined(organization.invoiceFooterText) !== undefined && { footerText: organization.invoiceFooterText as string }),
  };
}

export type En16931Result = { readonly invoice: Invoice; readonly skippedReason?: undefined } | { readonly invoice?: undefined; readonly skippedReason: string };

/**
 * The EN 16931 model of the document, or why there is none (a plain PDF invoice is a valid invoice). The categories come
 * from the tax codes; a code without one (the module has not verified it) means no XML.
 */
export function en16931Of(input: PrintInput, codes: readonly TaxCode[]): En16931Result {
  const { view, organization, contact, notes } = input;
  const cancellation = view.type === 'cancellation';
  if (view.number === null) return { skippedReason: 'The document has no number yet.' };
  // ADR-0023: the writer states what is true. A final invoice would show its whole total as the amount due and an advance invoice with no agreed time of supply
  // would show a date of supply nobody agreed; the type code 386, the prepaid amount and the preceding invoices follow with the layout.
  if (view.kind === 'final') return { skippedReason: 'Final invoices carry no e-invoice data yet (the deductions and the prepaid amount are not written); the invoice is a plain PDF.' };
  if (view.kind === 'advance' && view.expectedSupply !== 'dated') return { skippedReason: 'An advance invoice with no agreed time of supply carries no e-invoice data yet; the invoice is a plain PDF.' };
  const hasVatId = blankToUndefined(organization.vatId) !== undefined;
  const hasTaxNumber = blankToUndefined(organization.taxNumber) !== undefined;
  if (!hasVatId && !hasTaxNumber) {
    return { skippedReason: 'The seller has neither a VAT ID nor a tax number; EN 16931 requires one of them (BR-CO-26). Add the tax number to the organization profile.' };
  }
  const exemptionReasons: Partial<Record<VatCategory, string>> = {};
  const invoiceLines: InvoiceLine[] = [];
  for (const line of view.lines) {
    const code = codeOf(codes, line.taxCodeKey);
    if (code === undefined) return { skippedReason: `Tax code ${line.taxCodeKey} is not known on the date of supply.` };
    if (code.en16931Category === undefined) {
      return { skippedReason: `Tax code ${line.taxCodeKey} has no EN 16931 category (not verified yet); the invoice is a plain PDF.` };
    }
    const category = code.en16931Category as VatCategory;
    if (category !== 'S' && exemptionReasons[category] === undefined) {
      const note = notes.find((candidate) => candidate.key === code.invoiceNoteKey);
      if (note === undefined) return { skippedReason: `Tax code ${line.taxCodeKey} needs an exemption reason text, and the document carries no note for it.` };
      exemptionReasons[category] = note.texts[view.language] ?? Object.values(note.texts)[0] ?? '';
    }
    const sign = cancellation ? -1 : 1;
    invoiceLines.push({
      id: String(line.position),
      name: line.description.split('\n')[0] as string,
      ...(line.description.includes('\n') && { description: line.description.split('\n').slice(1).join('\n') }),
      quantityMilli: sign * line.quantityMilli,
      unitCode: UNIT_CODES[line.unit],
      unitPrice: line.unitPriceNet,
      vatCategory: category,
      vatRate: category === 'S' ? line.rateBp : 0,
      ...(line.discountNet !== 0 && { allowance: sign * line.discountNet }),
    });
  }
  const seller: Party = {
    name: organization.legalName,
    address: { line1: organization.addressLine1, ...(blankToUndefined(organization.addressLine2) !== undefined && { line2: organization.addressLine2 as string }), postCode: organization.postalCode, city: organization.city, countryCode: organization.country },
    ...(hasVatId && { vatId: organization.vatId as string }),
    ...(hasTaxNumber && { taxNumber: organization.taxNumber as string }),
    // BR-CO-26: without a VAT ID the seller needs another identifier (BT-29).
    ...(!hasVatId && { identifier: (blankToUndefined(organization.companyRegisterNumber) ?? organization.taxNumber) as string }),
    ...(blankToUndefined(organization.email) !== undefined && { email: organization.email as string }),
  };
  const buyer: Party = {
    name: contact.name,
    address: { line1: contact.addressLine1 ?? '', ...(blankToUndefined(contact.addressLine2) !== undefined && { line2: contact.addressLine2 as string }), postCode: contact.postalCode ?? '', city: contact.city ?? '', countryCode: contact.country ?? '' },
    ...(blankToUndefined(contact.vatId) !== undefined && { vatId: contact.vatId as string }),
  };
  const notesText = notes.filter((note) => !Object.values(exemptionReasons).includes(note.texts[view.language] ?? '')).map((note) => note.texts[view.language] ?? '');
  const invoice: Invoice = {
    number: view.number,
    // A corrected invoice with the same number: 384 and a reference to the preceding version (BG-3), the same number and its date.
    typeCode: cancellation ? '381' : view.replaces != null ? '384' : '380',
    issueDate: view.issueDate,
    deliveryDate: view.serviceTo,
    ...(view.serviceFrom !== view.serviceTo && { servicePeriod: { from: view.serviceFrom, to: view.serviceTo } }),
    ...(view.dueDate !== null && { dueDate: view.dueDate }),
    currency: view.currency,
    seller,
    buyer,
    ...(blankToUndefined(organization.iban) !== undefined && { iban: organization.iban as string }),
    paymentReference: view.number,
    ...(blankToUndefined(view.paymentTerms) !== undefined && { paymentTerms: view.paymentTerms as string }),
    ...(notesText.length > 0 && { notes: notesText }),
    ...(Object.keys(exemptionReasons).length > 0 && { exemptionReasons }),
    ...(view.cancels !== null && { precedingInvoice: view.cancels }),
    ...(view.replaces != null && { precedingInvoice: { number: view.number, issueDate: view.replaces.issueDate } }),
    lines: invoiceLines,
  };
  return { invoice };
}

export function localeNote(note: { texts: Readonly<Record<string, string>> }, locale: string): string {
  return note.texts[locale] ?? Object.values(note.texts)[0] ?? '';
}
