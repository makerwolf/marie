import {
  InvoicingError,
  type ActorRef,
  type DocumentDeliveryRecord,
  type DocumentLineRecord,
  type DocumentPayment,
  type DocumentRecord,
  type DocumentTotals,
  type InvoicePolicy,
  type IssuableType,
  type LeftMarie,
  type NumberSequence,
  type PolicyChange,
  type ReopenEpisode,
  splitLegacyText,
} from '@marie/invoicing';
import type { RichText } from '@marie/richtext';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

/** A structure as the text of a jsonb parameter (cast it with `::jsonb`); null stays SQL null. */
export const jsonOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

export type Db = Kysely<Database> | Transaction<Database>;

interface PgError extends Error {
  code?: string;
  constraint?: string;
}

/** Translates a rule the invoicing triggers refused into an `InvoicingError`; anything else is returned unchanged. */
export function translateInvoicingDbError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const pg = error as PgError;
  if (pg.code === '23505' && (pg.constraint === 'document_number_unique' || pg.constraint === 'document_invoice_number_unique' || pg.constraint === 'document_cancellation_number_unique' || pg.constraint === 'document_estimate_number_unique')) {
    return new InvoicingError('number_conflict', 'A document with this number exists already in this series. Set the next value of the sequence above it (number_sequence.set).');
  }
  if (pg.code === '23505' && pg.constraint === 'document_layout_one_standard') return new InvoicingError('layout_version_conflict', 'The standard layout was changed in the meantime. Read the layouts again (layout.list) and repeat the change.');
  if (pg.code === '23505' && pg.constraint === 'document_layout_name_once') return new InvoicingError('layout_name_taken', 'Another layout has this name.');
  if (pg.code === '23505' && pg.constraint === 'layout_font_name_once') return new InvoicingError('font_name_taken', 'Another font has this name.');
  if (pg.code === '23505' && pg.constraint === 'document_layout_version_layout_id_version_no_key') return new InvoicingError('layout_version_conflict', 'The layout was changed in the meantime. Read it again (layout.get) and repeat the change.');
  if (pg.code === '23505' && pg.constraint === 'item_number_unique') return new InvoicingError('item_number_taken', 'Another item has this number.');
  if (pg.code === '23503') {
    if (pg.constraint === 'document_title_document_fk' || pg.constraint === 'document_title_archived_fk') return new InvoicingError('not_found', 'The document of the title does not exist.');
    if (pg.constraint === 'document_line_item_fk') return new InvoicingError('item_not_found', 'A line refers to an item that does not exist (or an item that a line uses cannot be deleted: archive it).');
    if (pg.constraint === 'item_organization_id_account_id_fkey') return new InvoicingError('account_not_found', 'The account of the item does not exist.');
    if (pg.constraint === 'document_contact_person_fk') return new InvoicingError('contact_person_not_of_contact', 'The contact person does not belong to the contact of the document (or a person a document names cannot be deleted: archive it).');
    if (pg.constraint === 'document_organization_id_contact_id_fkey') return new InvoicingError('contact_not_found', 'The contact does not exist.');
    if (pg.constraint === 'document_line_organization_id_account_id_fkey') return new InvoicingError('account_not_found', 'A line refers to an account that does not exist.');
    if (pg.constraint === 'organization_profile_organization_id_default_income_account_id_fkey') return new InvoicingError('account_not_found', 'The default income account does not exist.');
  }
  const match = /^marie:([a-z_]+)/.exec(error.message);
  if (match?.[1] === undefined) return error;
  const message = error.message.replace(/^marie:[a-z_]+:\s*/, '');
  switch (match[1]) {
    case 'layout_frozen':
    case 'layout_kept':
    case 'document_frozen':
      return new InvoicingError('frozen', message);
    case 'document_transition':
      return new InvoicingError('wrong_status', message);
    case 'number_conflict':
      return new InvoicingError('number_conflict', message);
    case 'number_sequence_invalid':
      return new InvoicingError('number_sequence_invalid', message);
    case 'overpayment':
      return new InvoicingError('overpayment', message);
    case 'overrefund':
      return new InvoicingError('overrefund', message);
    case 'has_payments':
      return new InvoicingError('has_payments', message);
    case 'document_totals':
      return new InvoicingError('validation_failed', message);
    case 'policy_strict':
      return new InvoicingError('policy_strict', message);
    case 'left_marie':
      return new InvoicingError('left_marie', message);
    case 'reason_required':
      return new InvoicingError('reason_required', message);
    case 'imported_document':
      return new InvoicingError('imported_document', message);
    case 'not_imported':
      return new InvoicingError('not_imported', message);
    case 'settled_by_final_invoice':
      return new InvoicingError('settled_by_final_invoice', message);
    case 'advance_taken':
      return new InvoicingError('advance_taken', message);
    case 'advance_invalid':
      return new InvoicingError('advance_invoice_invalid', message);
    case 'advance_draft_payment':
      return new InvoicingError('advance_has_draft_payment', message);
    case 'deduction_rate':
      return new InvoicingError('deduction_rate_not_in_lines', message);
    case 'deduction_exceeds':
      return new InvoicingError('deduction_exceeds_lines', message);
    case 'deduction_amount':
    case 'advance_links':
      return new InvoicingError('validation_failed', message);
    case 'advance_deducted':
      return new InvoicingError('advance_deducted', message);
    case 'advance_credit_held':
      return new InvoicingError('advance_credit_held', message);
    case 'final_needs_advance':
      return new InvoicingError('final_needs_advance_invoice', message);
    default:
      return error;
  }
}

