/**
 * The company data of the old system as a proposal for the company profile ("Meine Firma"). Pure: the record of the undocumented endpoint
 * `/SevClient` goes in (the answer `{ total, objects: [ one object ] }` or the object itself), a proposal and the list of what was not
 * taken come out. Nothing is validated or decided here: an identifier is text, and what the old system calls a tax treatment or a country
 * is left to the person.
 *
 * The endpoint is undocumented and the field names were read from one account only (docs/spikes/0035-import-fetch-notes.md, "Company
 * data"). A field that is missing, empty, too long or of another shape is not taken and says so with a code; a code never carries a value.
 * A record of another shape gives an empty proposal and one code. It never throws.
 */

/** The fields of the company profile (`organization_profile.set`) the proposal can fill. */
export const COMPANY_PROPOSAL_FIELDS = [
  'legalName',
  'addressLine1',
  'postalCode',
  'city',
  'vatId',
  'taxNumber',
  'email',
  'phone',
  'web',
  'iban',
  'bic',
  'companyRegisterNumber',
  'defaultPaymentDays',
  'invoiceFooterText',
] as const;
export type CompanyProposalField = (typeof COMPANY_PROPOSAL_FIELDS)[number];

/** Taken values: text for every field but `defaultPaymentDays`, which is a whole number of days. */
export type CompanyProposal = { [K in CompanyProposalField]?: K extends 'defaultPaymentDays' ? number : string };

export type CompanyNotTakenCode =
  /** The country is an id reference of a table the export does not have; it is never guessed from the postal code. */
  | 'country_reference_unresolved'
  /** The VAT scheme is a tax treatment: a person sets it in the tax profile. */
  | 'tax_treatment_not_taken'
  /** A field MARIE's company profile does not take over from the old system by rule (the account holder, the second address line). */
  | 'not_taken_by_rule'
  | 'not_in_old_record'
  | 'value_too_long'
  | 'wrong_shape'
  | 'not_a_number'
  | 'not_plain_text'
  /** The answer is not one record: `record_missing` (none), `record_ambiguous` (several), `record_unreadable` (not an object). */
  | 'record_missing'
  | 'record_ambiguous'
  | 'record_unreadable';

export interface CompanyNotTaken {
  /** A field of the company profile, `smallSettlement` (the old flag), or `record`. Never a value. */
  readonly field: string;
  readonly code: CompanyNotTakenCode;
}

export interface CompanyProposalResult {
  readonly proposal: CompanyProposal;
  notTaken: CompanyNotTaken[];
}

/** The file of the export that holds the record (written by the fetch of `/SevClient`). */
export const COMPANY_RECORD_FILE = 'undocumented_SevClient.json';

/** The longest text a field of the company profile takes (as in `profileFieldsInput`). */
const TEXT_FIELDS: ReadonlyArray<readonly [old: string, field: CompanyProposalField, max: number]> = [
  ['name', 'legalName', 200],
  ['addressStreet', 'addressLine1', 200],
  ['addressZip', 'postalCode', 20],
  ['addressCity', 'city', 100],
  ['vatNumber', 'vatId', 30],
  ['taxNumber', 'taxNumber', 30],
  ['contactEmail', 'email', 200],
  ['contactPhone', 'phone', 50],
  ['website', 'web', 200],
  ['companyRegister', 'companyRegisterNumber', 50],
];
const FOOTER_MAX = 500;
const IBAN_RANGE = [15, 34] as const;
const BIC_RANGE = [8, 11] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

type Read = { readonly kind: 'absent' } | { readonly kind: 'wrong' } | { readonly kind: 'text'; readonly text: string };

/** The trimmed text of a field: a string, or nothing when it is null, empty or missing. Anything else (a number, an object) is the wrong shape. */
function readText(record: Record<string, unknown>, key: string): Read {
  const value = record[key];
  if (value === undefined || value === null) return { kind: 'absent' };
  if (typeof value !== 'string') return { kind: 'wrong' };
  const text = value.trim();
  return text === '' ? { kind: 'absent' } : { kind: 'text', text };
}

