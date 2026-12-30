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
  type PrintableSeller,
  type VatCategory,
} from '@marie/einvoice';
import { richTextToPlain } from '@marie/richtext';
import { UNIT_CODES } from './repository.js';
import { discountOf, type DocumentDiscountInput } from './totals.js';
import type {
  ContactPersonRecord,
  ContactRecord,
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
  /** The reference the customer wants (BT-10, printed as "Ihre Referenz"). */
  readonly buyerReference?: string | null | undefined;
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
  /** The closing text (Schlusstext), printed below the totals. The footer of the page is the profile's `invoiceFooterText`. */
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  readonly totals: DocumentTotals;
  /** The discount on the whole document as it was entered (ADR-0037); what it comes to is `totals.discountNet`. */
  readonly discount?: DocumentDiscountInput | null | undefined;
  readonly lines: readonly DocumentLineRecord[];
  /** The title (ADR-0068), printed below the heading; not on a cancellation document. */
  readonly title?: string | null | undefined;
  /** The draft's own choice of the payment code (ADR-0039); null or absent: the organization's setting decides. */
  readonly scanToPay?: boolean | null | undefined;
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
    buyerReference: document.buyerReference,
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
    discount: discountOf(document),
    lines: document.lines,
    scanToPay: document.scanToPay,
    title: document.type === 'cancellation' ? null : document.title,
    cancels,
    replaces,
  };
}

const blankToUndefined = (value: string | null | undefined): string | undefined => (value === null || value === undefined || value.trim() === '' ? undefined : value);

/** Where the buyer receives invoices electronically (ADR-0071, BT-49): the contact's address for e-invoices, else its e-mail address. Never a person's. */
export function electronicAddressOf(contact: Pick<ContactRecord, 'eInvoiceAddress' | 'eInvoiceAddressScheme' | 'email'>): ContactSnapshot['electronicAddress'] {
  if (blankToUndefined(contact.eInvoiceAddress) !== undefined) return { address: contact.eInvoiceAddress as string, scheme: contact.eInvoiceAddressScheme ?? 'EM' };
  return blankToUndefined(contact.email) === undefined ? undefined : { address: (contact.email as string).trim(), scheme: 'EM' };
}

/** The buyer as a document freezes it at the issue, and as a preview reads it: the contact of today and the contact person the document names. */
export function contactSnapshotOf(contact: ContactRecord, person: ContactPersonRecord | undefined): ContactSnapshot {
  const electronicAddress = electronicAddressOf(contact);
  return {
    contactId: contact.id, kind: contact.kind, isBusiness: contact.isBusiness, name: contact.name, addressLine1: contact.addressLine1, addressLine2: contact.addressLine2,
    postalCode: contact.postalCode, city: contact.city, country: contact.country, vatId: contact.vatId, eInvoiceConsent: contact.eInvoiceConsent,
    // the keys are left out without a value, so that a contact without the new data freezes what it always did
    ...(person !== undefined && { contactPerson: { id: person.id, name: person.name, department: person.department, email: person.email, phone: person.phone } }),
    ...(electronicAddress !== undefined && { electronicAddress }),
  };
}

/** "z. Hd. <this>": the name of the person, else the department. */
const attentionOf = (contact: Pick<ContactSnapshot, 'contactPerson'>): string | undefined => blankToUndefined(contact.contactPerson?.name) ?? blankToUndefined(contact.contactPerson?.department);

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
    // the country rules read the name of the line (ADR-0054 section 10)
    description: line.name,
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

