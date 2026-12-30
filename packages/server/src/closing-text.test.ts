/**
 * The closing text of a document (`footerText`, "Schlusstext"): what a person types is on the PDF of the invoice and the estimate and in the
 * e-invoice; an issued document stays as it is. In memory, with the Austrian module and the real renderer.
 */
import { readPdfAttachments } from '@marie/einvoice';
import { extractTextLines } from '@marie/extraction';
import { decodeBase64 } from '@marie/files';
import type { InvoiceRenderer } from '@marie/invoicing';
import { beforeEach, describe, expect, it } from 'vitest';
import { einvoiceRenderer } from './commands.js';
import { PROFILE, austria, refused, run, setup, type Env } from './invoicing-setup.js';

const CLOSING = 'Danke für den Auftrag und bis bald.';
const PAGE_FOOTER = 'Gerichtsstand Wien.';

describe('the closing text of a document (in memory, real renderer)', () => {
  let env: Env;
  let contactId: string;
  /** While set, the renderer draws as MARIE did until 2026-12-30: without the closing text. */
  let asBefore = false;
  let rendered: Uint8Array;
  const renderer: InvoiceRenderer = {
    ...einvoiceRenderer,
    render: async (input) => (rendered = await einvoiceRenderer.render(asBefore ? { ...input, printable: { ...input.printable, closingText: undefined } } : input)),
  };

  beforeEach(async () => {
    asBefore = false;
    env = setup({ renderer });
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', { ...PROFILE, invoiceFooterText: PAGE_FOOTER });
    contactId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  const lines = [{ name: 'Fotoshooting', unitPrice: 1000_00 }];
  const invoice = (extra: Record<string, unknown> = {}) => run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', footerText: CLOSING, lines, ...extra });
  const fileOf = async (id: string): Promise<Uint8Array> => decodeBase64((await run(env, 'invoice.get_file', { id }))['contentBase64'], 10_000_000);
  const textOf = async (bytes: Uint8Array): Promise<string> => (await extractTextLines(bytes)).join('\n');
  const noteOf = async (bytes: Uint8Array): Promise<boolean> => {
    const xml = (await readPdfAttachments(bytes)).map((file) => Buffer.from(file.bytes).toString('utf8')).join('');
    expect(xml).toContain('<rsm:ExchangedDocument>');
    return xml.includes(`<ram:IncludedNote><ram:Content>${CLOSING}</ram:Content></ram:IncludedNote>`);
  };

  it('is on the PDF of an invoice, below the total and apart from the footer of the page, and a note of its e-invoice', async () => {
    const bytes = await fileOf((await run(env, 'invoice.issue', { id: (await invoice())['id'] }))['id']);
    const text = await textOf(bytes);
    expect(text.indexOf(CLOSING)).toBeGreaterThan(text.indexOf('1.200,00'));
    expect(text.indexOf(PAGE_FOOTER)).toBeGreaterThan(text.indexOf(CLOSING));
    expect(await noteOf(bytes)).toBe(true);
  });

  it('is on the PDF of an estimate and goes into the invoice made from it', async () => {
    const draft = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines, footerText: 'Dieser Kostenvoranschlag ist unverbindlich.' });
    expect(await textOf(decodeBase64((await run(env, 'estimate.preview', { id: draft['id'] }))['contentBase64'], 10_000_000))).toContain('Dieser Kostenvoranschlag ist unverbindlich.');
    const issued = await run(env, 'estimate.issue', { id: draft['id'] });
    expect(await textOf(await fileOf(issued['id']))).toContain('Dieser Kostenvoranschlag ist unverbindlich.');
    expect((await run(env, 'estimate.convert', { id: issued['id'], issueDate: '2026-05-11' }))['invoice']).toMatchObject({ footerText: 'Dieser Kostenvoranschlag ist unverbindlich.' });
  });

  it('is not taken over by a cancellation document', async () => {
    const issued = await run(env, 'invoice.issue', { id: (await invoice())['id'] });
    const { cancellation } = await run(env, 'invoice.cancel', { id: issued['id'], reason: 'Falscher Kunde' });
    expect(cancellation).toMatchObject({ headerText: 'Falscher Kunde', footerText: null, paymentTerms: null });
    const bytes = await fileOf(cancellation.id);
    expect(await textOf(bytes)).not.toContain(CLOSING);
    expect(await noteOf(bytes)).toBe(false);
  });

  it('leaves an invoice of before as it was issued; opened and issued again it carries the text', async () => {
    asBefore = true;
    const issued = await run(env, 'invoice.issue', { id: (await invoice())['id'] });
    const id = issued['id'] as string;
    delete ((await env.stores.documents.get(id))?.rendering as { closingText?: unknown }).closingText;
    asBefore = false;
    // the bytes come from the renderer: reading the file would count as handing the invoice out, which gives a re-issue another date
    expect(await textOf(rendered)).not.toContain(CLOSING);

    // opened and restored: the same file
    await run(env, 'invoice.reopen', { id, reason: 'Schlusstext fehlt' });
    await run(env, 'invoice.reopen.cancel', { id });
    expect((await run(env, 'invoice.get', { id }))['document']).toMatchObject({ revision: 1, contentHash: issued['contentHash'], pdfFileId: issued['pdfFileId'] });

    // opened and issued without another change: the page is another one, because the text is on it now
    await run(env, 'invoice.reopen', { id, reason: 'Schlusstext fehlt' });
    expect(await run(env, 'invoice.issue', { id })).toMatchObject({ revision: 2, footerText: CLOSING });
    expect(await textOf(rendered)).toContain(CLOSING);

    // from now on the same again is no change
    await run(env, 'invoice.reopen', { id, reason: 'Noch einmal' });
    expect(await refused(env, 'invoice.issue', { id })).toMatchObject({ code: 'nothing_changed' });
  });
});
