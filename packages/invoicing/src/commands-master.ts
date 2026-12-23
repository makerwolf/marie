/**
 * Master data commands: the organization's own data as printed on invoices, contacts, and the number sequences.
 *
 * Scopes: `invoices:read` / `invoices:write` for the profile, `contacts:read` / `contacts:write` for contacts,
 * `invoices:issue` for changing a number sequence (it decides what legal numbers look like).
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FILE_STORE, FileError, base64Length, decodeBase64, sanitizeFileName, sha256Hex, sniffMimeType } from '@marie/files';
import { MAX_FONT_FILE_BYTES } from '@marie/einvoice';
import { LEDGER_STORE, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { storedFileOf } from './engine.js';
import { InvoicingError } from './errors.js';
import { requireLayoutRef } from './layout-choice.js';
import { LOGO_TYPES, MAX_LETTER_PAPER_BYTES, MAX_LOGO_BYTES, checkImageDimensions, checkImagePixels, jpegFrame, type ImagePurpose } from './logo-image.js';
import { formatNumber, parsePattern } from './numbering.js';
import {
  CONTACT_STORE,
  DOCUMENT_STORE,
  ORGANIZATION_PROFILE_STORE,
  type ContactFields,
  type ContactPersonRecord,
  type ContactRecord,
  type IssuableType,
  type NumberSequence,
} from './repository.js';
import { contactFieldsInput, contactOutput, contactPersonFieldsInput, contactPersonOutput, hintOutput, id, profileFieldsInput, profileOutput } from './schemas.js';

export { readLogo } from './engine.js';

export type Hint = z.output<typeof hintOutput>;

export { MAX_LETTER_PAPER_BYTES, MAX_LETTER_PAPER_PIXELS, MAX_LOGO_BYTES, LOGO_TYPES, checkImageDimensions, checkImagePixels, checkLogoPixels, imagePixelSize } from './logo-image.js';

/**
 * A file that may become a logo: one that `organization_logo.store` marked as a logo of this organization (a receipt's image is not one,
 * although it may be the same bytes), a PNG or JPEG, within the size limit. The profile and the layouts share this check.
 */
export async function requireLogoFile(context: HandlerContext, fileId: string | null, field = 'logoFileId', purpose: ImagePurpose = 'logo'): Promise<void> {
  if (fileId === null) return;
  const what = purpose === 'letter_paper' ? 'letter paper' : 'logo';
  const limit = purpose === 'letter_paper' ? MAX_LETTER_PAPER_BYTES : MAX_LOGO_BYTES;
  const logo = await context.tx.get(ORGANIZATION_PROFILE_STORE).logoFile(fileId);
  if (logo === undefined) throw new InvoicingError('file_not_found', `${field} is not a stored logo of this organization. Store the image with organization_logo.store first.`);
  if (!LOGO_TYPES.has(logo.mimeType)) throw new InvoicingError('unsupported_logo', `The ${what} (${field}) must be a PNG or JPEG image.`);
  if (logo.size > limit) throw new InvoicingError('unsupported_logo', `The ${what} is ${logo.size} bytes; the limit is ${limit} bytes (${limit / 1024 / 1024} MB).`);
  // The size of the picture too, from its header (nothing is inflated here): a letter paper that is stored as a file may be larger than a logo may be, and such
  // a file chosen as a logo or a further image would refuse every render. Whether the data inflates is checked where the image is drawn.
  const image = await storedFileOf(context, fileId);
  if (image !== undefined) checkImageDimensions(image.bytes, logo.mimeType, purpose);
}

/** The type of a logo, decided from its bytes: PNG or JPEG only, and no JPEG in CMYK (browsers and PDF viewers disagree on its colours). */
export function checkLogoBytes(bytes: Uint8Array, purpose: ImagePurpose = 'logo'): 'image/png' | 'image/jpeg' {
  const paper = purpose === 'letter_paper';
  const what = paper ? 'letter paper' : 'logo';
  const limit = paper ? MAX_LETTER_PAPER_BYTES : MAX_LOGO_BYTES;
  if (bytes.length === 0) throw new FileError('empty_file', 'The file is empty.');
  if (bytes.length > limit) throw new FileError('file_too_large', `The ${what} is ${bytes.length} bytes; the limit is ${limit} bytes (${limit / 1024 / 1024} MB).`);
  const mime = sniffMimeType(bytes);
  if (mime !== 'image/png' && mime !== 'image/jpeg') throw new FileError('unsupported_file_type', `A ${what} must be a PNG or JPEG image; the content of this file is neither (a PDF letter paper is not supported).`);
  if (mime === 'image/jpeg') {
    const components = jpegFrame(bytes)?.components;
    if (components !== 1 && components !== 3) {
      throw new InvoicingError('unsupported_logo', 'This JPEG cannot be used as a logo (CMYK or damaged). Save it as an RGB or grayscale JPEG or as a PNG.');
    }
  }
  checkImagePixels(bytes, mime, purpose);
  return mime;
}