/** What the render input and the frozen rendering summary carry for an advance or a final invoice: the numbers and dates the layout needs (the words come from the page's labels). */
export function advanceFinalOf(view: DocumentView): PrintableAdvanceFinal | undefined {
  if (view.type !== 'invoice') return undefined;
  if (view.kind === 'advance') {
    return { kind: 'advance', expectedSupply: view.expectedSupply ?? undefined, deductions: [], deductedNet: 0, deductedTax: 0, deductedGross: 0, amountDue: view.totals.gross };
  }
  // A final invoice and a regular invoice that deducts (ADR-0047 section 6) print the same block; the title is the one of the kind.
  if ((view.kind !== 'final' && view.kind !== 'regular' && view.kind !== undefined) || view.advanceFinal == null) return undefined;
  const block = view.advanceFinal;
  return {
    kind: view.kind === 'final' ? 'final' : 'regular',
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
  };
}

/** Half away from zero, for a share that may be negative (a cancellation document). */
const roundShare = (numerator: number, denominator: number): number => Math.sign(numerator) * Math.floor((2 * Math.abs(numerator) + denominator) / (2 * denominator));

/**
 * The amount a line shows on the page: before the discount on the whole document (the page shows that discount below the lines). With gross prices it is the gross
 * of the line before the discount: its gross plus its share and the tax on the share.
 */
export function lineAmountBeforeDiscount(line: DocumentLineRecord, priceMode: 'net' | 'gross'): number {
  const share = line.documentDiscountNet ?? 0;
  if (priceMode === 'net') return line.net + share;
  return line.gross + share + roundShare(share * line.rateBp, 10_000);
}

/** The seller as the page prints it, from the organization profile (or its frozen snapshot). Also used by the sample documents of the layout preview. */
export function printableSellerOf(organization: PrintInput['organization'], locale: string): PrintableSeller {
  return {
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
  };
}

/** The one stored text of a legacy line (ADR-0054), undefined for a line of the new model. */
const legacyOf = (line: DocumentLineRecord): string | undefined => (line.legacyText === undefined || line.legacyText === null ? undefined : line.legacyText);

/** The text of a line as the PDF draws it today: a legacy line as stored, otherwise the name and the plain text of the description below it. */
function printedText(line: DocumentLineRecord): string {
  const legacy = legacyOf(line);
  if (legacy !== undefined) return legacy;
  const plain = richTextToPlain(line.description);
  return plain === '' ? line.name : `${line.name}\n${plain}`;
}