export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw translateInvoicingDbError(error);
  }
}

/** A list of ids as a uuid[] parameter. */
export const uuidArray = (ids: readonly string[]) => sql`${sql.val([...ids])}::uuid[]`;

export const iso = (value: Date | string | null): string | null => (value === null ? null : value instanceof Date ? value.toISOString() : value);
export const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

export interface DocumentRow {
  id: string;
  type: DocumentRecord['type'];
  status: DocumentRecord['status'];
  number: string | null;
  origin: DocumentRecord['origin'];
  kind: DocumentRecord['kind'];
  expected_supply: DocumentRecord['expectedSupply'];
  advance_invoice_ids: string[];
  advance_deductions: unknown;
  buyer_address: string | null;
  contact_id: string | null;
  contact_person_id: string | null;
  buyer_reference: string | null;
  issue_date: string;
  service_date_from: string;
  service_date_to: string;
  due_date: string | null;
  valid_until: string | null;
  currency: string;
  language: 'de-AT' | 'en';
  price_mode: 'net' | 'gross';
  header_text: string | null;
  footer_text: string | null;
  payment_terms: string | null;
  net_total: number;
  tax_total: number;
  gross_total: number;
  totals: DocumentTotals;
  discount_bp: number | null;
  discount_amount: number | null;
  discount_net: number;
  scan_to_pay: boolean | null;
  layout_ref: string | null;
  organization_snapshot: DocumentRecord['organizationSnapshot'];
  contact_snapshot: DocumentRecord['contactSnapshot'];
  tax_profile_snapshot: DocumentRecord['taxProfileSnapshot'];
  legal_notes: DocumentRecord['legalNotes'];
  rendering: DocumentRecord['rendering'];
  acknowledged_warnings: DocumentRecord['acknowledgedWarnings'];
  rendered_pdf_file_id: string | null;
  content_hash: string | null;
  issued_at: Date | null;
  issued_by_actor_type: string | null;
  issued_by_actor_id: string | null;
  created_at: Date;
  created_by_actor_type: string;
  created_by_actor_id: string;
  paid_amount?: number;
  revision?: number | null;
  title?: string | null;
}

export interface LineRow {
  position: number;
  /** A line stored before ADR-0054 has no name: `description` holds its one text. */
  name: string | null;
  description: string | null;
  description_rich: RichText | null;
  quantity_milli: number;
  unit: DocumentLineRecord['unit'];
  unit_name: string | null;
  unit_price: number;
  discount_bp: number | null;
  discount_amount: number | null;
  account_id: string;
  tax_code: string;
  tax_rate_bp: number;
  unit_price_net: number;
  discount_net: number;
  net: number;
  tax: number;
  gross: number;
  item_id: string | null;
  document_discount_net: number;
}