/**
 * The type of a font file, from its first bytes: TrueType or OpenType with outlines (`font/ttf`, `font/otf`). Only the container is told here; whether the font can be
 * used (static, embeddable, has the characters) is read by `font.create`, which names the style that fails.
 */
export function checkFontBytes(bytes: Uint8Array): 'font/ttf' | 'font/otf' {
  if (bytes.length === 0) throw new FileError('empty_file', 'The file is empty.');
  if (bytes.length > MAX_FONT_FILE_BYTES) throw new FileError('file_too_large', `The font file is ${bytes.length} bytes; the limit is ${MAX_FONT_FILE_BYTES} bytes (${MAX_FONT_FILE_BYTES / 1024 / 1024} MB).`);
  const tag = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  if (tag === 'OTTO') return 'font/otf';
  if (tag === 'true' || tag === 'ttcf' || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return 'font/ttf';
  throw new FileError('unsupported_file_type', 'A font must be a TrueType or OpenType file (.ttf or .otf); the content of this file is neither.');
}

/**
 * Writes the checked bytes of an image or font as a stored file of the organization (`organization_logo.store` and `layout.import` do it) and returns the file id.
 * The caller has checked the bytes (`checkLogoBytes`, `checkFontBytes`); the mime type is the one that check returned.
 */
export async function storeLogoFile(context: HandlerContext, countries: CountryRegistry, bytes: Uint8Array, mimeType: string, fileName: string): Promise<string> {
  const organization = await organizationOf(context);
  const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
  return context.tx.get(ORGANIZATION_PROFILE_STORE).registerLogoFile({
    sha256: blob.sha256,
    size: blob.size,
    mimeType,
    originalName: sanitizeFileName(fileName),
    storageKey: blob.storageKey,
    retainUntil: countries.get(organization.country).retention.retainUntil('issued_invoice', context.now.toISOString().slice(0, 10)),
  });
}

/** Syntax hints for the identifiers of a contact or of the organization. Never a refusal. */
export async function identifierHints(context: HandlerContext, countries: CountryRegistry, entries: ReadonlyArray<{ path: string; kind: 'vat_id' | 'tax_number'; value: string | null; country: string | null }>): Promise<Hint[]> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const hints: Hint[] = [];
  for (const entry of entries) {
    if (entry.value === null || entry.value.trim() === '') continue;
    const check = module.identifiers.validate(entry.kind, entry.value, entry.country ?? organization.country);
    if (!check.valid) hints.push({ path: entry.path, message: { ...(check.message ?? { en: 'The identifier does not look right.' }) }, verified: check.formatVerified });
  }
  return hints;
}

export async function normalizedVatId(context: HandlerContext, countries: CountryRegistry, value: string | null, countryCode: string | null): Promise<string | null> {
  if (value === null) return null;
  const organization = await organizationOf(context);
  const check = countries.get(organization.country).identifiers.validate('vat_id', value, countryCode ?? organization.country);
  return check.valid && check.normalized !== undefined ? check.normalized : value.trim();
}

/** The address for e-invoices and its scheme as stored: an address without scheme is an e-mail address, a scheme without address is refused (ADR-0071). */
function eInvoiceAddressOf(input: z.output<typeof contactFieldsInput>): Pick<ContactFields, 'eInvoiceAddress' | 'eInvoiceAddressScheme'> {
  const { eInvoiceAddress: address, eInvoiceAddressScheme: scheme } = input;
  if (address === null) {
    if (scheme !== null) throw new InvoicingError('e_invoice_address_invalid', 'A scheme without an address for e-invoices: give eInvoiceAddress too, or leave the scheme out.');
    return { eInvoiceAddress: null, eInvoiceAddressScheme: null };
  }
  if ((scheme ?? 'EM') === 'EM' && !z.email().safeParse(address).success) {
    throw new InvoicingError('e_invoice_address_invalid', 'The address for e-invoices is not an e-mail address. Correct it, or choose the scheme it belongs to.');
  }
  return { eInvoiceAddress: address, eInvoiceAddressScheme: scheme ?? 'EM' };
}

