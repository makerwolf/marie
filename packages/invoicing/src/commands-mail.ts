/**
 * Sending issued documents by e-mail: the mail server settings of the organization and `document.send`.
 *
 * Scopes: `mail_settings:read` / `mail_settings:write` (people only: they hold the server's credentials), `documents:send`
 * (`document.send`: risk `irreversible`, so an agent always needs a person) and `invoices:read` (`document.send.defaults`).
 *
 * Sending is one unit of work: the delivery row and the file access log entry (kind `send`: the document has left MARIE)
 * are written first, the SMTP send is the last step. If it fails, the command fails with `mail_failed` and the unit of
 * work rolls back, so nothing is recorded.
 */
import { randomUUID } from 'node:crypto';
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { readFileContent } from '@marie/files';
import { z } from 'zod';
import { profileOf, requireContact, requireDocument, todayOf, type IssueOutput } from './engine.js';
import { InvoicingError } from './errors.js';
import { LOCAL_MAIL_HOSTS, MAIL_SECURITY, MAIL_SETTINGS_STORE, type DocumentDeliveryRecord, type MailCommandOptions, type MailSettingsRecord } from './mail.js';
import { CHOICE_SOURCES, PROPOSAL_SOURCES, recipientsOf, type Recipients } from './mail-recipients.js';
import { defaultMail } from './mail-templates.js';
import { CONTACT_STORE, DOCUMENT_STORE, type ContactRecord, type DocumentDetail } from './repository.js';
import { actorOutput, deliveryOutput, id, issueOutput } from './schemas.js';

const noLineBreaks = /^[^\r\n]*$/;
const address = z.email().max(254);

const mailSettingsInput = z
  .object({
    host: z.string().trim().min(1).max(253).regex(noLineBreaks),
    port: z.int().min(1).max(65_535),
    /** `none` (no encryption) is accepted for localhost and 127.0.0.1 only. */
    security: z.enum(MAIL_SECURITY),
    username: z.string().trim().min(1).max(200).nullable().default(null),
    /** Absent: the stored password stays. `null`: it is removed. */
    password: z.string().min(1).max(500).nullable().optional(),
    fromName: z.string().trim().min(1).max(200).regex(noLineBreaks),
    fromAddress: address,
    replyTo: address.nullable().default(null),
    bccSelf: z.boolean().default(false),
  })
  .refine((value) => value.security !== 'none' || LOCAL_MAIL_HOSTS.includes(value.host.toLowerCase()), {
    message: 'Without encryption (security none) only localhost and 127.0.0.1 are allowed.',
    path: ['security'],
  });

const mailSettingsOutput = z.object({
  host: z.string(),
  port: z.int(),
  security: z.enum(MAIL_SECURITY),
  username: z.string().nullable(),
  fromName: z.string(),
  fromAddress: z.string(),
  replyTo: z.string().nullable(),
  bccSelf: z.boolean(),
  /** Whether a password is stored. The password itself is never returned. */
  passwordSet: z.boolean(),
  /** Whether settings were saved at all. */
  configured: z.boolean(),
});

function toSettingsOutput(record: MailSettingsRecord | undefined): z.output<typeof mailSettingsOutput> {
  if (record === undefined) {
    return { host: '', port: 587, security: 'starttls', username: null, fromName: '', fromAddress: '', replyTo: null, bccSelf: false, passwordSet: false, configured: false };
  }
  return {
    host: record.host,
    port: record.port,
    security: record.security,
    username: record.username,
    fromName: record.fromName,
    fromAddress: record.fromAddress,
    replyTo: record.replyTo,
    bccSelf: record.bccSelf,
    passwordSet: record.passwordSealed !== null,
    configured: true,
  };
}

const sendDefaultsOutput = z.object({
  /** The proposed recipients; empty when no address is known. */
  to: z.array(z.string()),
  /** The proposed copy: the contact person an invoice names, when not a recipient already. */
  cc: z.array(z.string()),
  /** Which rule gave `to`: the contact's address for e-invoices, the persons marked for this kind of document, the document's contact person, or the contact's e-mail address. */
  toSource: z.enum(PROPOSAL_SOURCES).nullable(),
  /** Every address of the contact and its persons that are not archived, the contact's own first, each once. */
  choices: z.array(z.object({ email: z.string(), label: z.string(), detail: z.string().nullable(), source: z.enum(CHOICE_SOURCES) })),
  subject: z.string(),
  body: z.string(),
  attachmentName: z.string(),
  warnings: z.array(issueOutput),
  /** Whether the mail server settings are saved (sending is refused without them). */
  mailConfigured: z.boolean(),
});