/** BT-153 and BT-154: a legacy line is split at its first line break as it always was; any other has its name and the plain text of its description. */
function e16931TextOf(line: DocumentLineRecord): { readonly name: string; readonly description?: string } {
  const legacy = legacyOf(line);
  if (legacy !== undefined) {
    return { name: legacy.split('\n')[0] as string, ...(legacy.includes('\n') && { description: legacy.split('\n').slice(1).join('\n') }) };
  }
  const plain = richTextToPlain(line.description);
  return { name: line.name, ...(plain !== '' && { description: plain }) };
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
      // What the renderer draws for now: a legacy line its one text as stored, any other the name and below it the description as plain text (slice 2 draws the structure).
      description: printedText(line),
      ...(legacyOf(line) === undefined && { name: line.name, richDescription: line.description }),
      quantityMilli: line.quantityMilli,
      unitLabel: line.unitName ?? labels[`unit.${line.unit}`] ?? line.unit,
      unitPrice: line.unitPrice,
      ...(discountText !== undefined && { discountText }),
      rateBp: line.rateBp,
      amount: lineAmountBeforeDiscount(line, view.priceMode),
    };
  });
  const reference = view.cancels === null ? undefined : `${labels['cancelsInvoice'] ?? ''} ${view.cancels.number} (${formatDateText(view.cancels.issueDate, locale)})`.trim();
  const advanceFinal = advanceFinalOf(view);
  const titleKey = view.type === 'cancellation' ? 'title.cancellation' : view.type === 'estimate' ? 'title.estimate' : view.kind === 'advance' ? 'title.advance' : view.kind === 'final' ? 'title.final' : 'title.invoice';
  const attention = attentionOf(contact);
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
    ...(view.type === 'cancellation' && { documentKind: 'cancellation' as const }),
    ...(view.type === 'estimate' && view.validUntil != null && { validUntil: view.validUntil }),
    seller: printableSellerOf(organization, locale),
    ...(blankToUndefined(view.buyerReference) !== undefined && { buyerReference: view.buyerReference as string }),
    buyer: {
      name: contact.name,
      ...(attention !== undefined && { attention }),
      addressLines: addressLines({ line1: contact.addressLine1, line2: contact.addressLine2, postalCode: contact.postalCode, city: contact.city, country: contact.country }, organization.country, locale),
      ...(blankToUndefined(contact.vatId) !== undefined && { vatId: contact.vatId as string }),
    },
    ...(view.title != null && view.type !== 'cancellation' && { subject: view.title }),
    ...(reference !== undefined && { reference }),
    priceModeText: labels[view.priceMode === 'gross' ? 'priceGross' : 'priceNet'] ?? view.priceMode,
    ...(blankToUndefined(view.headerText) !== undefined && { headerText: view.headerText as string }),
    lines,
    byRate: view.totals.byRate.map((rate) => ({ rateBp: rate.rateBp, net: rate.net, tax: rate.tax })),
    netTotal: view.totals.net,
    taxTotal: view.totals.tax,
    grossTotal: view.totals.gross,
    ...((view.totals.discountNet ?? 0) !== 0 && {
      documentDiscount: {
        linesNet: view.totals.net + (view.totals.discountNet as number),
        discountNet: view.totals.discountNet as number,
        ...(view.discount != null && 'percentBp' in view.discount && { percentBp: view.discount.percentBp }),
      },
    }),
    ...(advanceFinal !== undefined && { advanceFinal }),
    ...(view.kind === 'advance' && view.expectedSupply === 'none_agreed' && { hideServiceDate: true }),
    notes: [...input.notes.map((note) => note.texts[locale] ?? Object.values(note.texts)[0] ?? '')],
    ...(blankToUndefined(view.footerText) !== undefined && { closingText: view.footerText as string }),
    ...(blankToUndefined(view.paymentTerms) !== undefined && { paymentTerms: view.paymentTerms as string }),
    // the footer of the page is the profile's; the document's own `footerText` is its closing text (above)
    ...(blankToUndefined(organization.invoiceFooterText) !== undefined && { footerText: organization.invoiceFooterText as string }),
    // The payment code (ADR-0039): only on an invoice a customer is asked to pay; the draft's choice, else the organization's setting. The renderer checks the rest.
    ...(view.type === 'invoice' && (view.scanToPay ?? organization.scanToPay ?? false) && { scanToPay: true }),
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
  // ADR-0023: an advance invoice is type 386; with no agreed time of supply it carries no date of supply and no period (BT-72 and BG-14 are optional).
  // A final invoice, and a regular invoice that deducts advance invoices (ADR-0047), is type 380 and names the advance invoices it deducts (BG-3) and the amount already paid (BT-113).
  const advance = view.kind === 'advance' && !cancellation;
  const datedSupply = !advance || view.expectedSupply === 'dated';
  const final = (view.kind === 'final' || view.kind === 'regular' || view.kind === undefined) && !cancellation && view.advanceFinal != null ? view.advanceFinal : undefined;
  const hasVatId = blankToUndefined(organization.vatId) !== undefined;
  const hasTaxNumber = blankToUndefined(organization.taxNumber) !== undefined;
  if (!hasVatId && !hasTaxNumber) {
    return { skippedReason: 'The seller has neither a VAT ID nor a tax number; EN 16931 requires one of them (BR-CO-26). Add the tax number to the organization profile.' };
  }
  const exemptionReasons: Partial<Record<VatCategory, string>> = {};
  const invoiceLines: InvoiceLine[] = [];
  /** Per VAT category and rate: the allowance share and the base of every line of the group (a group has an allowance when a share is not 0). */
  const documentAllowanceGroups = new Map<string, { amount: number; baseAmount: number; vatCategory: VatCategory; vatRate: number }>();
  for (const line of view.lines) {
    const code = codeOf(codes, line.taxCodeKey);
    if (code === undefined) return { skippedReason: `Tax code ${line.taxCodeKey} is not known on the date of supply.` };
    if (code.en16931Category === undefined) {
      return { skippedReason: `Tax code ${line.taxCodeKey} has no EN 16931 category (not verified yet); the invoice is a plain PDF.` };
    }
    const category = code.en16931Category as VatCategory;
    // BR-IC-11: an intra-community supply needs a delivery date or an invoice period, and an advance invoice with no agreed time of supply has neither.
    if (category === 'K' && !datedSupply) return { skippedReason: 'An advance invoice with no agreed time of supply cannot carry e-invoice data for an intra-community supply (rule BR-IC-11 needs a delivery date or a period); the invoice is a plain PDF.' };
    // BR-IC-02: an intra-community supply carries the seller's VAT ID (BT-31) and the buyer's VAT ID (BT-48).
    if (category === 'K' && (!hasVatId || blankToUndefined(contact.vatId) === undefined)) return { skippedReason: 'An intra-community supply needs the VAT ID of the seller and of the buyer on the e-invoice (rule BR-IC-02); the invoice is a plain PDF.' };
    if (category !== 'S' && exemptionReasons[category] === undefined) {
      const note = notes.find((candidate) => candidate.key === code.invoiceNoteKey);
      if (note === undefined) return { skippedReason: `Tax code ${line.taxCodeKey} needs an exemption reason text, and the document carries no note for it.` };
      exemptionReasons[category] = note.texts[view.language] ?? Object.values(note.texts)[0] ?? '';
    }
    const sign = cancellation ? -1 : 1;
    invoiceLines.push({
      id: String(line.position),
      ...e16931TextOf(line),
      quantityMilli: sign * line.quantityMilli,
      unitCode: UNIT_CODES[line.unit],
      // the code of an own unit only says "one": its name goes along, so that the data says what the page says
      ...(line.unitName != null && { properties: [{ name: input.labels['unit'] ?? 'unit', value: line.unitName }] }),
      unitPrice: line.unitPriceNet,
      vatCategory: category,
      vatRate: category === 'S' ? line.rateBp : 0,
      ...(line.discountNet !== 0 && { allowance: sign * line.discountNet }),
    });
    // BG-20: the discount on the whole document, per VAT category and rate: the shares of the lines, and the net they were taken from (the base is every line of the group, also one whose share rounds to 0)
    const share = line.documentDiscountNet ?? 0;
    const vatRate = category === 'S' ? line.rateBp : 0;
    const group = documentAllowanceGroups.get(`${category}|${vatRate}`) ?? { amount: 0, baseAmount: 0, vatCategory: category, vatRate };
    group.amount += share;
    group.baseAmount += line.net + share;
    documentAllowanceGroups.set(`${category}|${vatRate}`, group);
  }
  const documentAllowances = [...documentAllowanceGroups.values()].filter((group) => group.amount !== 0);
  const seller: Party = {
    name: organization.legalName,
    address: { line1: organization.addressLine1, ...(blankToUndefined(organization.addressLine2) !== undefined && { line2: organization.addressLine2 as string }), postCode: organization.postalCode, city: organization.city, countryCode: organization.country },
    ...(hasVatId && { vatId: organization.vatId as string }),
    ...(hasTaxNumber && { taxNumber: organization.taxNumber as string }),
    // BR-CO-26: without a VAT ID the seller needs another identifier (BT-29).
    ...(!hasVatId && { identifier: (blankToUndefined(organization.companyRegisterNumber) ?? organization.taxNumber) as string }),
    ...(blankToUndefined(organization.email) !== undefined && { email: organization.email as string }),
    // BG-6: only where the seller as frozen knows the field (issued from now on): an older snapshot gives the XML it always gave.
    ...(organization.invoiceContactName !== undefined && {
      contact: {
        personName: blankToUndefined(organization.invoiceContactName) ?? organization.legalName,
        ...(blankToUndefined(organization.phone) !== undefined && { phone: organization.phone as string }),
        ...(blankToUndefined(organization.email) !== undefined && { email: organization.email as string }),
      },
    }),
  };
  const person = contact.contactPerson;
  const buyer: Party = {
    name: contact.name,
    address: { line1: contact.addressLine1 ?? '', ...(blankToUndefined(contact.addressLine2) !== undefined && { line2: contact.addressLine2 as string }), postCode: contact.postalCode ?? '', city: contact.city ?? '', countryCode: contact.country ?? '' },
    ...(blankToUndefined(contact.vatId) !== undefined && { vatId: contact.vatId as string }),
    ...(contact.electronicAddress !== undefined && { electronicAddress: contact.electronicAddress }),
    ...(person !== undefined && {
      contact: {
        ...(blankToUndefined(person.name) !== undefined ? { personName: person.name as string } : blankToUndefined(person.department) !== undefined && { departmentName: person.department as string }),
        ...(blankToUndefined(person.phone) !== undefined && { phone: person.phone as string }),
        ...(blankToUndefined(person.email) !== undefined && { email: person.email as string }),
      },
    }),
  };
  const notesText = [
    ...notes.filter((note) => !Object.values(exemptionReasons).includes(note.texts[view.language] ?? '')).map((note) => note.texts[view.language] ?? ''),
    // BT-22, unstructured information about the invoice as a whole: who reads only the data reads the closing text too
    ...(blankToUndefined(view.footerText) !== undefined ? [view.footerText as string] : []),
  ];
  const invoice: Invoice = {
    number: view.number,
    // A corrected invoice with the same number: 384 and a reference to the preceding version (BG-3), the same number and its date.
    typeCode: cancellation ? '381' : view.replaces != null ? '384' : advance ? '386' : '380',
    issueDate: view.issueDate,
    ...(datedSupply && { deliveryDate: view.serviceTo }),
    ...(datedSupply && view.serviceFrom !== view.serviceTo && { servicePeriod: { from: view.serviceFrom, to: view.serviceTo } }),
    ...(view.dueDate !== null && { dueDate: view.dueDate }),
    currency: view.currency,
    ...(blankToUndefined(view.buyerReference) !== undefined && { buyerReference: view.buyerReference as string }),
    seller,
    buyer,
    ...(blankToUndefined(organization.iban) !== undefined && { iban: organization.iban as string }),
    paymentReference: view.number,
    ...(blankToUndefined(view.paymentTerms) !== undefined && { paymentTerms: view.paymentTerms as string }),
    ...(notesText.length > 0 && { notes: notesText }),
    ...(Object.keys(exemptionReasons).length > 0 && { exemptionReasons }),
    ...(view.cancels !== null && { precedingInvoice: view.cancels }),
    ...(view.replaces != null && { precedingInvoice: { number: view.number, issueDate: view.replaces.issueDate } }),
    ...(final !== undefined && {
      precedingInvoices: final.advances.map((named) => ({ number: named.number, issueDate: named.issueDate })),
      prepaidAmount: final.deductedGross,
    }),
    lines: invoiceLines,
    ...(documentAllowances.length > 0 && {
      documentAllowances: documentAllowances.map((group) => ({
        amount: (cancellation ? -1 : 1) * group.amount,
        baseAmount: (cancellation ? -1 : 1) * group.baseAmount,
        ...(view.discount != null && 'percentBp' in view.discount && { percentBp: view.discount.percentBp }),
        vatCategory: group.vatCategory,
        vatRate: group.vatRate,
        reason: view.language === 'en' ? 'Discount' : 'Rabatt',
      })),
    }),
  };
  return { invoice };
}

export function localeNote(note: { texts: Readonly<Record<string, string>> }, locale: string): string {
  return note.texts[locale] ?? Object.values(note.texts)[0] ?? '';
}