export interface PaymentRow {
  id: string;
  document_id: string;
  journal_entry_id: string;
  payment_date: string;
  amount: number;
  role: 'bank' | 'cash';
  bank_account_id: string | null;
  state: DocumentPayment['state'];
  allocation: DocumentPayment['allocation'];
  created_at: Date;
}

export interface SequenceRow {
  id: string;
  scope: IssuableType;
  pattern: string;
  next_value: number;
  reset: 'never' | 'yearly';
  last_year: number | null;
}

export const toSequence = (row: SequenceRow): NumberSequence => ({ id: row.id, scope: row.scope, pattern: row.pattern, nextValue: row.next_value, reset: row.reset, lastYear: row.last_year });

/** The stored list of a regular invoice's deductions: `[{advanceInvoiceId, amount?}]`. */
function parseAdvanceDeductions(value: unknown): DocumentRecord['advanceDeductions'] {
  if (!Array.isArray(value)) return [];
  return value.map((entry: { advanceInvoiceId: string; amount?: number | string | null }) => ({
    advanceInvoiceId: entry.advanceInvoiceId,
    ...(entry.amount !== undefined && entry.amount !== null && { amount: Number(entry.amount) }),
  }));
}

export function toRecord(row: DocumentRow): DocumentRecord {
  return {
    revision: row.revision ?? 0,
    id: row.id,
    type: row.type,
    status: row.status,
    number: row.number,
    origin: row.origin,
    kind: row.kind,
    expectedSupply: row.expected_supply,
    advanceInvoiceIds: row.advance_invoice_ids,
    advanceDeductions: parseAdvanceDeductions(row.advance_deductions),
    settledBy: null,
    deductions: [],
    deductedBy: [],
    buyerAddress: row.buyer_address,
    contactId: row.contact_id,
    contactPersonId: row.contact_person_id,
    buyerReference: row.buyer_reference,
    issueDate: row.issue_date,
    serviceFrom: row.service_date_from,
    serviceTo: row.service_date_to,
    dueDate: row.due_date,
    validUntil: row.valid_until,
    currency: row.currency.trim(),
    language: row.language,
    priceMode: row.price_mode,
    headerText: row.header_text,
    footerText: row.footer_text,
    paymentTerms: row.payment_terms,
    title: row.title ?? null,
    netTotal: row.net_total,
    taxTotal: row.tax_total,
    grossTotal: row.gross_total,
    totals: row.totals,
    discountBp: row.discount_bp,
    discountAmount: row.discount_amount,
    discountNet: row.discount_net,
    scanToPay: row.scan_to_pay,
    layoutRef: row.layout_ref,
    organizationSnapshot: row.organization_snapshot,
    contactSnapshot: row.contact_snapshot,
    taxProfileSnapshot: row.tax_profile_snapshot,
    legalNotes: row.legal_notes,
    rendering: row.rendering,
    acknowledgedWarnings: row.acknowledged_warnings,
    renderedPdfFileId: row.rendered_pdf_file_id,
    contentHash: row.content_hash === null ? null : row.content_hash.trim(),
    issuedAt: iso(row.issued_at),
    issuedBy: row.issued_by_actor_type === null || row.issued_by_actor_id === null ? null : { type: row.issued_by_actor_type, id: row.issued_by_actor_id },
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  };
}

/** A legacy line (no name) is read out split at its first line break and keeps its text for the renderer and the e-invoice; any other as stored. */
function lineTexts(row: LineRow): Pick<DocumentLineRecord, 'name' | 'description' | 'legacyText'> {
  if (row.name === null) {
    const text = row.description ?? '';
    return { ...splitLegacyText(text), legacyText: text };
  }
  return { name: row.name, description: row.description_rich };
}