const sendInput = z.object({
  id,
  to: z.array(address).min(1).max(10),
  cc: z.array(address).max(10).default([]),
  subject: z.string().trim().min(1).max(300).regex(noLineBreaks).optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
  acknowledgedWarnings: z.array(z.string().max(300)).max(100).default([]),
});

export const toDeliveryOutput = (delivery: DocumentDeliveryRecord): z.output<typeof deliveryOutput> => ({
  id: delivery.id,
  sentAt: delivery.sentAt,
  to: [...delivery.to],
  cc: [...delivery.cc],
  subject: delivery.subject,
  revision: delivery.revision,
  actor: actorOutput.parse(delivery.sentBy),
});

/** The e-mails sent with a document, newest first, for `invoice.get` and `estimate.get`. */
export async function deliveriesOf(context: HandlerContext, documentId: string): Promise<z.output<typeof deliveryOutput>[]> {
  return (await context.tx.get(DOCUMENT_STORE).deliveries(documentId)).map(toDeliveryOutput);
}

const SENDABLE: Readonly<Record<string, readonly string[]>> = {
  // `settled`: an advance invoice a final invoice has deducted stays a document the customer may ask for again.
  invoice: ['issued', 'partly_paid', 'paid', 'settled', 'cancelled'],
  cancellation: ['issued'],
  estimate: ['issued', 'accepted', 'declined'],
};

function requireSendable(document: DocumentDetail): void {
  if (document.status === 'draft') throw new InvoicingError('wrong_status', 'A draft cannot be sent: issue it first.');
  if (document.status === 'reopened') throw new InvoicingError('wrong_status', 'The invoice is reopened: issue it again (or restore it) before sending it.');
  if (!(SENDABLE[document.type] ?? []).includes(document.status)) {
    throw new InvoicingError('wrong_status', `A ${document.type} that is ${document.status} cannot be sent.`);
  }
  // An invoice taken over from another system may come without its original PDF: there is nothing to attach.
  if (document.renderedPdfFileId === null) throw new InvoicingError('file_not_found', 'This document has no stored PDF to send.');
}

function warning(messageKey: string, path: string, de: string, en: string): IssueOutput {
  return { id: `${messageKey}@${path}`, severity: 'warning', path, messageKey, message: { 'de-AT': de, en }, source: null };
}

function sendWarnings(document: DocumentDetail, contact: ContactRecord | undefined, today: string): IssueOutput[] {
  const warnings: IssueOutput[] = [];
  if (document.type !== 'estimate' && contact?.eInvoiceConsent !== true) {
    warnings.push(
      warning(
        'einvoice_consent_missing',
        'contact',
        'Für diesen Kontakt ist keine Zustimmung zu elektronischen Rechnungen vermerkt. Eine Rechnung per E-Mail zu senden setzt die Zustimmung des Empfängers voraus (§ 11 Abs 2 des österreichischen Umsatzsteuergesetzes). Formulierung nicht geprüft.',
        'No consent to electronic invoices is on record for this contact. Sending an invoice by e-mail needs the recipient\'s agreement (§ 11 para 2 of the Austrian VAT Act). Wording not reviewed.',
      ),
    );
  }
  if (document.type === 'estimate' && document.status === 'declined') {
    warnings.push(warning('estimate_declined', 'document', 'Das Angebot ist als abgelehnt markiert.', 'The estimate is marked declined.'));
  }
  if (document.type === 'estimate' && document.validUntil !== null && document.validUntil < today) {
    warnings.push(warning('estimate_expired', 'document', `Das Angebot ist seit ${document.validUntil} abgelaufen.`, `The estimate expired on ${document.validUntil}.`));
  }
  return warnings;
}

function requireAcknowledged(warnings: readonly IssueOutput[], acknowledged: readonly string[]): void {
  const open = warnings.filter((issue) => !acknowledged.includes(issue.id));
  if (open.length > 0) {
    throw new InvoicingError('warnings_not_acknowledged', `Warnings need to be acknowledged (acknowledgedWarnings): ${open.map((issue) => `${issue.id} (${issue.message['en'] ?? issue.messageKey})`).join('; ')}`);
  }
}

/**
 * The recipients of ADR-0071 section 5. Contact and marked persons are read as they are now. The document's person too (the address may have
 * been corrected since the issue): a person that is archived or has no address now is not proposed, and the address frozen at the issue is
 * not used in its place (the person may have left).
 */