export const contactFields = (input: z.output<typeof contactFieldsInput>): ContactFields => ({ ...input, ...eInvoiceAddressOf(input), isBusiness: input.isBusiness ?? input.kind === 'company' });

/** What `contact.create` does, for the commands that make contacts the same way (`contact.import`): the VAT ID is normalised if the module knows it, the hints say what looks wrong. */
export async function createContactRecord(context: HandlerContext, countries: CountryRegistry, input: z.output<typeof contactFieldsInput>): Promise<{ contact: ContactRecord; hints: Hint[] }> {
  await requireLayoutRef(context, input.defaultLayoutRef);
  const vatId = await normalizedVatId(context, countries, input.vatId, input.country);
  const contact = await context.tx.get(CONTACT_STORE).create(contactFields({ ...input, vatId }));
  const hints = await identifierHints(context, countries, [{ path: 'vatId', kind: 'vat_id', value: vatId, country: input.country }]);
  return { contact, hints };
}

const sequenceOutput = z.object({
  id,
  scope: z.enum(['estimate', 'invoice', 'cancellation']),
  pattern: z.string(),
  nextValue: z.int(),
  reset: z.enum(['never', 'yearly']),
  lastYear: z.int().nullable(),
  /** What the next number of this series would look like (for an issue date today). */
  example: z.string().nullable(),
});

export const DEFAULT_SEQUENCES: Readonly<Record<IssuableType, { pattern: string; reset: 'never' | 'yearly' }>> = {
  estimate: { pattern: 'AN-{YYYY}-{seq:4}', reset: 'yearly' },
  invoice: { pattern: '{YYYY}-{seq:4}', reset: 'yearly' },
  cancellation: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly' },
};

async function sequenceView(context: HandlerContext, sequence: NumberSequence): Promise<z.output<typeof sequenceOutput>> {
  const peeked = await context.tx.get(DOCUMENT_STORE).peekNumber(sequence.scope, context.now.toISOString().slice(0, 10));
  return sequenceOutput.parse({ ...sequence, example: peeked?.number ?? null });
}

/** The reasons `parsePattern` gives, in both languages (the screens show the one of the person's language). */
function localizedPatternProblem(message: string): Record<string, string> {
  const longer = /longer than (\d+) characters/u.exec(message);
  if (/may only contain/u.test(message)) return { 'de-AT': 'Ein Muster darf zwischen Klammern nur {YYYY}, {YY} und {seq:N} enthalten.', en: message };
  if (/exactly one counter/u.test(message)) return { 'de-AT': 'Ein Muster braucht genau einen Zähler wie {seq:4}.', en: message };
  if (/restarts every year/u.test(message)) return { 'de-AT': 'Ein Muster mit jährlichem Neubeginn muss {YYYY} oder {YY} enthalten, sonst würden Nummern doppelt vergeben.', en: message };
  if (longer !== null) return { 'de-AT': `Eine Nummer wäre länger als ${longer[1]} Zeichen.`, en: message };
  if (/characters a number may not contain/u.test(message)) return { 'de-AT': 'Das Muster druckt Zeichen, die eine Nummer nicht enthalten darf.', en: message };
  return { 'de-AT': message, en: message };
}