export const toLine = (row: LineRow): DocumentLineRecord => ({
  position: row.position,
  ...lineTexts(row),
  quantityMilli: row.quantity_milli,
  unit: row.unit,
  unitName: row.unit_name,
  unitPrice: row.unit_price,
  discountBp: row.discount_bp,
  discountAmount: row.discount_amount,
  accountId: row.account_id,
  taxCodeKey: row.tax_code,
  rateBp: row.tax_rate_bp,
  unitPriceNet: row.unit_price_net,
  discountNet: row.discount_net,
  documentDiscountNet: row.document_discount_net,
  net: row.net,
  tax: row.tax,
  gross: row.gross,
  itemId: row.item_id,
});

export const toPayment = (row: PaymentRow): DocumentPayment => ({
  id: row.id,
  documentId: row.document_id,
  journalEntryId: row.journal_entry_id,
  paymentDate: row.payment_date,
  amount: row.amount,
  role: row.role,
  bankAccountId: row.bank_account_id,
  state: row.state,
  allocation: row.allocation,
  createdAt: row.created_at.toISOString(),
});

export interface PolicyRow {
  policy: InvoicePolicy;
  previous_policy: InvoicePolicy;
  changed_at: Date;
  changed_by_actor_type: string;
  changed_by_actor_id: string;
}

export const toPolicyChange = (row: PolicyRow): PolicyChange => ({
  policy: row.policy,
  previousPolicy: row.previous_policy,
  changedAt: row.changed_at.toISOString(),
  changedBy: { type: row.changed_by_actor_type, id: row.changed_by_actor_id },
});

export interface RevisionRow {
  revision: number;
  number: string;
  issue_date: string;
  gross_total: number;
  rendered_pdf_file_id: string;
  structured_file_id: string | null;
  content_hash: string;
  issued_at: Date;
  issued_by_actor_type: string;
  issued_by_actor_id: string;
  superseded_at: Date | null;
  superseded_by_actor_type: string | null;
  superseded_by_actor_id: string | null;
  superseded_by_revision: number | null;
  supersede_reason: string | null;
  supersede_policy: InvoicePolicy | null;
  left_marie: boolean | null;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
}

export interface EpisodeRow {
  id: string;
  document_id: string;
  revision: number;
  reopened_at: Date;
  reopened_by_actor_type: string;
  reopened_by_actor_id: string;
  reason: string | null;
  policy: InvoicePolicy;
  left_marie: boolean;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
  state: 'open' | 'cancelled' | 'reissued';
  closed_at: Date | null;
  closed_by_actor_type: string | null;
  closed_by_actor_id: string | null;
}

export const toEpisode = (row: EpisodeRow): ReopenEpisode => ({
  id: row.id,
  documentId: row.document_id,
  revision: row.revision,
  reopenedAt: row.reopened_at.toISOString(),
  reopenedBy: { type: row.reopened_by_actor_type, id: row.reopened_by_actor_id },
  reason: row.reason,
  policy: row.policy,
  leftMarie: row.left_marie && row.left_marie_at !== null ? ({ at: row.left_marie_at.toISOString(), kind: row.left_marie_kind as string } satisfies LeftMarie) : null,
  state: row.state,
  closedAt: iso(row.closed_at),
  closedBy: row.closed_by_actor_type === null || row.closed_by_actor_id === null ? null : { type: row.closed_by_actor_type, id: row.closed_by_actor_id },
});

export interface DeliveryRow {
  id: string;
  document_id: string;
  revision: number;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string;
  body: string;
  attachment_file_id: string;
  message_id: string;
  sent_at: Date;
  sent_by_actor_type: string;
  sent_by_actor_id: string;
}

export const toDelivery = (row: DeliveryRow): DocumentDeliveryRecord => ({
  id: row.id,
  documentId: row.document_id,
  revision: row.revision,
  to: row.to_addresses,
  cc: row.cc_addresses,
  subject: row.subject,
  body: row.body,
  attachmentFileId: row.attachment_file_id,
  messageId: row.message_id,
  sentAt: row.sent_at.toISOString(),
  sentBy: { type: row.sent_by_actor_type, id: row.sent_by_actor_id },
});

/** The actor with the person's name, when it is known. */
export const named = (actor: ActorRef, names: ReadonlyMap<string, string>): ActorRef => {
  const name = names.get(`${actor.type}:${actor.id}`);
  return name === undefined ? actor : { ...actor, name };
};
