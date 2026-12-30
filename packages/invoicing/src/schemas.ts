import { richTextInput, richTextOutput } from '@marie/richtext';
import { z } from 'zod';
import { DOCUMENT_KINDS, EXPECTED_SUPPLY, LANGUAGES, UNIT_NAME_MAX, UNITS } from './repository.js';

export const id = z.uuid();
export const isoDate = z.iso.date();
export const minorUnits = z.int();
export const language = z.enum(LANGUAGES);

/** An id of an organization's layout, or the key of the built-in one. */
export const documentLayoutRefInput = z.union([id, z.literal('marie_standard')]);
export const country = z.string().regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2 code, upper case');
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
/** The name of a line or an item (ADR-0054): one line, 1 to 300 characters. */
export const LINE_NAME_MAX = 300;
export const lineName = z
  .string()
  .trim()
  .min(1)
  .max(LINE_NAME_MAX)
  .refine((value) => !/[\r\n]/.test(value), { message: 'The name is one line: put further text in the description' });

export const actorOutput = z.object({ type: z.string(), id: z.string() });
/** The same with the name of a person, for display (absent for an agent or when unknown). */
export const namedActorOutput = actorOutput.extend({ name: z.string().optional() });

// --- organization profile ----------------------------------------------------------------------------------------

export const profileFieldsInput = z.object({
  legalName: z.string().trim().min(1).max(200),
  addressLine1: z.string().trim().min(1).max(200),
  addressLine2: optionalText(200).default(null),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  country,
  vatId: optionalText(30).default(null),
  taxNumber: optionalText(30).default(null),
  email: optionalText(200).default(null),
  phone: optionalText(50).default(null),
  web: optionalText(200).default(null),
  bankAccountHolder: optionalText(200).default(null),
  iban: z.string().trim().min(15).max(34).nullable().default(null),
  bic: z.string().trim().min(8).max(11).nullable().default(null),
  companyRegisterNumber: optionalText(50).default(null),
  invoiceFooterText: optionalText(500).default(null),
  defaultPaymentDays: z.int().min(0).max(365).nullable().default(null),
  defaultIncomeAccountId: id.nullable().default(null),
  /** "Ansprechperson für Rechnungen": who the buyer asks about an invoice (BT-41 of the e-invoice, with the profile's telephone and e-mail address); null: the legal name. */
  invoiceContactName: optionalText(200).default(null),
  /** A file stored with `organization_logo.store`; null: no logo. */
  logoFileId: id.nullable().default(null),
  /** Print the payment code "Zahlen mit Code" (a QR code a banking app reads as a transfer) on issued invoices (ADR-0039). Can be on only with an IBAN (`scan_to_pay_needs_iban`). */
  scanToPay: z.boolean().default(false),
  /** The owner's private IBANs (ADR-0040): a bank transaction to or from one of them is proposed as a private withdrawal or deposit. At most 10; checked and stored without spaces. Never part of an invoice snapshot. */
  privateIbans: z.array(z.string().trim().min(15).max(42)).max(10).default([]),
});

export const profileOutput = profileFieldsInput.extend({ id, validFrom: z.string(), createdBy: actorOutput });

// --- contacts ----------------------------------------------------------------------------------------------------

/**
 * The EN 16931 electronic address schemes (EAS) MARIE offers for the e-invoice address of a contact (ADR-0071): `EM` (an e-mail
 * address, the default), `0204` (Leitweg-ID), `9914` (Austrian VAT id), `9930` (German VAT id), `0088` (GLN).
 */
export const E_INVOICE_ADDRESS_SCHEMES = ['EM', '0204', '9914', '9930', '0088'] as const;
export type EInvoiceAddressScheme = (typeof E_INVOICE_ADDRESS_SCHEMES)[number];

