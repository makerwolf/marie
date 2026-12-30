/**
 * `file.request_download` and `file.cancel_download` over in-memory stores (ADR-0073, slice 3). The route, the database and the real
 * `curl` are in web/agent-downloads.db.test.ts.
 */
import type { Actor } from '@marie/core';
import { encodeBase64, sha256Hex } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { agentDownloadSpec, readCommandOf } from './agent-downloads.js';
import { agentUploadKeyHash } from './agent-uploads.js';
import { PROFILE, SCOPES, austria, context, run, setup, user, type Env } from './invoicing-setup.js';

const reader: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['files:read']) };
const other: Actor = { ...reader, grantId: 'g2' };
const NOW = '2026-05-20T10:00:00Z';
const UNKNOWN = '00000000-0000-7000-8000-00000000dead';

const attempt = (env: Env, input: unknown, actor = reader, channel: 'mcp' | 'ui' | 'api' = 'mcp', now = NOW) =>
  env.executor.execute('file.request_download', input, context(actor, channel, now));
const request = async (env: Env, files: unknown[], actor = reader, now = NOW) => {
  const result = await attempt(env, { files }, actor, 'mcp', now);
  if (result.status !== 'executed') throw new Error(JSON.stringify(result));
  return result.output as Record<string, any>;
};
const capture = async (env: Env, seed: string, fileName = `${seed}.pdf`): Promise<string> =>
  ((await run(env, 'receipt.capture', { fileName, contentBase64: encodeBase64(samplePdf(seed)) })) as { receipt: { id: string } }).receipt.id;