/** An IBAN without spaces, upper case; its shape and ISO 7064 mod-97 checksum are checked. */
export function checkedIban(value: string): string | undefined {
  const iban = value.replace(/\s+/gu, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u.test(iban)) return undefined;
  let remainder = 0;
  for (const char of `${iban.slice(4)}${iban.slice(0, 4)}`) {
    const digits = /\d/u.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1 ? iban : undefined;
}

/**
 * The bank details printed on every invoice and put into its payment code: the IBAN with its check digits, the BIC by its shape
 * (ISO 9362: 8 or 11 characters, a country at places 5 and 6). They are stored as typed, spaces of the IBAN included.
 */
function requireBankDetails(iban: string | null, bic: string | null): void {
  if (iban !== null && iban.trim() !== '' && checkedIban(iban) === undefined) {
    throw new InvoicingError('iban_invalid', 'The IBAN of the organization is not valid (shape or check digits). Enter it as the bank prints it.');
  }
  if (bic !== null && bic.trim() !== '' && !/^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/u.test(bic.trim().toUpperCase())) {
    throw new InvoicingError('bic_invalid', 'The BIC of the organization is not valid: 8 or 11 letters and digits, with the country at places 5 and 6. It may be left out.');
  }
}

/** What the audit log keeps of a profile: the private IBANs as a count, never as text (ADR-0040). */
const withoutPrivateIbans = <T extends { privateIbans: readonly string[] }>(value: T): Omit<T, 'privateIbans'> & { privateIbans: string } => ({ ...value, privateIbans: `(${value.privateIbans.length} not logged)` });

/** The private IBANs as stored: checked, without spaces, each once. */
function normalizedPrivateIbans(raw: readonly string[]): string[] {
  const result: string[] = [];
  for (const entry of raw) {
    const iban = checkedIban(entry);
    if (iban === undefined) throw new InvoicingError('private_iban_invalid', 'A private IBAN is not valid (shape or check digits). Enter it as the bank prints it.');
    if (!result.includes(iban)) result.push(iban);
  }
  return result;
}

/** The profile fields that `organization_profile.set` can change and a person can read as a value; the private IBANs are counted, never shown (ADR-0040). */
const PREVIEW_FIELDS = [
  'legalName', 'addressLine1', 'addressLine2', 'postalCode', 'city', 'country', 'vatId', 'taxNumber', 'email', 'phone', 'web', 'bankAccountHolder', 'iban', 'bic',
  'companyRegisterNumber', 'invoiceFooterText', 'defaultPaymentDays', 'defaultIncomeAccountId', 'logoFileId', 'scanToPay', 'invoiceContactName',
] as const;

/** A person needs a name or a department. */
function requireNamed(fields: { readonly name: string | null; readonly department: string | null }): void {
  if (fields.name === null && fields.department === null) throw new InvoicingError('contact_person_unnamed', 'A contact person needs a name or a department.');
}

/** A person of another organization is not in this organization's store: it is unknown here. */
async function requirePerson(context: HandlerContext, personId: string): Promise<ContactPersonRecord> {
  const person = await context.tx.get(CONTACT_STORE).getPerson(personId);
  if (person === undefined) throw new InvoicingError('contact_person_not_found', `No contact person ${personId}.`);
  return person;
}

/** The fields of a person that hold a value, or differ from the stored ones: names only, for the audit log. */
const PERSON_FIELDS = ['name', 'department', 'function', 'email', 'phone', 'forInvoices', 'forEstimates', 'notes'] as const;

/** What the audit log keeps of a contact person: ids and the names of fields, never names, addresses or telephone numbers (ADR-0071). */
const personIds = (output: { person: { id: string; contactId: string }; changedFields?: readonly string[] }) => ({
  id: output.person.id,
  contactId: output.person.contactId,
  ...(output.changedFields !== undefined && { changedFields: output.changedFields }),
});

function registerContactPersonCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'contact_person.create',
      description:
        'Add a contact person to a contact: a name or a department (at least one), a function, an e-mail address, a telephone number, whether it is used by default for invoices and for estimates, a note. ' +
        'A person is no contact of its own; contact_person_unnamed without name and department.',
      input: contactPersonFieldsInput.extend({ contactId: id }),
      output: z.object({ person: contactPersonOutput }),
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact_person.archive',
      auditInput: (input) => ({ contactId: input.contactId, fields: PERSON_FIELDS.filter((field) => input[field] !== null && input[field] !== false) }),
      auditOutput: personIds,
      handler: async ({ contactId, ...fields }, context) => {
        const repo = context.tx.get(CONTACT_STORE);
        if ((await repo.get(contactId)) === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
        requireNamed(fields);
        return { person: contactPersonOutput.parse(await repo.createPerson(contactId, fields)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact_person.update',
      description: 'Change a contact person. Give the whole entry as it should be (as contact_person.create, without contactId: a person stays with its contact).',
      input: contactPersonFieldsInput.extend({ id }),
      output: z.object({ person: contactPersonOutput, changedFields: z.array(z.string()) }),
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact_person.update',
      auditInput: (input) => ({ id: input.id }),
      auditOutput: personIds,
      handler: async ({ id: personId, ...fields }, context) => {
        const before = await requirePerson(context, personId);
        requireNamed(fields);
        const person = await context.tx.get(CONTACT_STORE).updatePerson(personId, fields);
        return { person: contactPersonOutput.parse(person), changedFields: PERSON_FIELDS.filter((field) => before[field] !== person[field]) };
      },
    }),
  );

  for (const [name, archived, inverse, description] of [
    ['contact_person.archive', true, 'contact_person.restore', 'Archive a contact person: it is no longer offered and no longer found by the search of the contacts.'],
    ['contact_person.restore', false, 'contact_person.archive', 'Bring an archived contact person back.'],
  ] as const) {
    registry.register(
      defineCommand({
        name,
        description,
        input: z.object({ id }),
        output: z.object({ person: contactPersonOutput }),
        scope: 'contacts:write',
        risk: 'draft',
        inverse,
        auditOutput: personIds,
        handler: async (input, context) => {
          await requirePerson(context, input.id);
          return { person: contactPersonOutput.parse(await context.tx.get(CONTACT_STORE).setPersonArchived(input.id, archived)) };
        },
      }),
    );
  }

  registry.register(
    defineCommand({
      name: 'contact_person.delete',
      description: 'Delete a contact person for good. Refused with contact_person_in_use when a draft or an issued document names the person: archive it instead.',
      input: z.object({ id }),
      output: z.object({ id, contactId: id }),
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact_person.create',
      handler: async (input, context) => {
        const person = await requirePerson(context, input.id);
        if (await context.tx.get(DOCUMENT_STORE).contactPersonInUse(person.id)) throw new InvoicingError('contact_person_in_use', 'A document names this contact person, so it cannot be deleted. Archive it instead.');
        await context.tx.get(CONTACT_STORE).deletePerson(person.id);
        return { id: person.id, contactId: person.contactId };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact_person.list',
      description: 'The contact persons of one contact, by name or department. Archived ones are left out unless asked for.',
      input: z.object({ contactId: id, includeArchived: z.boolean().default(false) }),
      output: z.object({ persons: z.array(contactPersonOutput) }),
      scope: 'contacts:read',
      risk: 'read',
      handler: async (input, context) => {
        const repo = context.tx.get(CONTACT_STORE);
        if ((await repo.get(input.contactId)) === undefined) throw new InvoicingError('contact_not_found', `No contact ${input.contactId}.`);
        return { persons: (await repo.persons(input.contactId, input.includeArchived)).map((person) => contactPersonOutput.parse(person)) };
      },
    }),
  );
}

export function registerMasterDataCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'organization_profile.get',
      description:
        'The organization\'s own data as printed on invoices: legal name, address, VAT ID, tax number, contact data, bank details, ' +
        'footer text. `current` is null until it is set. `missing` lists what an invoice needs and the profile lacks.',
      input: z.object({ includeHistory: z.boolean().default(false) }),
      output: z.object({ current: profileOutput.nullable(), history: z.array(profileOutput), missing: z.array(z.string()) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const repo = context.tx.get(ORGANIZATION_PROFILE_STORE);
        const current = (await repo.current()) ?? null;
        const missing =
          current === null
            ? ['legalName', 'address', 'vatIdOrTaxNumber', 'iban']
            : [
                ...((current.vatId ?? '') === '' && (current.taxNumber ?? '') === '' ? ['vatIdOrTaxNumber'] : []),
                ...((current.iban ?? '') === '' ? ['iban'] : []),
              ];
        return { current: current === null ? null : profileOutput.parse(current), history: input.includeHistory ? (await repo.history()).map((p) => profileOutput.parse(p)) : [], missing };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'organization_logo.store',
      description:
        'Store an image to be used as the company logo: PNG or JPEG (decided from the content), at most 1 MB, no CMYK JPEG. Returns the file id; ' +
        'it becomes the logo of the company with organization_profile.set (logoFileId), the logo of a layout with layout.update (logoFileId) or the image of an image extra of a layout (layout.update `extraImageFileIds`, a seal or a signature as a picture; the limits of a logo); storing it changes no profile and no layout. Printed top left on documents issued afterwards; issued documents keep the logo of their day. ' +
        'With `purpose: "letter_paper"` the image is stored as a letter paper (Briefpapier) for a layout (layout.update `letterPaperFileId` / `letterPaperFollowingFileId`): PNG or JPEG only (no PDF), at most 5 MB and 25 million pixels; ' +
        'it is drawn over the whole page, scaled to the page width, so give it the proportions of A4 (210 x 297 mm). ' +
        'With `purpose: "font"` the file is stored as a font file for font.create: TTF or OTF, at most 5 MB (only the type is checked here; font.create reads the font).',
      input: z.object({
        fileName: z.string().min(1).max(1000),
        contentBase64: z.string().min(1).max(base64Length(MAX_LETTER_PAPER_BYTES)),
        purpose: z.enum(['logo', 'letter_paper', 'font']).default('logo'),
      }),
      output: z.object({ fileId: id }),
      scope: 'invoices:write',
      risk: 'draft',
      // The stored image changes nothing by itself; taking it out of use is a profile version without it.
      inverse: 'organization_profile.set',
      auditInput: (input) => {
        const bytes = Buffer.from(input.contentBase64, 'base64');
        return { fileName: input.fileName, size: bytes.length, sha256: sha256Hex(bytes) };
      },
      handler: async (input, context) => {
        const bytes = decodeBase64(input.contentBase64, input.purpose === 'letter_paper' ? MAX_LETTER_PAPER_BYTES : input.purpose === 'font' ? MAX_FONT_FILE_BYTES : MAX_LOGO_BYTES);
        const mimeType = input.purpose === 'font' ? checkFontBytes(bytes) : checkLogoBytes(bytes, input.purpose);
        const fileId = await storeLogoFile(context, countries, bytes, mimeType, input.fileName);
        return { fileId };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'organization_profile.set',
      description:
        'Set the organization\'s data as printed on invoices. The previous version is kept as history; invoices already issued keep ' +
        'their own snapshot and never change. Give every field you want to keep. An invalid IBAN or BIC is refused (iban_invalid, bic_invalid); other identifier formats are checked as hints (hints in the result).',
      input: profileFieldsInput,
      output: z.object({ profile: profileOutput, hints: z.array(hintOutput) }),
      scope: 'invoices:write',
      // The earlier version stays as history and the command is its own inverse, but what it sets (the IBAN, the VAT id, the address) is
      // printed on every invoice issued from then on, and an issued invoice keeps its snapshot for good. So an agent never runs it
      // without a person's approval, and no grant can exempt it (the owner's decision of 2026-12-04).
      risk: 'irreversible',
      inverse: 'organization_profile.set',
      auditInput: withoutPrivateIbans,
      auditOutput: (output) => ({ ...output, profile: withoutPrivateIbans(output.profile) }),
      handler: async (input, context) => {
        const vatId = await normalizedVatId(context, countries, input.vatId, input.country);
        requireBankDetails(input.iban, input.bic);
        const privateIbans = normalizedPrivateIbans(input.privateIbans);
        if (input.scanToPay && (input.iban === null || input.iban.trim() === '')) {
          throw new InvoicingError('scan_to_pay_needs_iban', 'The payment code "Zahlen mit Code" needs the IBAN of the organization: enter it first, or leave the code off.');
        }
        if (input.defaultIncomeAccountId !== null) {
          const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
          const account = accounts.find((candidate) => candidate.id === input.defaultIncomeAccountId);
          if (account === undefined || account.kind !== 'income') throw new InvoicingError('account_not_found', 'defaultIncomeAccountId must be an income account.');
        }
        await requireLogoFile(context, input.logoFileId);
        const profile = await context.tx.get(ORGANIZATION_PROFILE_STORE).replace({ ...input, vatId, privateIbans });
        const hints = await identifierHints(context, countries, [
          { path: 'vatId', kind: 'vat_id', value: vatId, country: input.country },
          { path: 'taxNumber', kind: 'tax_number', value: input.taxNumber, country: input.country },
        ]);
        return { profile: profileOutput.parse(profile), hints };
      },
      // What a person sees before releasing an agent's request: the fields that would change, old and new. The IBAN and the VAT id are
      // shown (the audit log keeps them too); the private IBANs only as a count of those added and removed.
      preview: async (input, context) => {
        const current = (await context.tx.get(ORGANIZATION_PROFILE_STORE).current()) ?? null;
        const vatId = await normalizedVatId(context, countries, input.vatId, input.country);
        requireBankDetails(input.iban, input.bic);
        const next: Record<string, unknown> = { ...input, vatId };
        const previous: Record<string, unknown> = current === null ? {} : { ...current };
        const changes = PREVIEW_FIELDS.filter((field) => current === null || (previous[field] ?? null) !== (next[field] ?? null)).map((field) => ({
          field,
          from: current === null ? null : (previous[field] ?? null),
          to: next[field] ?? null,
        }));
        const before = [...(current?.privateIbans ?? [])];
        const after = normalizedPrivateIbans(input.privateIbans);
        return {
          wouldChange: {
            first: current === null,
            changes,
            privateIbans: { added: after.filter((iban) => !before.includes(iban)).length, removed: before.filter((iban) => !after.includes(iban)).length },
          },
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.create',
      description: 'Create a contact (a customer, a supplier or both): a company or a person with address, VAT ID, default payment term and language, the layout documents to it are drawn with (defaultLayoutRef: null follows the organization standard; layout_not_found for an unknown or deleted layout), and whether the e-invoice consent is on record.',
      input: contactFieldsInput,
      output: z.object({ contact: contactOutput, hints: z.array(hintOutput) }),
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact.archive',
      handler: async (input, context) => {
        const { contact, hints } = await createContactRecord(context, countries, input);
        return { contact: contactOutput.parse(contact), hints };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.update',
      description: 'Change a contact. Give the whole contact as it should be (as contact.create); documents already issued keep the data they were issued with.',
      input: contactFieldsInput.extend({ id }),
      output: z.object({ contact: contactOutput, hints: z.array(hintOutput) }),
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact.update',
      handler: async ({ id: contactId, ...fields }, context) => {
        const repo = context.tx.get(CONTACT_STORE);
        if ((await repo.get(contactId)) === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
        await requireLayoutRef(context, fields.defaultLayoutRef);
        const vatId = await normalizedVatId(context, countries, fields.vatId, fields.country);
        const contact = await repo.update(contactId, contactFields({ ...fields, vatId }));
        const hints = await identifierHints(context, countries, [{ path: 'vatId', kind: 'vat_id', value: vatId, country: fields.country }]);
        return { contact: contactOutput.parse(contact), hints };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.archive',
      description: 'Archive a contact (or bring it back with archived: false). Contacts are never deleted: documents refer to them.',
      input: z.object({ id, archived: z.boolean().default(true) }),
      output: contactOutput,
      scope: 'contacts:write',
      risk: 'draft',
      inverse: 'contact.archive',
      handler: async (input, context) => contactOutput.parse(await context.tx.get(CONTACT_STORE).setArchived(input.id, input.archived)),
    }),
  );

  registry.register(
    defineCommand({
      name: 'identifier.check',
      description:
        'Read only: does a VAT ID or a tax number have the format the country module knows? A format check only: `formatVerified` says whether the module could check the format against an official source (not yet), and nothing here says that an identifier is valid or assigned.',
      input: z.object({ kind: z.enum(['vat_id', 'tax_number']), value: z.string().max(60), country: z.string().length(2).optional() }),
      output: z.object({ looksRight: z.boolean(), normalized: z.string().nullable(), message: z.record(z.string(), z.string()).nullable(), formatVerified: z.boolean() }),
      scope: 'contacts:read',
      risk: 'read',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const check = countries.get(organization.country).identifiers.validate(input.kind, input.value, input.country ?? organization.country);
        return { looksRight: check.valid, normalized: check.normalized ?? null, message: check.message === undefined ? null : { ...check.message }, formatVerified: check.formatVerified };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.get',
      description: 'One contact, with whether any document uses it and its contact persons that are not archived (`contact_person.list` for the archived ones).',
      input: z.object({ id }),
      output: z.object({ contact: contactOutput, inUse: z.boolean(), persons: z.array(contactPersonOutput) }),
      scope: 'contacts:read',
      risk: 'read',
      handler: async ({ id: contactId }, context) => {
        const contact = await context.tx.get(CONTACT_STORE).get(contactId);
        if (contact === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
        const persons = await context.tx.get(CONTACT_STORE).persons(contactId, false);
        return { contact: contactOutput.parse(contact), inUse: await context.tx.get(DOCUMENT_STORE).contactInUse(contactId), persons: persons.map((person) => contactPersonOutput.parse(person)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'contact.list',
      description: 'List contacts by name, or sorted by VAT ID or place (sort: name, vatId, place (the city); order oldest (default): ascending, newest: descending; compared without case and accents, a contact without the value comes last in both directions, ties go by id). `search` finds a part of the name or of the VAT ID, or of the name, department or e-mail address of a contact person that is not archived. Archived contacts are left out unless asked for. Page with `after` (the name and id of the last contact of the previous page, in the same sort).',
      input: z.object({
        search: z.string().trim().min(1).max(200).optional(),
        isCustomer: z.boolean().optional(),
        isSupplier: z.boolean().optional(),
        includeArchived: z.boolean().default(false),
        limit: z.int().min(1).max(200).default(50),
        after: z.object({ name: z.string(), id }).optional(),
        sort: z.enum(['name', 'vatId', 'place']).default('name'),
        order: z.enum(['oldest', 'newest']).default('oldest'),
      }),
      output: z.object({ contacts: z.array(contactOutput), next: z.object({ name: z.string(), id }).nullable() }),
      scope: 'contacts:read',
      risk: 'read',
      handler: async (input, context) => {
        const rows: readonly ContactRecord[] = await context.tx.get(CONTACT_STORE).list({
          search: input.search,
          isCustomer: input.isCustomer,
          isSupplier: input.isSupplier,
          includeArchived: input.includeArchived,
          limit: input.limit,
          after: input.after,
          sort: input.sort,
          order: input.order,
        });
        const last = rows.at(-1);
        return { contacts: rows.map((row) => contactOutput.parse(row)), next: rows.length === input.limit && last !== undefined ? { name: last.name, id: last.id } : null };
      },
    }),
  );

  registerContactPersonCommands(registry);

  registry.register(
    defineCommand({
      name: 'number_sequence.list',
      description: 'The number sequences of estimates, invoices and cancellation documents: pattern, next value, restart rule, and what the next number looks like. A sequence is created with its default when the first document of its kind is issued.',
      input: z.object({}),
      output: z.object({ sequences: z.array(sequenceOutput), defaults: z.record(z.string(), z.object({ pattern: z.string(), reset: z.enum(['never', 'yearly']) })) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (_input, context) => {
        const sequences = await context.tx.get(DOCUMENT_STORE).sequences();
        return { sequences: await Promise.all(sequences.map((sequence) => sequenceView(context, sequence))), defaults: { ...DEFAULT_SEQUENCES } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'number_sequence.preview',
      description:
        'Read only: what a pattern, restart rule and next value would print (an example for an issue date today), whether the country module accepts them, and the warning to read before they are set: numbers that were issued stay as they are, ' +
        'and the series must continue without gaps.',
      input: z.object({ scope: z.enum(['estimate', 'invoice', 'cancellation']), pattern: z.string().max(60), reset: z.enum(['never', 'yearly']), nextValue: z.int().min(1).max(999_999_999) }),
      output: z.object({ valid: z.boolean(), problem: z.record(z.string(), z.string()).nullable(), example: z.string().nullable(), alreadyIssued: z.boolean(), warning: z.record(z.string(), z.string()) }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const constraints = countries.get(organization.country).invoiceRules.numbering();
        const sequences = await context.tx.get(DOCUMENT_STORE).sequences();
        const alreadyIssued = sequences.some((sequence) => sequence.scope === input.scope && sequence.lastYear !== null);
        const warning = {
          'de-AT': alreadyIssued
            ? 'In dieser Reihe wurden schon Rechnungsnummern vergeben. Sie bleiben unverändert. Ändern Sie Muster oder Zähler nur, wenn die Reihe lückenlos weiterläuft, etwa um die Nummern eines früheren Systems fortzusetzen; ein Zähler auf oder unter einer vergebenen Nummer wird abgelehnt.'
            : 'Mit der ersten Rechnung bekommt die Reihe ihre Nummer. Danach lässt sich das Muster nur so ändern, dass die Reihe lückenlos weiterläuft; vergebene Nummern werden nie wiederverwendet.',
          en: alreadyIssued
            ? 'Invoice numbers have already been issued in this series. They stay as they are. Change the pattern or the counter only if the series continues without gaps, for example to continue the numbers of an earlier system; a counter at or below an issued number is refused.'
            : 'The series gets its first number with the first invoice. After that the pattern can only be changed so that the series continues without gaps; issued numbers are never reused.',
        };
        try {
          parsePattern(input.pattern, input.reset, constraints);
        } catch (error) {
          if (error instanceof RangeError) return { valid: false, problem: localizedPatternProblem(error.message), example: null, alreadyIssued, warning };
          throw error;
        }
        return { valid: true, problem: null, example: formatNumber(input.pattern, input.nextValue, Number(context.now.toISOString().slice(0, 4))), alreadyIssued, warning };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'number_sequence.set',
      description:
        'Set the pattern, restart rule and next value of a number sequence, e.g. to continue the numbers of an earlier system. A pattern has literal characters, ' +
        '{YYYY} or {YY} and exactly one counter {seq:N}. The next value cannot be set at or below a number already issued in the series (numbers are never reused). ' +
        'The country module limits length and characters.',
      input: z.object({
        scope: z.enum(['estimate', 'invoice', 'cancellation']),
        pattern: z.string().min(3).max(60),
        reset: z.enum(['never', 'yearly']),
        nextValue: z.int().min(1).max(999_999_999),
      }),
      output: sequenceOutput,
      scope: 'invoices:issue',
      // Legal numbers: what is issued with them cannot be taken back.
      risk: 'irreversible',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const constraints = countries.get(organization.country).invoiceRules.numbering();
        try {
          parsePattern(input.pattern, input.reset, constraints);
        } catch (error) {
          if (error instanceof RangeError) throw new InvoicingError('number_sequence_invalid', error.message);
          throw error;
        }
        const repo = context.tx.get(DOCUMENT_STORE);
        await repo.ensureSequence(input.scope, DEFAULT_SEQUENCES[input.scope]);
        return sequenceView(context, await repo.setSequence(input.scope, { pattern: input.pattern, reset: input.reset, nextValue: input.nextValue }));
      },
    }),
  );
}