export const contactFieldsInput = z.object({
  kind: z.enum(['company', 'person']).default('company'),
  /** Acts as a business towards this seller (decides the tax rules). Default: a company is, a person is not; a sole proprietor is a person and a business. */
  isBusiness: z.boolean().optional(),
  name: z.string().trim().min(1).max(200),
  addressLine1: optionalText(200).default(null),
  addressLine2: optionalText(200).default(null),
  postalCode: optionalText(20).default(null),
  city: optionalText(100).default(null),
  country: country.nullable().default(null),
  email: optionalText(200).default(null),
  phone: optionalText(50).default(null),
  vatId: optionalText(30).default(null),
  isCustomer: z.boolean().default(true),
  isSupplier: z.boolean().default(false),
  defaultPaymentDays: z.int().min(0).max(365).nullable().default(null),
  defaultLanguage: language.nullable().default(null),
  /** The layout documents to this contact are drawn with unless the draft chooses another (ADR-0050 section 6): null follows the organization's standard, `marie_standard` or a layout id. */
  defaultLayoutRef: documentLayoutRefInput.nullable().default(null),
  eInvoiceConsent: z.boolean().default(false),
  eInvoiceConsentDate: isoDate.nullable().default(null),
  notes: optionalText(2000).default(null),
  /** Where the customer wants e-invoices (BT-49). With scheme `EM` it must be an e-mail address. */
  eInvoiceAddress: optionalText(200).default(null),
  /** The scheme of `eInvoiceAddress`; left out with an address it is `EM`. A scheme without an address is refused. */
  eInvoiceAddressScheme: z.enum(E_INVOICE_ADDRESS_SCHEMES).nullable().default(null),
  /** The reference the customer wants on every invoice (BT-10): a Leitweg-ID, a cost centre, a supplier number. */
  buyerReference: optionalText(200).default(null),
});

export const contactPersonFieldsInput = z.object({
  /** A person, a department, or both: at least one of the two. */
  name: optionalText(200).default(null),
  department: optionalText(200).default(null),
  function: optionalText(200).default(null),
  email: optionalText(200).default(null),
  phone: optionalText(50).default(null),
  /** Used by default for invoices, for estimates. */
  forInvoices: z.boolean().default(false),
  forEstimates: z.boolean().default(false),
  notes: optionalText(2000).default(null),
});