/** The one record of the answer, or the code why there is none. */
function theRecord(answer: unknown): { readonly record: Record<string, unknown> } | { readonly code: CompanyNotTakenCode } {
  if (Array.isArray(answer)) return answer.length === 1 && isObject(answer[0]) ? { record: answer[0] } : { code: answer.length === 0 ? 'record_missing' : answer.length > 1 ? 'record_ambiguous' : 'record_unreadable' };
  if (!isObject(answer)) return { code: 'record_unreadable' };
  const objects = answer['objects'];
  if (objects === undefined || objects === null) return { code: 'record_missing' };
  if (Array.isArray(objects)) {
    if (objects.length === 0) return { code: 'record_missing' };
    if (objects.length > 1) return { code: 'record_ambiguous' };
    return isObject(objects[0]) ? { record: objects[0] } : { code: 'record_unreadable' };
  }
  return isObject(objects) ? { record: objects } : { code: 'record_unreadable' };
}

/**
 * The proposal for the company profile from the answer of `/SevClient`. `notTaken` says, per field and with a code, why a field of the
 * old record is not in the proposal; the country and the small-business flag are always listed, because a person has to set them.
 */
export function companyProposal(sevClient: unknown): CompanyProposalResult {
  const found = theRecord(sevClient);
  if ('code' in found) return { proposal: {}, notTaken: [{ field: 'record', code: found.code }] };
  const { record } = found;
  const proposal: CompanyProposal = {};
  const notTaken: CompanyNotTaken[] = [];
  const skip = (field: string, code: CompanyNotTakenCode): void => void notTaken.push({ field, code });

  for (const [old, field, max] of TEXT_FIELDS) {
    const read = readText(record, old);
    if (read.kind === 'absent') skip(field, 'not_in_old_record');
    else if (read.kind === 'wrong' || CONTROL.test(read.text)) skip(field, 'wrong_shape');
    else if (read.text.length > max) skip(field, 'value_too_long');
    else (proposal as Record<string, string>)[field] = read.text;
  }

  const bank = (old: string, field: 'iban' | 'bic', range: readonly [number, number], clean: (text: string) => string): void => {
    const read = readText(record, old);
    if (read.kind === 'absent') return skip(field, 'not_in_old_record');
    if (read.kind === 'wrong') return skip(field, 'wrong_shape');
    const text = clean(read.text);
    if (CONTROL.test(text) || text.length < range[0]) return skip(field, 'wrong_shape');
    if (text.length > range[1]) return skip(field, 'value_too_long');
    proposal[field] = text;
  };
  bank('bankIban', 'iban', IBAN_RANGE, (text) => text.replace(/\s+/gu, ''));
  bank('bankBic', 'bic', BIC_RANGE, (text) => text);

  const days = record['invoiceTimeToPay'];
  if (days === undefined || days === null || (typeof days === 'string' && days.trim() === '')) skip('defaultPaymentDays', 'not_in_old_record');
  else {
    const whole = typeof days === 'number' ? (Number.isInteger(days) ? days : Number.NaN) : typeof days === 'string' && /^\d{1,4}$/u.test(days.trim()) ? Number(days.trim()) : Number.NaN;
    if (Number.isNaN(whole) || whole < 0 || whole > 365) skip('defaultPaymentDays', 'not_a_number');
    else proposal.defaultPaymentDays = whole;
  }

  const footer = readText(record, 'printPdfFooter');
  if (footer.kind === 'absent') skip('invoiceFooterText', 'not_in_old_record');
  else if (footer.kind === 'wrong') skip('invoiceFooterText', 'wrong_shape');
  else if (/[<>]|&[#A-Za-z0-9]{1,12};/u.test(footer.text) || CONTROL.test(footer.text)) skip('invoiceFooterText', 'not_plain_text');
  else if (footer.text.length > FOOTER_MAX) skip('invoiceFooterText', 'value_too_long');
  else proposal.invoiceFooterText = footer.text;

  // by rule, whatever the record holds
  skip('country', 'country_reference_unresolved');
  skip('smallSettlement', 'tax_treatment_not_taken');
  for (const [old, field] of [['bankAccountHolder', 'bankAccountHolder'], ['addressLine2', 'addressLine2']] as const) {
    if (readText(record, old).kind !== 'absent') skip(field, 'not_taken_by_rule');
  }
  return { proposal, notTaken };
}
