/**
 * Every command that answers with a receipt carries `extractionState`, as `receipt.get` does (ADR-0030), so a page that replaces its
 * copy with the answer does not lose it. Over in-memory stores with the real Austrian module and a mock Ollama; never a real one.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import type { Account } from '@marie/ledger';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob } from './extraction-job.js';
import { PROFILE, austria, run, setup } from './invoicing-setup.js';

describe('extractionState in the answer of the commands that change a receipt', () => {
  let mock: MockOllama | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });

  it('is in the answer of update, mark_ready, reject, reopen and book, with the provider on and off', async () => {
    mock = await startMockOllama({ ...VISION_MODEL, chat: '{}' });
    const job = new ExtractionJob({ // the rules read no text here: these tests are about the model alone (the joint reading has its own file)
      pdfText: async () => ({ lines: [], layout: [] }), extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), log: () => undefined });
    const on = { providerOn: true, provider: 'ollama', model: 'vision-test:8b', providerHost: null, setting: 'ollama', jobRunning: false };
    const off = { providerOn: false, provider: null, model: null, providerHost: null, setting: 'undecided', jobRunning: false };

    for (const [env, state] of [[setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } }), on], [setup(), off]] as const) {
      await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(env, 'organization_profile.set', PROFILE);
      const account = (await env.ledger.listAccounts({ activeOnly: false })).find((candidate: Account) => candidate.templateKey === 'AT:ea.bank_fees') as Account;

      const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
      const id = captured['receipt'].id as string;
      await job.idle();

      const updated = await run(env, 'receipt.update', {
        id,
        kind: 'invoice',
        supplierName: 'Papier Müller GmbH',
        documentNumber: 'ER-2026-77',
        issueDate: '2026-05-03',
        currency: 'EUR',
        netTotal: 100_00,
        taxTotal: 20_00,
        grossTotal: 120_00,
        lines: [{ description: 'Papier', accountId: account.id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      });
      expect(updated['extractionState']).toEqual(state);
      expect((await run(env, 'receipt.mark_ready', { id }))['extractionState']).toEqual(state);
      expect((await run(env, 'receipt.mark_ready', { id }))['extractionState']).toEqual(state);
      expect((await run(env, 'receipt.reject', { id, reason: 'test' }))['extractionState']).toEqual(state);
      expect((await run(env, 'receipt.reopen', { id }))['extractionState']).toEqual(state);
      await run(env, 'receipt.mark_ready', { id });
      const booked = await run(env, 'receipt.book', { id, paymentDate: '2026-05-12', paymentAccount: 'bank' });
      expect(booked['receipt']).toMatchObject({ status: 'ready', extractionState: state });
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ extractionState: state });
    }
  });
});