export const contactPersonOutput = contactPersonFieldsInput.extend({
  id,
  contactId: id,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const contactOutput = contactFieldsInput.extend({
  isBusiness: z.boolean(),
  id,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** The name of a unit of one's own: one line. */
export const unitName = z.string().trim().min(1).max(UNIT_NAME_MAX).regex(/^\P{Cc}+$/u, 'One line without control characters');

export const unitInput = z.enum(UNITS).describe('lfm is a linear metre, l a litre, t a tonne; own is a unit you name in unitName (for example a night or a pallet).');
export const unitNameInput = unitName.nullable().describe('Only with the unit own, and needed there: its name as it is printed, at most 20 characters.');

// --- items -------------------------------------------------------------------------------------------------------

export const itemFieldsInput = z.object({
  /** Your own article number; unique among your items. */
  number: optionalText(50).default(null),
  /** One line, at most 300 characters. */
  name: lineName,
  /** The formatted description (ADR-0054): the structure `{ blocks }` or a plain string (a paragraph per line); copied into a line with the name. Null: none. */
  description: richTextInput.default(null),
  unit: unitInput.default('piece'),
  unitName: unitNameInput.default(null),
  /** Net price per unit in minor units of the base currency (cents). A starting value: the line may change it. */
  unitPriceNet: z.int().min(0),
  /** The income account lines of this item are booked on; null: the default of the organization. */
  accountId: id.nullable().default(null),
  /** The preferred tax code; used only where the tax resolver offers it for the line. */
  taxCodeKey: z.string().trim().min(1).max(100).nullable().default(null),
});

export const itemOutput = itemFieldsInput.extend({
  description: richTextOutput,
  id,
  archivedAt: z.string().nullable(),
  version: z.int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** What the identifier check has to say about a value; a hint, never a refusal. */
export const hintOutput = z.object({ path: z.string(), message: z.record(z.string(), z.string()), verified: z.boolean() });

// --- documents ---------------------------------------------------------------------------------------------------

export const quantityText = z.string().regex(/^\d{1,9}([.,]\d{1,3})?$/, 'A positive decimal number with up to 3 decimal places, e.g. "1.5"');

/** "1,5" or "1.5" to thousandths: 1500. */
export function parseQuantity(text: string): number {
  const [whole = '0', fraction = ''] = text.replace(',', '.').split('.');
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
}

export function quantityString(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const fraction = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${Math.trunc(abs / 1000)}${fraction === '' ? '' : `.${fraction}`}`;
}

export const lineInput = z.object({
  /** What the line is called, one line (1 to 300 characters). It is BT-153 of the e-invoice. */
  name: lineName,
  /** A longer, formatted text below the name: the structure `{ blocks }` or a plain string (a paragraph per line, no Markdown); empty: none. It is BT-154 as plain text. */
  description: richTextInput.default(null),
  quantity: quantityText.default('1'),
  unit: unitInput.default('piece'),
  unitName: unitNameInput.optional(),
  /** Minor units per unit: net or gross according to the document's price mode. */
  unitPrice: z.int().min(0),
  /** A discount in basis points (1000 is 10 %), or an absolute amount in minor units; not both. */
  discountBp: z.int().min(1).max(10_000).optional(),
  discountAmount: z.int().min(1).optional(),
  /** Income account; default: the country module's account for services, or the organization's default. */
  accountId: id.optional(),
  /** Tax code; default: the resolver's suggestion for this customer and date. */
  taxCodeKey: z.string().min(1).max(100).optional(),
  /**
   * The catalogue item (`item.list`) this line was started from. It changes no amount and copies nothing: send the values you want on the line. Without `taxCodeKey`
   * the item's preferred tax code is used when it is allowed for this line. An archived or unknown item is refused.
   */
  itemId: id.optional(),
});

/**
 * A discount on the whole document (ADR-0037): `{ percentBp }` (basis points, 1 to 10 000: 1000 is 10 %) or `{ amount }` (minor units, net for a document with net prices,
 * gross for one with gross prices), never both. It is spread over the tax rates and the lines on the server.
 */
export const documentDiscountInput = z.union([
  z.object({ percentBp: z.int().min(1).max(10_000) }).strict(),
  z.object({ amount: z.int().min(1) }).strict(),
]);

export const documentDiscountOutput = z.union([z.object({ percentBp: z.int() }), z.object({ amount: z.int() })]);

export const lineOutput = z.object({
  position: z.int(),
  /** A line issued before ADR-0054 has one text; its first line is the name here, the rest the description. */
  name: z.string(),
  description: richTextOutput,
  quantity: z.string(),
  quantityMilli: z.int(),
  unit: z.enum(UNITS),
  /** The name of the unit `own`, else null. */
  unitName: z.string().nullable(),
  unitPrice: minorUnits,
  discountBp: z.int().nullable(),
  discountAmount: minorUnits.nullable(),
  accountId: id,
  taxCodeKey: z.string(),
  rateBp: z.int(),
  unitPriceNet: minorUnits,
  discountNet: minorUnits,
  /** The share of the line in the discount on the whole document, net; `net` is after it. */
  documentDiscountNet: minorUnits.default(0),
  net: minorUnits,
  tax: minorUnits,
  gross: minorUnits,
  itemId: id.nullable(),
});

export const totalsOutput = z.object({
  /** After the discount on the whole document. */
  net: minorUnits,
  tax: minorUnits,
  gross: minorUnits,
  /** The discount on the whole document, net (0 without one). */
  discountNet: minorUnits.default(0),
  /** `net` is after the discount; `discountNet` is the part of it that fell on this rate. */
  byRate: z.array(z.object({ taxCodeKey: z.string(), rateBp: z.int(), net: minorUnits, tax: minorUnits, discountNet: minorUnits.default(0) })),
});

export const sourceOutput = z.object({ citation: z.string(), url: z.string(), checkedOn: z.string(), reviewedByTaxAdvisor: z.boolean() });

export const issueOutput = z.object({
  /** `messageKey@path`: what to pass in `acknowledgedWarnings`. */
  id: z.string(),
  severity: z.enum(['error', 'warning']),
  /** A warning that is for information only: issuing does not ask for it in `acknowledgedWarnings`. */
  advisory: z.boolean().optional(),
  path: z.string(),
  messageKey: z.string(),
  /** By locale. */
  message: z.record(z.string(), z.string()),
  /** The provision behind a rule of the country module; null for a technical check of MARIE. */
  source: sourceOutput.nullable(),
});

export const noteOutput = z.object({ key: z.string(), texts: z.record(z.string(), z.string()), wordingNeedsReview: z.boolean() });

export const paymentOutput = z.object({
  id,
  journalEntryId: id,
  paymentDate: isoDate,
  /** Negative: money paid back to the customer (a refund, `invoice.record_refund`). */
  amount: minorUnits,
  role: z.enum(['bank', 'cash']),
  /** The bank account the money went to; null: the account with the system role bank. */
  bankAccountId: id.nullable(),
  state: z.enum(['draft', 'posted', 'reversed']),
  allocation: z.array(z.object({ position: z.int(), net: minorUnits, tax: minorUnits, gross: minorUnits })),
});

export const linkOutput = z.object({
  fromDocumentId: id,
  toDocumentId: id,
  relation: z.enum(['cancels', 'converted_to', 'corrects', 'deposit_for', 'final_for', 'deducts_from']),
  fromNumber: z.string().nullable(),
  toNumber: z.string().nullable(),
});

const organizationSnapshotOutput = profileFieldsInput.omit({ privateIbans: true }).extend({ profileId: id });
const contactSnapshotOutput = z.object({
  contactId: id,
  kind: z.enum(['company', 'person']),
  /** Absent on documents issued before the flag existed: then the kind decided. */
  isBusiness: z.boolean().optional(),
  name: z.string(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  vatId: z.string().nullable(),
  eInvoiceConsent: z.boolean(),
  /** The contact person the document names (ADR-0071); absent without one. */
  contactPerson: z.object({ id, name: z.string().nullable(), department: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable() }).optional(),
  /** Where the buyer receives invoices electronically (BT-49); absent without one. */
  electronicAddress: z.object({ address: z.string(), scheme: z.string() }).optional(),
});

/**
 * The status as clients know it. A reopened invoice is stored with the status `reopened` but reported as `issued` with
 * `reopened: true` (it is still the issued invoice, with its number, until it is issued again), so clients that
 * switch over the five states keep working; see docs/spikes/0026-invoice-reopen-notes.md.
 */
export const documentStatus = z.enum(['draft', 'issued', 'partly_paid', 'paid', 'cancelled', 'accepted', 'declined', 'settled']);

export const deductionOutput = z.object({
  advanceInvoiceId: id,
  advanceNumber: z.string().nullable(),
  advanceIssueDate: isoDate,
  taxCodeKey: z.string(),
  rateBp: z.int(),
  net: minorUnits,
  tax: minorUnits,
  gross: minorUnits,
});

export const advanceDeductionOutput = z.object({ advanceInvoiceId: id, amount: minorUnits.nullable().describe('The gross amount to deduct; null: all that is left of the advance invoice.') });

export const documentOutput = z.object({
  id,
  type: z.enum(['estimate', 'invoice', 'deposit_invoice', 'final_invoice', 'credit_note', 'cancellation']),
  status: documentStatus,
  /** The invoice was reopened and is being edited: its number is kept, it can be issued again (next revision) or restored. */
  reopened: z.boolean(),
  /** Derived at read time from the due date: unpaid or partly paid and past due. Not stored. */
  overdue: z.boolean(),
  /** Estimates only, derived at read time (never stored): issued and past `validUntil`. */
  expired: z.boolean(),
  number: z.string().nullable(),
  /** The current revision: 0 for a draft, 1 once issued, +1 for every re-issue after a reopening. */
  revision: z.int(),
  /** Null only for an invoice issued in another system whose contact is not known: `buyerAddress` is then all there is. */
  contactId: id.nullable(),
  contactName: z.string(),
  /** The contact person the document names (ADR-0071), an entry of the contact; null: none. An issued document prints what `contactSnapshot.contactPerson` holds. */
  contactPersonId: id.nullable(),
  /** The name (else the department) of that person, as frozen on an issued document, as it is now on a draft; null: none. */
  contactPersonName: z.string().nullable(),
  /** The reference the customer wants on the document (BT-10); invoices and cancellation documents. */
  buyerReference: z.string().nullable(),
  /** `marie`: issued by MARIE (rendered by it, with snapshots). `import`: issued in another system; the PDF is the original, MARIE did not render it and took no snapshots. */
  origin: z.enum(['marie', 'import']),
  /** `regular`, `advance` (an advance invoice, also one issued in another system) or `final`. Chosen in the draft, never changes once the invoice has a number. */
  kind: z.enum(DOCUMENT_KINDS),
  /** Advance invoices: `dated` (the service dates are the expected period), `none_agreed` (no time of supply is agreed; the service dates are the issue date and mean nothing), null while nothing is said (a draft) and on an imported advance invoice. */
  expectedSupply: z.enum(EXPECTED_SUPPLY).nullable(),
  /** Final invoices: the advance invoices named (editable while a draft or reopened; frozen with the issue). */
  advanceInvoiceIds: z.array(id),
  /** Advance invoices: the final invoice that settled it (status `settled`); null while no issued final invoice names it. */
  settledBy: z.object({ id, number: z.string().nullable() }).nullable(),
  /** Regular invoices (ADR-0047, section 6): the advance invoices a draft or reopened invoice deducts, with the amount to take (null: all that is left). After the issue it holds what was deducted. */
  advanceDeductions: z.array(advanceDeductionOutput),
  /** Advance invoices: what is left of what was received on it to deduct, in total and per tax code and rate (received less what issued, not cancelled invoices deducted). Null on every other invoice and in lists. */
  creditLeft: z.object({ net: minorUnits, tax: minorUnits, gross: minorUnits, byRate: z.array(z.object({ taxCodeKey: z.string(), rateBp: z.int(), net: minorUnits, tax: minorUnits })) }).nullable(),
  /** Advance invoices: the issued, not cancelled invoices that deduct from it, with the gross each deducted. Empty on every other invoice. */
  deductedBy: z.array(z.object({ documentId: id, number: z.string().nullable(), gross: minorUnits })),
  /** Final invoices and regular invoices that deduct: what was deducted when it was issued, per advance invoice and rate. Empty for a draft: see `advancePlan` of `invoice.get`. */
  deductions: z.array(deductionOutput),
  /** Final invoices and regular invoices that deduct: the gross of the deductions. */
  deductedAmount: minorUnits,
  /** The gross total less the deductions: what is owed before payments of the invoice itself (the total for every other invoice). */
  amountDue: minorUnits,
  /** Imported documents only: the buyer's address as printed on the original, lines separated by a line feed. */
  buyerAddress: z.string().nullable(),
  issueDate: isoDate,
  serviceFrom: isoDate,
  serviceTo: isoDate,
  dueDate: isoDate.nullable(),
  /** Estimates only: the last day the estimate holds; null for no limit and for every other type. */
  validUntil: isoDate.nullable(),
  currency: z.string(),
  language,
  priceMode: z.enum(['net', 'gross']),
  headerText: z.string().nullable(),
  footerText: z.string().nullable(),
  paymentTerms: z.string().nullable(),
  /** The title (ADR-0068), changeable in every state (document.set_title); null without one. */
  title: z.string().nullable(),
  /** The title printed on the issued page; null when none was printed (also before the issue and on imported documents). It differs from `title` when that was changed later. */
  printedTitle: z.string().nullable(),
  /** The discount on the whole document as it was entered (ADR-0037); null: none. What it comes to is `totals.discountNet`. */
  discount: documentDiscountOutput.nullable(),
  /** The draft's own choice of the payment code (ADR-0039); null follows the organization's setting. */
  scanToPay: z.boolean().nullable(),
  /** Issued documents: the page carries the payment code (frozen at the issue); false before the issue and on documents issued without it. */
  scanToPayPrinted: z.boolean(),
  /** The draft's choice of layout (ADR-0050): `marie_standard` or a layout id; null follows the standard (a reopened document: its snapshot's layout). Always null once issued. */
  layoutRef: z.string().nullable(),
  /** The layout the page is or will be drawn with: a draft or a reopened document as `layout.preview`/`issue` would resolve it now, an issued document as it was frozen. `ref` is null and `name` "MARIE Standard" for a document issued before layouts (drawn as it always was); `versionNo` is null for the built-in layout. `source` says where the choice comes from: the draft's own choice, the snapshot of the issued or reopened document, the contact's default layout, or the organization's standard. */
  effectiveLayout: z.object({ ref: z.string().nullable(), name: z.string(), versionNo: z.int().nullable(), source: z.enum(['draft', 'snapshot', 'contact', 'standard']) }),
  totals: totalsOutput,
  /** Sum of the posted payments. */
  paidAmount: minorUnits,
  /** What is still to be paid: the total less the posted payments (0 for a cancelled invoice and for a draft). */
  openAmount: minorUnits,
  lines: z.array(lineOutput),
  // Frozen at issue; null on a draft.
  organizationSnapshot: organizationSnapshotOutput.nullable(),
  contactSnapshot: contactSnapshotOutput.nullable(),
  taxProfileSnapshot: z.object({ scheme: z.string(), vatBasis: z.string() }).nullable(),
  legalNotes: z.array(noteOutput).nullable(),
  acknowledgedWarnings: z.array(z.string()).nullable(),
  /** The issued PDF (with the EN 16931 data inside when `embeddedXml`); fetch it with GET /api/files/<id>. */
  pdfFileId: id.nullable(),
  contentHash: z.string().nullable(),
  embeddedXml: z.boolean().nullable(),
  xmlSkippedReason: z.string().nullable(),
  issuedAt: z.string().nullable(),
  payments: z.array(paymentOutput),
  links: z.array(linkOutput),
  createdAt: z.string(),
});

/** One e-mail sent with an issued document. */
export const deliveryOutput = z.object({
  id,
  sentAt: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string(),
  revision: z.int(),
  actor: actorOutput,
});

/** The title of a document (ADR-0068): one line, at most 200 characters; an empty one counts as none (`titleValue`). */
export const titleInput = z
  .string()
  .trim()
  .max(200)
  .regex(/^[^\n\r\u2028\u2029]*$/, 'one line, without line breaks')
  .nullable();

/** What is stored: null for none; undefined stays undefined (unchanged). */
export const titleValue = <T extends string | null | undefined>(title: T): T | null => (title === '' ? null : title);

export const draftHeaderInput = z.object({
  contactId: id,
  /** The contact person (contact.get lists them), an entry of this contact, printed as "z. Hd." and written into the e-invoice; `null`: none. Another contact's person is refused (contact_person_not_of_contact), an archived one cannot be newly chosen (contact_person_archived). */
  contactPersonId: id.nullable().optional(),
  /** Default: today. */
  issueDate: isoDate.optional(),
  /** Default: the issue date. */
  serviceFrom: isoDate.optional(),
  /** Default: `serviceFrom`, or the issue date. */
  serviceTo: isoDate.optional(),
  /** Default: issue date plus `paymentDays`, the contact's or the organization's payment term. `null`: no due date. */
  dueDate: isoDate.nullable().optional(),
  paymentDays: z.int().min(0).max(365).optional(),
  /** Default: the contact's language, else German. */
  language: language.optional(),
  priceMode: z.enum(['net', 'gross']).optional(),
  headerText: z.string().trim().max(2000).nullable().optional(),
  footerText: z.string().trim().max(2000).nullable().optional(),
  paymentTerms: z.string().trim().max(500).nullable().optional(),
  /** The title (ADR-0068): one line to find the document by, printed below the heading when the document is issued; `null` or empty: none. */
  title: titleInput.optional(),
  /** A discount on the whole document (ADR-0037): `{ percentBp }` or `{ amount }`; `null` takes it away. Not on advance and final invoices (`document_discount_not_allowed`). */
  discount: documentDiscountInput.nullable().optional(),
  /** The payment code "Zahlen mit Code" on this invoice (ADR-0039): `true` or `false` for this draft, `null` follows the organization's setting (the default). Euro invoices only; printed on the issued PDF, and only if the organization has an IBAN when it is issued. */
  scanToPay: z.boolean().nullable().optional(),
  /** The layout of the page (ADR-0050): the id of a layout (layout.list) or `marie_standard`; `null` follows the organization's standard layout (a reopened invoice: the layout of its snapshot). An unknown or deleted layout is refused with `layout_not_found`. */
  layoutRef: documentLayoutRefInput.nullable().optional(),
});