async function proposedRecipients(context: HandlerContext, document: DocumentDetail, contact: ContactRecord | undefined): Promise<Recipients> {
  const persons = contact === undefined ? [] : await context.tx.get(CONTACT_STORE).persons(contact.id, false);
  const frozen = document.contactSnapshot?.contactPerson;
  const personId = document.contactPersonId ?? frozen?.id;
  const live = personId == null ? undefined : await context.tx.get(CONTACT_STORE).getPerson(personId);
  const liveEmail = live === undefined || live.archivedAt !== null ? null : (live.email ?? null);
  return recipientsOf({ estimate: document.type === 'estimate', contact, persons, documentPersonEmail: liveEmail });
}

const domainOf = (mailAddress: string): string => mailAddress.slice(mailAddress.lastIndexOf('@') + 1);

export function registerMailCommands(registry: CommandRegistry, options: MailCommandOptions): void {
  const { sender, sealer } = options;

  async function prepare(context: HandlerContext, documentId: string) {
    const document = await requireDocument(context, documentId);
    requireSendable(document);
    // An invoice imported from another system may have no contact: the address as printed is on the PDF, the person types the recipient.
    const contact = document.contactId === null ? undefined : await requireContact(context, document.contactId, { allowArchived: true });
    const file = await context.tx.get(DOCUMENT_STORE).getFile(document.id);
    if (file === undefined) throw new InvoicingError('file_not_found', 'This document has no issued file.');
    const warnings = sendWarnings(document, contact, todayOf(context));
    const text = defaultMail({
      type: document.type,
      language: document.language,
      number: document.number ?? '',
      issueDate: document.issueDate,
      total: document.grossTotal,
      currency: document.currency,
      dueDate: document.dueDate,
      validUntil: document.validUntil,
      organizationName: document.organizationSnapshot?.legalName ?? (await profileOf(context))?.legalName ?? '',
    });
    return { document, contact, file, warnings, ...text };
  }

  // --- settings --------------------------------------------------------------------------------------------------

  registry.register(
    defineCommand({
      name: 'mail_settings.get',
      description: 'The outgoing mail server settings of the organization (host, port, security, user name, sender, reply-to, copy to self). The password is never returned: passwordSet says whether one is stored. People only.',
      input: z.object({}),
      output: mailSettingsOutput,
      scope: 'mail_settings:read',
      risk: 'read',
      handler: async (_input, context) => toSettingsOutput(await context.tx.get(MAIL_SETTINGS_STORE).current()),
    }),
  );

  registry.register(
    defineCommand({
      name: 'mail_settings.set',
      description:
        'Save the outgoing mail server settings (SMTP). security is tls, starttls or none; none is accepted for localhost and 127.0.0.1 only. The password is optional: absent keeps the stored one, ' +
        'null removes it; it is stored sealed and never returned or logged. bccSelf sends a blind copy of every document mail to the sender address. People only.',
      input: mailSettingsInput,
      output: mailSettingsOutput,
      scope: 'mail_settings:write',
      risk: 'draft',
      inverse: 'mail_settings.set',
      // The password never reaches the audit log: it says only what was done to it.
      auditInput: (input) => {
        const { password, ...rest } = input;
        return { ...rest, password: password === undefined ? 'kept' : password === null ? 'cleared' : 'set' };
      },
      handler: async (input, context) => {
        const store = context.tx.get(MAIL_SETTINGS_STORE);
        const previous = await store.current();
        const sealed = input.password === undefined ? (previous?.passwordSealed ?? null) : input.password === null ? null : sealer.seal(input.password, context.organizationId);
        const { password: _password, ...fields } = input;
        return toSettingsOutput(await store.save({ ...fields, host: fields.host.toLowerCase() }, sealed));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'mail_settings.test',
      description: 'Send a short test mail to an address through the saved mail server settings. Returns ok, or the error text the server gave. People only.',
      input: z.object({ to: address }),
      output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
      scope: 'mail_settings:write',
      // Not a read (a mail leaves, and the audit log records that), but there is nothing to take back.
      risk: 'draft',
      inverse: 'mail_settings.test',
      handler: async (input, context) => {
        const settings = await context.tx.get(MAIL_SETTINGS_STORE).current();
        if (settings === undefined) throw new InvoicingError('mail_not_configured', 'Save the mail server settings first (mail_settings.set).');
        try {
          await sender.send({
            organizationId: context.organizationId,
            connection: settings,
            messageId: `<${randomUUID()}@${domainOf(settings.fromAddress)}>`,
            from: { name: settings.fromName, address: settings.fromAddress },
            replyTo: settings.replyTo,
            to: [input.to],
            cc: [],
            bcc: [],
            subject: 'MARIE test mail',
            text: 'This is a test mail from MARIE. If you can read it, sending documents by e-mail works.',
            attachments: [],
          });
          return { ok: true, error: null };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
  );

  // --- sending ---------------------------------------------------------------------------------------------------

  registry.register(
    defineCommand({
      name: 'document.send.defaults',
      description:
        'Read only: what sending an issued invoice, cancellation or estimate by e-mail would use by default: the recipients (to, cc), the addresses that can be chosen (choices), the subject and the text (by document type and language), ' +
        'the name of the attached PDF, and the warnings that must be acknowledged (acknowledgedWarnings) in document.send. ' +
        'Recipients of an invoice or cancellation: to is the contact\'s address for e-invoices if it is an e-mail address (scheme EM), else the contact persons marked forInvoices, else the contact person the document names, else the contact\'s email; ' +
        'cc is the document\'s contact person when not among to. Of an estimate: to is the document\'s contact person, else the persons marked forEstimates, else the contact\'s email; no cc. ' +
        'Contact and persons are read as they are now; archived persons never count, the document\'s person included; the address a person had at the issue is not used. ' +
        'document.send does not apply these defaults by itself: pass to and cc.',
      input: z.object({ id }),
      output: sendDefaultsOutput,
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const prepared = await prepare(context, input.id);
        return {
          ...(await proposedRecipients(context, prepared.document, prepared.contact)),
          subject: prepared.subject,
          body: prepared.body,
          attachmentName: prepared.file.originalName,
          warnings: prepared.warnings,
          mailConfigured: (await context.tx.get(MAIL_SETTINGS_STORE).current()) !== undefined,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'document.send',
      description:
        'Send an issued invoice (any issued state), cancellation or estimate (issued, accepted, declined) by e-mail with its stored PDF attached. Not for drafts or reopened invoices. ' +
        'Subject and text default to document.send.defaults; warnings there must be listed in acknowledgedWarnings by their id. The mail goes out through the saved mail server settings; ' +
        'the delivery is recorded with the document and the PDF counts as having left MARIE. If the server refuses, the command fails with mail_failed and nothing is recorded.',
      input: sendInput,
      output: z.object({ deliveryId: id, sentAt: z.string(), messageId: z.string(), revision: z.int(), to: z.array(z.string()), cc: z.array(z.string()), subject: z.string(), attachmentName: z.string() }),
      scope: 'documents:send',
      risk: 'irreversible',
      handler: async (input, context) => {
        const prepared = await prepare(context, input.id);
        requireAcknowledged(prepared.warnings, input.acknowledgedWarnings);
        const settings = await context.tx.get(MAIL_SETTINGS_STORE).current();
        if (settings === undefined) throw new InvoicingError('mail_not_configured', 'Save the mail server settings first (mail_settings.set).');
        const subject = input.subject ?? prepared.subject;
        const body = input.body ?? prepared.body;
        // Reading the bytes writes the file access log entry (kind `send`): the document has left MARIE.
        const { file, bytes } = await readFileContent(context, prepared.file.id, { kind: 'send' });
        const messageId = `<${randomUUID()}@${domainOf(settings.fromAddress)}>`;
        const delivery = await context.tx.get(DOCUMENT_STORE).addDelivery({
          documentId: prepared.document.id,
          revision: prepared.document.revision,
          to: input.to,
          cc: input.cc,
          subject,
          body,
          attachmentFileId: file.id,
          messageId,
        });
        // The last step: the unit of work rolls back with a failure, so nothing stays recorded.
        try {
          await sender.send({
            organizationId: context.organizationId,
            connection: settings,
            messageId,
            from: { name: settings.fromName, address: settings.fromAddress },
            replyTo: settings.replyTo,
            to: input.to,
            cc: input.cc,
            bcc: settings.bccSelf ? [settings.fromAddress] : [],
            subject,
            text: body,
            attachments: [{ filename: file.originalName, contentType: file.mimeType, content: bytes }],
          });
        } catch (error) {
          throw new InvoicingError('mail_failed', `The e-mail could not be sent: ${error instanceof Error ? error.message : String(error)}`);
        }
        return { deliveryId: delivery.id, sentAt: delivery.sentAt, messageId, revision: delivery.revision, to: [...delivery.to], cc: [...delivery.cc], subject, attachmentName: file.originalName };
      },
      // What a person sees before releasing an agent's request.
      preview: async (input, context) => {
        const prepared = await prepare(context, input.id);
        return {
          wouldSend: {
            documentId: prepared.document.id,
            number: prepared.document.number,
            revision: prepared.document.revision,
            to: input.to,
            cc: input.cc,
            subject: input.subject ?? prepared.subject,
            body: input.body ?? prepared.body,
            attachmentName: prepared.file.originalName,
            attachmentSize: prepared.file.size,
            warnings: prepared.warnings,
          },
        };
      },
    }),
  );
}