describe('file.request_download', () => {
  it('answers a key, one address per file of the receipt, the end and an example without the file name', async () => {
    const env = setup();
    const receiptId = await capture(env, 'one', '$(touch x) "Jänner" [1].pdf');
    await run(env, 'receipt.attach_file', { receiptId, file: { fileName: 'two.pdf', contentBase64: encodeBase64(samplePdf('two')) }, role: 'attachment' });
    const out = await request(env, [{ receiptId }]);
    expect(out['key']).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(out['expiresAt']).toBe('2026-05-20T10:15:00.000Z');
    expect(out['files']).toMatchObject([
      { number: 1, receiptId, fileName: '$(touch x) "Jänner" [1].pdf', mimeType: 'application/pdf', sha256: sha256Hex(samplePdf('one')), size: samplePdf('one').length, role: 'page', pageFrom: null, pageTo: null, url: 'https://marie.test/api/agent-downloads/1' },
      { number: 2, receiptId, fileName: 'two.pdf', role: 'attachment', url: 'https://marie.test/api/agent-downloads/2' },
    ]);
    expect(out['example']).toBe(`curl -sS -f -o '/path/to/file' -H 'Authorization: Bearer ${out['key']}' 'https://marie.test/api/agent-downloads/1'`);
    const stored = env.agentDownloads.uploads.get(out['downloadId']);
    expect(Buffer.from(stored?.keyHash as Uint8Array)).toEqual(agentUploadKeyHash(out['key']));
    expect(stored?.files).toEqual(out['files'].map(({ fileId }: { fileId: string }) => ({ receiptId, fileId })));
    // a read: not in the audit log, and the key is nowhere
    const log = JSON.stringify(env.audit.events(context(reader).organizationId));
    expect(log).not.toContain('file.request_download');
    expect(log).not.toContain(out['key']);

    // one file only, and a file asked for twice is one download
    const second = out['files'][1].fileId;
    expect((await request(env, [{ receiptId, fileId: second }]))['files']).toMatchObject([{ number: 1, fileId: second }]);
    expect((await request(env, [{ receiptId }, { receiptId, fileId: second }]))['files']).toHaveLength(2);
  });

  /** The bytes behind each address, read as the route does, with the hash the answer named. */
  async function fetched(env: Env, out: Record<string, any>): Promise<string[]> {
    const specs = env.agentDownloads.uploads.get(out['downloadId'])?.files ?? [];
    const hashes: string[] = [];
    for (const spec of specs) {
      const { command, input } = readCommandOf(agentDownloadSpec.parse(spec));
      const result = await env.executor.execute(command, input, context(reader, 'mcp', NOW));
      if (result.status !== 'executed') throw new Error(JSON.stringify(result));
      hashes.push(sha256Hex(Buffer.from((result.output as { contentBase64: string }).contentBase64, 'base64')));
    }
    return hashes;
  }

  it('gives the issued PDF of an invoice, and keeps to the revision it named when the invoice is issued again', async () => {
    const env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    const contact = (await run(env, 'contact.create', { name: 'Beispiel GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string };
    const lines = [{ name: 'Fotoshooting', unitPrice: 1000_00 }];
    const draft = await run(env, 'invoice.draft.create', { contactId: contact.id, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines });
    const documentId = draft['id'] as string;
    expect(await attempt(env, { files: [{ documentId }] })).toMatchObject({ status: 'rejected', code: 'file_not_found' });
    const issued = await run(env, 'invoice.issue', { id: documentId });

    const out = await request(env, [{ documentId }]);
    expect(out['files']).toMatchObject([{ number: 1, documentId, revision: 1, mimeType: 'application/pdf', sha256: issued['contentHash'] }]);
    expect(out['files'][0]).not.toHaveProperty('role');
    // asking does not take the invoice out of MARIE: it can still be reopened and issued again
    await run(env, 'invoice.reopen', { id: documentId, reason: 'Tippfehler' });
    await run(env, 'invoice.draft.update', { id: documentId, contactId: contact.id, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 900_00 }] });
    const again = await run(env, 'invoice.issue', { id: documentId });
    expect(await fetched(env, out)).toEqual([issued['contentHash']]);
    const both = await request(env, [{ documentId }, { documentId, revision: 1 }, { documentId, revision: 2 }]);
    expect(both['files'].map((file: any) => [file.revision, file.sha256])).toEqual([[2, again['contentHash']], [1, issued['contentHash']]]);
    expect(await attempt(env, { files: [{ documentId, revision: 3 }] })).toMatchObject({ code: 'file_not_found' });
    // fetching does: the read of the agent is in the access log and the revision has left
    expect(await fetched(env, both)).toEqual([again['contentHash'], issued['contentHash']]);
    expect((await run(env, 'invoice.get', { id: documentId }))['reopen']).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
  });

  it('gives the PDF of an archived invoice and the documents of a receipt series, in one call with others', async () => {
    const env = setup();
    const importer: Actor = { ...user, scopes: new Set([...SCOPES, 'import:write']) };
    const archived = async (number: string, pdf?: Uint8Array) =>
      (await run(env, 'archived_invoice.import', { sourceSystem: 'sevdesk', sourceId: number, number, sourceType: 'RE', contactId: null, customerName: 'Altkunde', buyerAddress: null, issueDate: '2024-03-01', serviceFrom: null, serviceTo: null, dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: '2024-03-01', ...(pdf !== undefined && { pdfBase64: encodeBase64(pdf) }) }, importer))['id'] as string;
    const archivedInvoiceId = await archived('ALT-7', samplePdf('archived'));
    const template = (seed: string) => ({ currency: 'EUR', lines: [{ description: 'Miete', accountId: null, taxCodeKey: null, net: 500_00, tax: 100_00 }], file: { fileName: `${seed}.pdf`, contentBase64: encodeBase64(samplePdf(seed)) } });
    const series = await run(env, 'receipt_series.create', { name: 'Miete', kind: 'standing', intervalMonths: 1, firstPeriod: '2026-05-01', template: template('contract') });
    const receiptSeriesId = series['id'] as string;
    const firstVersion = (series['versions'] as Array<{ id: string }>)[0]?.id as string;
    const receiptId = await capture(env, 'receipt');

    const out = await request(env, [{ archivedInvoiceId }, { receiptSeriesId }, { receiptId }]);
    expect(out['files']).toMatchObject([
      { number: 1, archivedInvoiceId, sha256: sha256Hex(samplePdf('archived')) },
      { number: 2, receiptSeriesId, versionId: firstVersion, sha256: sha256Hex(samplePdf('contract')) },
      { number: 3, receiptId, role: 'page', sha256: sha256Hex(samplePdf('receipt')) },
    ]);
    // a newer version of the series does not change what was named
    await run(env, 'receipt_series.set_template', { seriesId: receiptSeriesId, validFrom: '2026-07-01', ...template('new-contract') });
    expect(await fetched(env, out)).toEqual(out['files'].map((file: any) => file.sha256));
    expect((await request(env, [{ receiptSeriesId }]))['files']).toMatchObject([{ sha256: sha256Hex(samplePdf('new-contract')) }]);
    expect((await request(env, [{ receiptSeriesId, versionId: firstVersion }]))['files']).toMatchObject([{ sha256: sha256Hex(samplePdf('contract')) }]);

    for (const entry of [{ archivedInvoiceId: UNKNOWN }, { archivedInvoiceId: await archived('ALT-8') }, { receiptSeriesId: UNKNOWN }, { receiptSeriesId, versionId: UNKNOWN }, { documentId: UNKNOWN }]) {
      expect(await attempt(env, { files: [entry] }), JSON.stringify(entry)).toMatchObject({ status: 'rejected', code: 'file_not_found' });
    }
    expect(await attempt(env, { files: [{ archivedInvoiceId, receiptId }] })).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
  });

  it('is for agents on MCP with files:read only', async () => {
    const env = setup();
    const input = { files: [{ receiptId: await capture(env, 'a') }] };
    for (const result of [await attempt(env, input, reader, 'ui'), await attempt(env, input, { type: 'user', id: 'u1', scopes: reader.scopes }), await attempt(env, input, { ...reader, scopes: new Set(['receipts:read', 'receipts:write']) })]) {
      expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    }
  });

  it('refuses what does not exist and too much at once, and stores nothing', async () => {
    const env = setup();
    const receiptId = await capture(env, 'a');
    for (const [receipts, expected] of [
      [[], { reason: 'invalid_input' }],
      [Array.from({ length: 51 }, () => ({ receiptId })), { reason: 'invalid_input' }],
      [[{ receiptId: UNKNOWN }], { code: 'not_found' }],
      [[{ receiptId, fileId: UNKNOWN }], { code: 'file_not_found' }],
      [[{ receiptId }, { receiptId: UNKNOWN }], { code: 'not_found' }],
    ] as const) {
      expect(await attempt(env, { files: receipts })).toMatchObject({ status: 'rejected', ...expected });
    }
    const many: string[] = [];
    for (let r = 0; r < 3; r += 1) {
      const id = await capture(env, `many-${r}`);
      many.push(id);
      for (let f = 1; f < 20; f += 1) await run(env, 'receipt.attach_file', { receiptId: id, file: { fileName: 'p.pdf', contentBase64: encodeBase64(samplePdf(`many-${r}-${f}`)) } });
    }
    expect(await attempt(env, { files: many.map((id) => ({ receiptId: id })) })).toMatchObject({ status: 'rejected', code: 'too_many_files' });
    expect(env.agentDownloads.uploads.size).toBe(0);
  });

  it('allows ten open downloads per grant, and only the grant that asked ends one', async () => {
    const env = setup();
    const receipts = [{ receiptId: await capture(env, 'a') }];
    const first = await request(env, receipts);
    for (let index = 1; index < 10; index += 1) await request(env, receipts);
    expect(await attempt(env, { files: receipts })).toMatchObject({ status: 'rejected', code: 'too_many_downloads' });
    await request(env, receipts, other);
    const cancel = (actor: Actor) => env.executor.execute('file.cancel_download', { downloadId: first['downloadId'] }, context(actor, 'mcp', NOW));
    expect(await cancel(other)).toMatchObject({ status: 'rejected', code: 'unknown_download' });
    expect(await cancel(reader)).toMatchObject({ status: 'executed' });
    await request(env, receipts);
    await request(env, receipts, reader, '2026-05-20T10:16:00Z');
  });
});
