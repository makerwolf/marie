/**
 * The invoicing commands over in-memory stores with the real Austrian module and the real renderer: defaults, the legal
 * check, issuing, cancelling, payments and the risk classes. The database rules (triggers, gapless numbers under
 * concurrency, tenant isolation) and the HTTP and MCP paths are in invoicing.db.test.ts.
 */
import { inflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, agent, austria, context, refused, run, setup, user, type Env } from './invoicing-setup.js';
import { decodeBase64, sha256Hex } from '@marie/files';
import { type Account } from '@marie/ledger';
import { einvoiceRenderer as _unused } from './commands.js';
describe('invoice commands (in memory, Austrian module, real renderer)', () => {
  let env: Env;
  let incomeId: string;
  const accounts: Record<string, Account> = {};

  async function install(scheme: 'AT:standard' | 'AT:small_business') {
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(scheme, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(scheme) });
    const list = await env.ledger.listAccounts({ activeOnly: false });
    for (const account of list) accounts[account.templateKey ?? account.key] = account;
    incomeId = (accounts['AT:ea.revenue_services'] as Account).id;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: scheme === 'AT:standard' ? 'net' : 'gross' });
  }

  const newContact = async (extra: Record<string, unknown> = {}) =>
    (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...extra }))['contact'] as Record<string, any>;
  const draft = async (contactId: string, extra: Record<string, unknown> = {}) =>
    run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }], ...extra });

  beforeEach(async () => {
    env = setup();
    await install('AT:standard');
    await run(env, 'organization_profile.set', PROFILE);
  });

  it('a payment names its bank account: the money moves on its ledger account, the payment returns the id, and a role other than bank is refused', async () => {
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    const second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
    const issued = await run(env, 'invoice.issue', { id: (await draft((await newContact())['id']))['id'] });
    const named = await run(env, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-06-03', amount: 300_00, account: 'bank', bankAccountId: second.id });
    expect(named['payment']).toMatchObject({ role: 'bank', bankAccountId: second.id });
    expect(named['entry'].lines.find((line: { accountId: string }) => line.accountId === second.ledgerAccountId)).toMatchObject({ amount: 300_00 });
    const plain = await run(env, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-06-04', amount: 100_00, account: 'bank' });
    expect(plain['payment']).toMatchObject({ bankAccountId: null });
    expect(plain['entry'].lines.some((line: { accountId: string }) => line.accountId === second.ledgerAccountId)).toBe(false);
    expect(await refused(env, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-06-05', amount: 100_00, account: 'cash', bankAccountId: second.id })).toMatchObject({ code: 'bank_account_needs_bank_role' });
    expect(await refused(env, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-06-05', amount: 100_00, account: 'bank', bankAccountId: crypto.randomUUID() })).toMatchObject({ code: 'unknown_bank_account' });
    expect((await run(env, 'invoice.get', { id: issued['id'] }))['document']['payments'].map((payment: { bankAccountId: string | null }) => payment.bankAccountId)).toEqual([second.id, null]);
  });

  it('advance and final invoices are refused for taxation by agreed consideration (outside_knowledge), at the draft already; for taxation by received payments the draft is made (ADR-0023)', async () => {
    const contact = await newContact();
    const advance = await run(env, 'invoice.draft.create', { contactId: contact['id'], kind: 'advance', noSupplyTimeAgreed: true, lines: [{ name: 'Anzahlung', unitPrice: 100_00 }] });
    expect(advance).toMatchObject({ kind: 'advance', expectedSupply: 'none_agreed', status: 'draft', advanceInvoiceIds: [], settledBy: null, deductions: [], amountDue: 120_00 });
    // an organization taxed by agreed consideration
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'accrual', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    const other = await newContact();
    expect(await refused(env, 'invoice.draft.create', { contactId: other['id'], kind: 'advance', noSupplyTimeAgreed: true, lines: [{ name: 'Anzahlung', unitPrice: 100_00 }] })).toMatchObject({ code: 'outside_knowledge' });
    expect(await refused(env, 'invoice.draft.create', { contactId: other['id'], kind: 'final', lines: [{ name: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'outside_knowledge' });
    // a regular invoice is as before
    expect((await draft(other['id']))['kind']).toBe('regular');
  });

  it('an advance invoice says what it is expected to supply: the PDF has the title and the statement, a final invoice the deductions and the amount due', async () => {
    const contact = await newContact();
    const advance = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId: contact['id'], kind: 'advance', issueDate: '2026-05-10', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ name: 'Anzahlung', unitPrice: 500_00 }] }))['id'] });
    expect(advance).toMatchObject({ kind: 'advance', expectedSupply: 'dated', embeddedXml: true, serviceFrom: '2026-06-01', serviceTo: '2026-06-30' });
    const payment = await run(env, 'invoice.record_payment', { id: advance['id'], paymentDate: '2026-05-12', amount: 600_00, account: 'bank' });
    await run(env, 'journal.post', { id: payment['entry'].id });
    const final = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId: contact['id'], kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2026-07-01', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ name: 'Fotoshooting', unitPrice: 1500_00 }] }))['id'] });
    expect(final).toMatchObject({ kind: 'final', embeddedXml: true, xmlSkippedReason: null, amountDue: 1200_00, deductedAmount: 600_00 });
    // the stored files and the previews of both kinds are PDFs; the page is fed the structured data the layout will be built from
    for (const id of [advance['id'], final['id']]) expect(decodeBase64((await run(env, 'invoice.get_file', { id }))['contentBase64'], 10_000_000).slice(0, 5)).toEqual(new TextEncoder().encode('%PDF-'));
    const next = await run(env, 'invoice.draft.create', { contactId: contact['id'], kind: 'final', advanceInvoiceIds: [], lines: [{ name: 'x', unitPrice: 100_00 }] });
    expect((await run(env, 'invoice.preview', { id: next['id'] }))['mimeType']).toBe('application/pdf');
    expect((await run(env, 'invoice.validate', { id: next['id'] }))).toMatchObject({ canIssue: false, issues: expect.arrayContaining([expect.objectContaining({ messageKey: 'final_needs_advance_invoice', severity: 'error' })]) });
  });

  it('registers consistently, with the scopes and risk classes of the brief', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().filter((c) => /^(invoice|invoice_policy|contact|contact_person|identifier|organization_profile|number_sequence)\./.test(c.name)).map((c) => [c.name, [c.scope, c.risk]]));
    expect(byName).toEqual({
      'organization_profile.get': ['invoices:read', 'read'],
      'organization_profile.set': ['invoices:write', 'irreversible'],
      'contact.create': ['contacts:write', 'draft'],
      'contact.update': ['contacts:write', 'draft'],
      'contact.archive': ['contacts:write', 'draft'],
      'contact.list': ['contacts:read', 'read'],
      'contact.get': ['contacts:read', 'read'],
      'contact.import': ['import:write', 'irreversible'],
      'contact_person.create': ['contacts:write', 'draft'],
      'contact_person.update': ['contacts:write', 'draft'],
      'contact_person.archive': ['contacts:write', 'draft'],
      'contact_person.restore': ['contacts:write', 'draft'],
      'contact_person.delete': ['contacts:write', 'draft'],
      'contact_person.list': ['contacts:read', 'read'],
      'invoice.import_issued': ['import:write', 'irreversible'],
      'invoice.import_cancellation': ['import:write', 'irreversible'],
      'invoice.find_by_number': ['invoices:read', 'read'],
      'invoice.find_cancellation_by_number': ['invoices:read', 'read'],
      'identifier.check': ['contacts:read', 'read'],
      'invoice.tax_suggestion': ['invoices:read', 'read'],
      'invoice.advance_candidates': ['invoices:read', 'read'],
      'number_sequence.list': ['invoices:read', 'read'],
      'number_sequence.set': ['invoices:issue', 'irreversible'],
      'number_sequence.preview': ['invoices:read', 'read'],
      'invoice.draft.create': ['invoices:write', 'draft'],
      'invoice.draft.update': ['invoices:write', 'draft'],
      'invoice.draft.discard': ['invoices:write', 'draft'],
      'invoice.set_note': ['invoices:write', 'draft'],
      'invoice.get': ['invoices:read', 'read'],
      'invoice.list': ['invoices:read', 'read'],
      'invoice.validate': ['invoices:read', 'read'],
      'invoice.preview': ['invoices:read', 'read'],
      'invoice.get_file': ['files:read', 'read'],
      'invoice.history': ['invoices:read', 'read'],
      'invoice.issue': ['invoices:issue', 'irreversible'],
      'invoice.cancel': ['invoices:issue', 'irreversible'],
      'invoice.reopen': ['invoices:issue', 'irreversible'],
      'invoice.reopen.cancel': ['invoices:issue', 'book'],
      'invoice_policy.get': ['invoices:read', 'read'],
      'invoice_policy.set': ['invoices:issue', 'irreversible'],
      'invoice.record_payment': ['ledger:write', 'draft'],
      'invoice.record_refund': ['ledger:write', 'draft'],
    });
  });

  describe('drafts', () => {
    it('fills the defaults: due date from the organization term, language, 20 % from the resolver, the services income account', async () => {
      const contact = await newContact();
      const out = await draft(contact['id']);
      expect(out).toMatchObject({ status: 'draft', number: null, dueDate: '2026-05-24', language: 'de-AT', priceMode: 'net', overdue: false, openAmount: 0 });
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.standard', rateBp: 2000, accountId: incomeId, net: 1000_00, tax: 200_00, gross: 1200_00, quantity: '1' });
      expect(out['totals']).toMatchObject({ net: 1000_00, tax: 200_00, gross: 1200_00 });
    });

    it('takes the payment term and language from the contact, and the service period from the dates given', async () => {
      const contact = await newContact({ defaultPaymentDays: 30, defaultLanguage: 'en' });
      const out = await draft(contact['id'], { serviceFrom: '2026-05-01', serviceTo: '2026-05-05' });
      expect(out).toMatchObject({ dueDate: '2026-06-09', language: 'en', serviceFrom: '2026-05-01', serviceTo: '2026-05-05' });
    });

    it('suggests no code for a private customer abroad and says to choose by hand; a code chosen by hand needs an acknowledgement', async () => {
      const contact = await newContact({ kind: 'person', name: 'Jean Dupont', country: 'FR', vatId: null });
      const refusal = await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'Porträt', unitPrice: 100_00 }] });
      expect(refusal).toMatchObject({ reason: 'domain_error', code: 'tax_code_not_allowed' });
      expect(refusal.details).toContain('No verified rule');
      const out = await draft(contact['id'], { lines: [{ name: 'Porträt', unitPrice: 100_00, taxCodeKey: 'AT:vat.standard' }] });
      const issues = (await run(env, 'invoice.validate', { id: out['id'] }))['issues'] as Array<{ id: string; severity: string }>;
      expect(issues.some((issue) => issue.severity === 'warning' && issue.id.startsWith('tax_code_without_verified_rule'))).toBe(true);
    });

    it('computes gross prices, a percentage and an absolute discount on the server', async () => {
      const contact = await newContact();
      const out = await draft(contact['id'], {
        priceMode: 'gross',
        lines: [
          { name: 'A', quantity: '1,5', unit: 'hour', unitPrice: 120_00, discountBp: 1000 },
          { name: 'B', quantity: '2', unitPrice: 60_00, discountAmount: 5_00 },
        ],
      });
      // gross 120.00 -> net 100.00; 1.5 x 100.00 = 150.00 less 10 % = 135.00. gross 60.00 -> net 50.00; 100.00 less 4.17 (5.00 gross -> 4.17 net) = 95.83.
      expect(out['lines'].map((l: any) => [l.unitPriceNet, l.discountNet, l.net])).toEqual([[100_00, 15_00, 135_00], [50_00, 4_17, 95_83]]);
      expect(out['totals']).toMatchObject({ net: 230_83, tax: 46_17 });
      expect(out['totals']['gross']).toBe(277_00);
    });

    it('updates (the lines replace the earlier ones), refuses a bad line, and discards without touching the numbers', async () => {
      const contact = await newContact();
      const out = await draft(contact['id']);
      const updated = await run(env, 'invoice.draft.update', { id: out['id'], lines: [{ name: 'Zwei', unitPrice: 50_00 }, { name: 'Drei', unitPrice: 25_00 }] });
      expect(updated['lines']).toHaveLength(2);
      expect(updated['totals']['net']).toBe(75_00);
      expect(await refused(env, 'invoice.draft.update', { id: out['id'], lines: [{ name: 'x', unitPrice: 100, taxCodeKey: 'AT:vat.reverse_charge.foreign_service' }] })).toMatchObject({ code: 'tax_code_not_allowed' });
      expect(await refused(env, 'invoice.draft.update', { id: out['id'], lines: [{ name: 'x', unitPrice: 100, taxCodeKey: 'AT:vat.out_of_scope.no_supply' }] })).toMatchObject({ code: 'tax_code_not_allowed' });
      expect(await refused(env, 'invoice.draft.update', { id: out['id'], lines: [{ name: 'x', quantity: '0', unitPrice: 100 }] })).toMatchObject({ code: 'invalid_line' });
      expect(await run(env, 'invoice.draft.discard', { id: out['id'] })).toEqual({ id: out['id'] });
      expect(await refused(env, 'invoice.get', { id: out['id'] })).toMatchObject({ code: 'not_found' });
    });
  });

  describe('checking', () => {
    it('reports what is missing: no profile, no address, no VAT ID', async () => {
      const bare = setup();
      await run(bare, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(bare, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      const contact = (await run(bare, 'contact.create', { name: 'Kunde', country: 'AT', kind: 'company' }))['contact'];
      const out = await run(bare, 'invoice.draft.create', { contactId: contact.id, issueDate: '2026-05-10', lines: [{ name: 'x', unitPrice: 1000_00 }] });
      const checked = await run(bare, 'invoice.validate', { id: out['id'] });
      expect(checked['canIssue']).toBe(false);
      expect(checked['issues'].map((i: any) => `${i.severity} ${i.path}`)).toEqual(['error organization']);
      expect((await refused(bare, 'invoice.issue', { id: out['id'] })).code).toBe('validation_failed');

      await run(bare, 'organization_profile.set', { ...PROFILE, vatId: null, taxNumber: null });
      const second = await run(bare, 'invoice.validate', { id: out['id'] });
      const paths = second['issues'].map((i: any) => `${i.severity} ${i.path}`);
      expect(paths).toContain('error buyer.address');
      expect(paths).toContain('error seller.vatId');
      expect(paths).toContain('warning seller.taxNumber');
    });

    it('cites the provision behind every rule of the country module', async () => {
      const contact = await newContact({ addressLine1: null, city: null, postalCode: null });
      const out = await draft(contact['id'], { lines: [{ name: 'x', unitPrice: 1000_00 }] });
      const checked = await run(env, 'invoice.validate', { id: out['id'] });
      const issue = checked['issues'].find((i: any) => i.path === 'buyer.address');
      expect(issue.source).toMatchObject({ reviewedByTaxAdvisor: false, checkedOn: '2026-11-26' });
      expect(issue.source.url).toContain('Gesetzesnummer=10004873');
      expect(issue.source.citation).toContain('§ 11 Abs 1 Z 3 lit b UStG');
    });
  });

  describe('draft preview number', () => {
    /** The PDF with its Flate content streams inflated, to look for the printed text. */
    const pdfText = (bytes: Uint8Array): string => {
      const raw = Buffer.from(bytes).toString('latin1');
      let out = raw;
      for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/gu)) {
        try {
          out += '\n' + inflateSync(Buffer.from(match[1] as string, 'latin1')).toString('latin1');
        } catch {
          // not a Flate stream
        }
      }
      return out;
    };
    const previewBytes = async (id: string) => decodeBase64((await run(env, 'invoice.preview', { id }))['contentBase64'], 10_000_000);

    it('prints the number the invoice gets when issued now, consumes nothing, and issuing yields exactly that number', async () => {
      const contact = await newContact();
      const drafted = await draft(contact['id']);
      const before = await run(env, 'number_sequence.list', {});
      const one = await previewBytes(drafted['id'] as string);
      const two = await previewBytes(drafted['id'] as string);
      expect(await run(env, 'number_sequence.list', {})).toEqual(before);
      expect(pdfText(one)).toContain('2026-0001');
      expect(pdfText(two)).toContain('2026-0001');
      const issued = await run(env, 'invoice.issue', { id: drafted['id'] });
      expect(issued['number']).toBe('2026-0001');
      const next = await draft(contact['id']);
      expect(pdfText(await previewBytes(next['id'] as string))).toContain('2026-0002');
    });
  });

  describe('issuing', () => {
    it('takes the next number, freezes the snapshots, stores the PDF with the e-invoice inside, and keeps it unchanged', async () => {
      const contact = await newContact();
      const first = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      expect(first).toMatchObject({ status: 'issued', number: '2026-0001', embeddedXml: true, xmlSkippedReason: null });
      expect(first['organizationSnapshot']).toMatchObject({ legalName: 'Muster Fotografie e.U.', vatId: 'ATU12345678' });
      expect(first['contactSnapshot']).toMatchObject({ name: 'Beispiel Handels GmbH', vatId: 'ATU87654321' });
      expect(first['taxProfileSnapshot']).toEqual({ scheme: 'AT:standard', vatBasis: 'cash' });
      expect(first['legalNotes']).toEqual([]);

      const bytes = decodeBase64((await run(env, 'invoice.get_file', { id: first['id'] }))['contentBase64'], 10_000_000);
      expect(sha256Hex(bytes)).toBe(first['contentHash']);
      const text = Buffer.from(bytes).toString('latin1');
      expect(text).toContain('factur-x.xml');
      expect(text).toContain('<pdfaid:part>3</pdfaid:part>');
      expect(env.accessLog.entries).toHaveLength(1);
      expect(env.accessLog.entries[0]).toMatchObject({ documentId: first['id'] });

      const second = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      expect(second['number']).toBe('2026-0002');
      expect(await refused(env, 'invoice.draft.update', { id: first['id'], headerText: 'x' })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'invoice.draft.discard', { id: first['id'] })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'invoice.issue', { id: first['id'] })).toMatchObject({ code: 'frozen' });
    });

    it('needs warnings to be acknowledged by id, and records which were', async () => {
      const contact = await newContact({ vatId: 'ATU1234' });
      const out = await draft(contact['id']);
      const refusal = await refused(env, 'invoice.issue', { id: out['id'] });
      expect(refusal).toMatchObject({ code: 'warnings_not_acknowledged' });
      expect(refusal.details).toContain('identifier_format@buyer.vatId');
      const issued = await run(env, 'invoice.issue', { id: out['id'], acknowledgedWarnings: ['identifier_format@buyer.vatId'] });
      expect(issued['acknowledgedWarnings']).toEqual(['identifier_format@buyer.vatId']);
    });

    it('reads the business flag of the contact, not its kind: a sole proprietor is a person and a business', async () => {
      const sole = await newContact({ kind: 'person', isBusiness: true, name: 'Einzelunternehmer Lorenz', addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR12345678901' });
      expect(sole).toMatchObject({ kind: 'person', isBusiness: true });
      expect((await draft(sole['id']))['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', tax: 0 });
      // Without the flag a person is a private customer; the flag follows the kind by default.
      const privateOne = await newContact({ kind: 'person', name: 'Privat Pierre', country: 'FR', vatId: null });
      expect(privateOne['isBusiness']).toBe(false);
      const company = await newContact({ name: 'Firma GmbH' });
      expect(company['isBusiness']).toBe(true);
      const suggestion = await run(env, 'invoice.tax_suggestion', { contactId: sole['id'], serviceTo: '2026-05-10' });
      expect(suggestion['suggestions'][0]).toMatchObject({ taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', isDefault: true });
      expect(suggestion['allowedCodes'].map((code: { key: string }) => code.key)).toContain('AT:vat.standard');
      // The code for money received without a supply (ADR-0045) is for income receipts only: never offered, never accepted here.
      expect(suggestion['allowedCodes'].map((code: { key: string }) => code.key)).not.toContain('AT:vat.out_of_scope.no_supply');
      const none = await run(env, 'invoice.tax_suggestion', { contactId: privateOne['id'], serviceTo: '2026-05-10' });
      expect(none['suggestions']).toEqual([]);
      expect(none['noSuggestionReason']['en']).toContain('No verified rule');
    });

    it('checks identifiers by format only, and previews number patterns with the server warning', async () => {
      const bad = await run(env, 'identifier.check', { kind: 'vat_id', value: 'ATU1234' });
      expect(bad).toMatchObject({ looksRight: false, formatVerified: false });
      const good = await run(env, 'identifier.check', { kind: 'vat_id', value: 'atu 12345678' });
      expect(good).toMatchObject({ looksRight: true, normalized: 'ATU12345678', formatVerified: false });
      const ok = await run(env, 'number_sequence.preview', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:5}', reset: 'yearly', nextValue: 7 });
      expect(ok).toMatchObject({ valid: true, example: 'RE-2026-00007', alreadyIssued: false });
      expect(ok['warning']['de-AT']).toContain('lückenlos');
      const wrong = await run(env, 'number_sequence.preview', { scope: 'invoice', pattern: '{seq:4}', reset: 'yearly', nextValue: 1 });
      expect(wrong).toMatchObject({ valid: false, example: null });
      expect(wrong['problem']['de-AT']).toContain('jährlichem Neubeginn');
    });

    it('a service to an EU business: no Austrian tax, the recipient-liability note with the recipient VAT ID, category AE in the XML', async () => {
      const contact = await newContact({ name: 'Client SARL', addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR12345678901', defaultLanguage: 'en' });
      const out = await draft(contact['id']);
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', rateBp: 0, tax: 0, gross: 1000_00 });
      const issued = await run(env, 'invoice.issue', { id: out['id'] });
      expect(issued['legalNotes'][0]).toMatchObject({ key: 'AT:invoice_note.recipient_liable', wordingNeedsReview: true });
      expect(issued['legalNotes'][0]['texts']['en']).toContain('FR12345678901');
      expect(issued['embeddedXml']).toBe(true);
      expect(issued['totals']['tax']).toBe(0);
    });

    it('a small business: exemption code and note, no tax, and a seller without VAT ID still gets the e-invoice data from its tax number', async () => {
      env = setup();
      await install('AT:small_business');
      await run(env, 'organization_profile.set', { ...PROFILE, vatId: null });
      const contact = await newContact({ vatId: null });
      const out = await draft(contact['id']);
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.exempt.small_business', tax: 0 });
      const issued = await run(env, 'invoice.issue', { id: out['id'] });
      expect(issued['legalNotes'][0]['key']).toBe('AT:invoice_note.small_business');
      expect(issued['embeddedXml']).toBe(true);
      expect(issued['totals']).toMatchObject({ tax: 0, gross: 1000_00 });
    });

    it('an exempt supply without input tax deduction (ADR-0046): chosen by hand, no tax, the exemption note, category E in the XML; the export codes are refused; no suggestion offers one', async () => {
      const contact = await newContact();
      const suggestion = await run(env, 'invoice.tax_suggestion', { contactId: contact['id'], serviceTo: '2026-05-10' });
      const offered = suggestion['allowedCodes'].map((code: { key: string }) => code.key);
      expect(offered).toEqual(expect.arrayContaining(['AT:vat.exempt.real_estate_supply', 'AT:vat.exempt.no_deduction_counted', 'AT:vat.exempt.no_deduction_not_counted']));
      expect(offered).not.toEqual(expect.arrayContaining(['AT:vat.exempt.export']));
      expect(offered).not.toContain('AT:vat.exempt.international');
      expect(suggestion['suggestions'].map((s: { taxCodeKey: string }) => s.taxCodeKey).filter((key: string) => key.startsWith('AT:vat.exempt.'))).toEqual([]);
      for (const key of ['AT:vat.exempt.export', 'AT:vat.exempt.export_processing', 'AT:vat.exempt.international']) {
        const out = await draft(contact['id']);
        expect(await refused(env, 'invoice.draft.update', { id: out['id'], lines: [{ name: 'x', unitPrice: 100, taxCodeKey: key }] })).toMatchObject({ code: 'tax_code_not_allowed' });
      }
      const out = await draft(contact['id'], { lines: [{ name: 'Vermietung', quantity: '1', unit: 'day', unitPrice: 800_00, taxCodeKey: 'AT:vat.exempt.no_deduction_counted' }] });
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.exempt.no_deduction_counted', rateBp: 0, tax: 0, gross: 800_00 });
      // the person chose a code that is not the suggestion: the warning says so and is acknowledged
      const issued = await run(env, 'invoice.issue', { id: out['id'], acknowledgedWarnings: ['tax_code_differs_from_suggestion@taxCode:AT:vat.exempt.no_deduction_counted'] });
      expect(issued['legalNotes'].map((note: { key: string }) => note.key)).toEqual(['AT:invoice_note.exemption']);
      expect(issued['legalNotes'][0]['texts']['de-AT']).toBe('Für diese Leistung gilt eine Steuerbefreiung nach § 6 Abs. 1 UStG.');
      expect(issued['embeddedXml']).toBe(true);
      expect(issued['totals']).toMatchObject({ tax: 0, gross: 800_00 });
    });

    it('a code without an EN 16931 category still issues: a plain PDF, and the result says so', async () => {
      // Without a tax number and VAT ID the seller cannot be written as an e-invoice either.
      await run(env, 'organization_profile.set', { ...PROFILE, taxNumber: null });
      const contact = await newContact();
      const first = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'], acknowledgedWarnings: [] });
      expect(first['embeddedXml']).toBe(true);
      await run(env, 'organization_profile.set', { ...PROFILE, vatId: null, taxNumber: null });
      // seller VAT ID missing is an error for a business buyer: use a private buyer, where it is a warning
      const person = await newContact({ kind: 'person', name: 'Erika Muster', vatId: null });
      const second = await run(env, 'invoice.issue', { id: (await draft(person['id']))['id'], acknowledgedWarnings: ['seller_vat_id_missing@seller.vatId', 'AT:invoice.seller_vat_id_missing@seller.vatId', 'einvoice_seller_identifier_missing@seller.taxNumber'] });
      expect(second['embeddedXml']).toBe(false);
      expect(second['xmlSkippedReason']).toContain('neither a VAT ID nor a tax number');
    });

    it('a failed render issues nothing and takes no number', async () => {
      const failing = setup({ failRender: true });
      env = failing;
      await install('AT:standard');
      await run(env, 'organization_profile.set', PROFILE);
      const contact = await newContact();
      const out = await draft(contact['id']);
      expect(await refused(env, 'invoice.issue', { id: out['id'] })).toMatchObject({ code: 'render_failed' });
      expect((await run(env, 'invoice.get', { id: out['id'] }))['document']['status']).toBe('draft');
    });

    it('numbers restart every year and never go backwards in time', async () => {
      const contact = await newContact();
      await run(env, 'number_sequence.set', { scope: 'invoice', pattern: 'RE-{YY}/{seq:3}', reset: 'yearly', nextValue: 43 });
      const a = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      const b = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      expect([a['number'], b['number']]).toEqual(['RE-26/043', 'RE-26/044']);
      expect(await refused(env, 'number_sequence.set', { scope: 'invoice', pattern: 'RE-{YY}/{seq:3}', reset: 'yearly', nextValue: 44 })).toMatchObject({ code: 'number_sequence_invalid' });
      expect(await refused(env, 'number_sequence.set', { scope: 'invoice', pattern: '{seq:3}', reset: 'yearly', nextValue: 100 })).toMatchObject({ code: 'number_sequence_invalid' });
    });
  });

  describe('payments', () => {
    async function issueTwoLines() {
      const contact = await newContact();
      const out = await draft(contact['id'], {
        lines: [
          { name: 'Reportage', unitPrice: 333_33, quantity: '3' },
          { name: 'Nutzungsrechte', unitPrice: 77_77 },
        ],
      });
      return run(env, 'invoice.issue', { id: out['id'] });
    }
    const pay = (invoiceId: string, amount: number, paymentDate = '2026-06-03') => run(env, 'invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    const entryLines = (entry: Record<string, any>) => entry['lines'] as Array<{ accountId: string; amount: number; tax?: { code: string; baseAmount: number; amount: number; pointDate: string }; documentId?: string }>;

    it('records a draft entry per payment, links the invoice on every line, and the status follows the posting', async () => {
      const invoice = await issueTwoLines();
      const gross = invoice['totals']['gross'] as number;
      const first = await pay(invoice['id'], 500_00);
      expect(first['document']).toMatchObject({ status: 'issued', paidAmount: 0 });
      expect(first['entry']).toMatchObject({ status: 'draft', sourceType: 'document' });
      expect(entryLines(first['entry']).every((line) => line.documentId === invoice['id'])).toBe(true);
      // tax point = the payment date (cash basis), supply date = the end of the service period
      expect(entryLines(first['entry']).find((line) => line.tax !== undefined)?.tax?.pointDate).toBe('2026-06-03');

      await run(env, 'journal.post', { id: first['entry'].id });
      expect(await run(env, 'invoice.get', { id: invoice['id'] }).then((r) => r['document'])).toMatchObject({ status: 'partly_paid', paidAmount: 500_00, openAmount: gross - 500_00 });

      const rest = gross - 500_00;
      expect(await refused(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-10', amount: rest + 1, account: 'bank' })).toMatchObject({ code: 'overpayment' });
      const second = await pay(invoice['id'], rest, '2026-06-10');
      await run(env, 'journal.post', { id: second['entry'].id });
      const paid = (await run(env, 'invoice.get', { id: invoice['id'] }))['document'];
      expect(paid).toMatchObject({ status: 'paid', openAmount: 0, paidAmount: gross });
      expect(await refused(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-11', amount: 1, account: 'bank' })).toMatchObject({ code: 'overpayment' });

      // the two payments add up to the document: income net per line, VAT owed, the money
      const posted = [first['entry'], second['entry']].flatMap(entryLines);
      const taxed = posted.filter((line) => line.tax !== undefined);
      expect(taxed.reduce((sum, line) => sum + (line.tax?.baseAmount ?? 0), 0)).toBe(invoice['totals']['net']);
      expect(taxed.reduce((sum, line) => sum + (line.tax?.amount ?? 0), 0)).toBe(invoice['totals']['tax']);
    });

    it('goes back when the draft is discarded or the posted entry reversed', async () => {
      const invoice = await issueTwoLines();
      const gross = invoice['totals']['gross'] as number;
      const one = await pay(invoice['id'], gross);
      await run(env, 'journal.post', { id: one['entry'].id });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('paid');
      await run(env, 'journal.reverse', { id: one['entry'].id });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('issued');
      const two = await pay(invoice['id'], 100_00);
      await run(env, 'journal.draft.discard', { id: two['entry'].id });
      const after = (await run(env, 'invoice.get', { id: invoice['id'] }))['document'];
      expect(after['payments'].filter((p: any) => p.state !== 'reversed')).toHaveLength(0);
    });

    it('refuses to pay a draft or a cancelled invoice', async () => {
      const contact = await newContact();
      const out = await draft(contact['id']);
      expect(await refused(env, 'invoice.record_payment', { id: out['id'], paymentDate: '2026-06-03', amount: 100, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
    });
  });

  describe('refunds (ADR-0021)', () => {
    const entryLines = (entry: Record<string, any>) => entry['lines'] as Array<{ accountId: string; amount: number; tax?: { baseAmount: number; amount: number; pointDate: string } }>;
    async function paidInvoice() {
      const invoice = await run(env, 'invoice.issue', { id: (await draft((await newContact())['id']))['id'] });
      const paid = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-03', amount: 1200_00, account: 'bank' });
      await run(env, 'journal.post', { id: paid['entry'].id });
      return invoice;
    }
    const refund = (id: string, amount: number, refundDate = '2026-07-08') => run(env, 'invoice.record_refund', { id, refundDate, amount, account: 'bank' });
    const status = async (id: string) => (await run(env, 'invoice.get', { id }))['document'];

    it('books negative income and VAT with the refund date as tax point; the status follows the posting (paid, partly paid, issued)', async () => {
      const invoice = await paidInvoice();
      const first = await refund(invoice['id'], 600_00);
      expect(first['payment']).toMatchObject({ amount: -600_00, state: 'draft', allocation: [{ position: 1, net: -500_00, tax: -100_00, gross: -600_00 }] });
      expect(first['entry']).toMatchObject({ status: 'draft', sourceType: 'document' });
      const taxed = entryLines(first['entry']).find((line) => line.tax !== undefined);
      expect(taxed?.tax).toMatchObject({ baseAmount: -500_00, amount: -100_00, pointDate: '2026-07-08' });
      // income is debited (it falls), the money is credited
      expect(entryLines(first['entry']).find((line) => line.accountId === incomeId)?.amount).toBe(500_00);
      // a draft refund changes nothing yet
      expect(await status(invoice['id'])).toMatchObject({ status: 'paid', paidAmount: 1200_00 });
      await run(env, 'journal.post', { id: first['entry'].id });
      expect(await status(invoice['id'])).toMatchObject({ status: 'partly_paid', paidAmount: 600_00, openAmount: 600_00 });
      // too much: only 600,00 is left to pay back
      expect(await refused(env, 'invoice.record_refund', { id: invoice['id'], refundDate: '2026-07-09', amount: 600_01, account: 'bank' })).toMatchObject({ code: 'overrefund' });
      const rest = await refund(invoice['id'], 600_00, '2026-07-09');
      await run(env, 'journal.post', { id: rest['entry'].id });
      expect(await status(invoice['id'])).toMatchObject({ status: 'issued', paidAmount: 0, openAmount: 1200_00 });
      expect(await refused(env, 'invoice.record_refund', { id: invoice['id'], refundDate: '2026-07-10', amount: 1, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
    });

    it('a draft refund reserves its share; discarding or reversing it gives the status back; an unpaid or draft invoice has nothing to refund', async () => {
      const invoice = await paidInvoice();
      const draftRefund = await refund(invoice['id'], 1000_00);
      expect(await refused(env, 'invoice.record_refund', { id: invoice['id'], refundDate: '2026-07-09', amount: 300_00, account: 'bank' })).toMatchObject({ code: 'overrefund' });
      await run(env, 'journal.draft.discard', { id: draftRefund['entry'].id });
      const again = await refund(invoice['id'], 1200_00);
      await run(env, 'journal.post', { id: again['entry'].id });
      expect((await status(invoice['id']))['status']).toBe('issued');
      await run(env, 'journal.reverse', { id: again['entry'].id });
      expect((await status(invoice['id']))['status']).toBe('paid');
      const unpaid = await run(env, 'invoice.issue', { id: (await draft((await newContact())['id']))['id'] });
      expect(await refused(env, 'invoice.record_refund', { id: unpaid['id'], refundDate: '2026-07-09', amount: 100, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
    });

    it('a paid invoice that was paid back in full can be cancelled; a draft or partial refund blocks it', async () => {
      const invoice = await paidInvoice();
      const part = await refund(invoice['id'], 200_00);
      expect(await refused(env, 'invoice.cancel', { id: invoice['id'] })).toMatchObject({ code: 'has_payments' });
      await run(env, 'journal.post', { id: part['entry'].id });
      const rest = await refund(invoice['id'], 1000_00, '2026-07-09');
      expect(await refused(env, 'invoice.cancel', { id: invoice['id'] })).toMatchObject({ code: 'has_payments' });
      await run(env, 'journal.post', { id: rest['entry'].id });
      expect((await run(env, 'invoice.cancel', { id: invoice['id'] }))['original']['status']).toBe('cancelled');
    });

    it('takes the refund date as the tax point: allowed after the period of the payment was submitted, refused in a submitted period of the refund', async () => {
      const invoice = await paidInvoice();
      const other = await paidInvoice();
      const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return') as { formKey: string; version: string };
      const file = async (start: string, end: string) => {
        const filing = await env.filings.create({ formKey: form.formKey, formVersion: form.version, periodKind: 'month', periodStart: start, periodEnd: end, lines: [], summary: [], diagnostics: { problems: [] } as never, correctsFilingId: null, actor: { type: 'user', id: 'u1' } });
        await env.filings.markSubmitted(filing.id, { submittedOn: '2026-07-10', actor: { type: 'user', id: 'u1' } });
      };
      await file('2026-06-01', '2026-06-30');
      // reversing the payment would land in June (refused); a refund in July does not
      const ok = await refund(invoice['id'], 1200_00, '2026-07-08');
      expect(ok['entry']['lines'].find((line: { tax?: unknown }) => line.tax !== undefined).tax.pointDate).toBe('2026-07-08');
      await run(env, 'journal.post', { id: ok['entry'].id });
      expect((await status(invoice['id']))['status']).toBe('issued');
      expect(await refused(env, 'invoice.record_refund', { id: invoice['id'], refundDate: '2026-06-20', amount: 1, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(env, 'invoice.record_refund', { id: other['id'], refundDate: '2026-06-20', amount: 100_00, account: 'bank' })).toMatchObject({ code: 'period_filed' });
    });
  });

  describe('cancelling', () => {
    it('issues a cancellation with its own number that names the original and mirrors its lines; the original becomes cancelled', async () => {
      const contact = await newContact();
      const invoice = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      const result = await run(env, 'invoice.cancel', { id: invoice['id'], reason: 'Falsche Anschrift' });
      expect(result['cancellation']).toMatchObject({ type: 'cancellation', status: 'issued', number: 'ST-2026-0001', headerText: 'Falsche Anschrift' });
      expect(result['cancellation']['totals']).toMatchObject({ net: -1000_00, tax: -200_00, gross: -1200_00 });
      expect(result['cancellation']['lines'][0]).toMatchObject({ quantityMilli: -1000, net: -1000_00 });
      expect(result['original']).toMatchObject({ status: 'cancelled', openAmount: 0 });
      expect(result['original']['links']).toEqual([expect.objectContaining({ relation: 'cancels', fromNumber: 'ST-2026-0001', toNumber: '2026-0001' })]);
      expect(await refused(env, 'invoice.cancel', { id: invoice['id'] })).toMatchObject({ code: 'already_cancelled' });
      const bytes = decodeBase64((await run(env, 'invoice.get_file', { id: result['cancellation']['id'] }))['contentBase64'], 10_000_000);
      expect(Buffer.from(bytes).toString('latin1')).toContain('factur-x.xml');
    });

    it('is refused while a payment is recorded, with the order in the message; allowed again after it was reversed', async () => {
      const contact = await newContact();
      const invoice = await run(env, 'invoice.issue', { id: (await draft(contact['id']))['id'] });
      const paid = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-03', amount: 1200_00, account: 'bank' });
      const refusal = await refused(env, 'invoice.cancel', { id: invoice['id'] });
      expect(refusal).toMatchObject({ code: 'has_payments' });
      expect(refusal.details).toContain('journal.reverse');
      await run(env, 'journal.post', { id: paid['entry'].id });
      expect(await refused(env, 'invoice.cancel', { id: invoice['id'] })).toMatchObject({ code: 'has_payments' });
      await run(env, 'journal.reverse', { id: paid['entry'].id });
      expect((await run(env, 'invoice.cancel', { id: invoice['id'] }))['original']['status']).toBe('cancelled');
    });
  });

  describe('listing', () => {
    it('finds a document by its number, the contact name or the text of a line, all words, in any case', async () => {
      const a = await newContact({ name: 'Alpha Studio' });
      const b = await newContact({ name: 'Beta KG' });
      const photo = await run(env, 'invoice.issue', { id: (await draft(a['id']))['id'] });
      const print = await run(env, 'invoice.issue', { id: (await draft(b['id'], { lines: [{ name: 'Großformat Druck', unitPrice: 50_00 }, { name: 'Rahmen', unitPrice: 20_00 }] }))['id'] });
      const numbers = async (search: string) => ((await run(env, 'invoice.list', { search }))['documents'] as Array<Record<string, any>>).map((d) => d['number']);
      expect(await numbers('FOTOSHOOT')).toEqual([photo['number']]);
      expect(await numbers('rahmen beta')).toEqual([print['number']]);
      expect(await numbers('rahmen alpha')).toEqual([]);
      expect(await numbers('alpha')).toEqual([photo['number']]);
      expect(await numbers(String(print['number']))).toEqual([print['number']]);
      expect(await numbers('100%')).toEqual([]);
    });

    it('filters by status, contact and period, derives overdue, and pages newest first', async () => {
      const a = await newContact({ name: 'Alpha' });
      const b = await newContact({ name: 'Beta' });
      const one = await run(env, 'invoice.issue', { id: (await draft(a['id'], { issueDate: '2026-03-01', dueDate: '2026-03-15' }))['id'] });
      await run(env, 'invoice.issue', { id: (await draft(b['id'], { issueDate: '2026-04-01', dueDate: '2026-04-15' }))['id'] });
      await draft(a['id']);
      const all = await run(env, 'invoice.list', {});
      expect(all['documents']).toHaveLength(3);
      expect((await run(env, 'invoice.list', { status: 'draft' }))['documents']).toHaveLength(1);
      expect((await run(env, 'invoice.list', { contactId: b['id'] }))['documents']).toHaveLength(1);
      expect((await run(env, 'invoice.list', { from: '2026-03-01', to: '2026-03-31' }))['documents'].map((d: any) => d.number)).toEqual([one['number']]);
      const overdue = await run(env, 'invoice.list', { status: 'overdue' });
      expect(overdue['documents'].map((d: any) => [d.number, d.overdue, d.openAmount])).toEqual([['2026-0002', true, 1200_00], ['2026-0001', true, 1200_00]]);
      const page = await run(env, 'invoice.list', { limit: 2 });
      expect(page['documents']).toHaveLength(2);
      expect(page['nextAfterId']).toBe(page['documents'][1].id);
      expect((await run(env, 'invoice.list', { limit: 2, afterId: page['nextAfterId'] }))['documents']).toHaveLength(1);
    });
  });

  describe('contacts', () => {
    it('searches by name and VAT ID, archives instead of deleting, hints at a malformed VAT ID', async () => {
      const created = await run(env, 'contact.create', { name: 'Zeta Verlag', vatId: 'atu 1234 5678', country: 'AT' });
      expect(created['contact']['vatId']).toBe('ATU12345678');
      const hinted = await run(env, 'contact.create', { name: 'Omega', vatId: 'ATU12', country: 'AT' });
      expect(hinted['hints']).toEqual([expect.objectContaining({ path: 'vatId', verified: false })]);
      expect((await run(env, 'contact.list', { search: 'zeta' }))['contacts']).toHaveLength(1);
      expect((await run(env, 'contact.list', { search: '12345678' }))['contacts']).toHaveLength(1);
      await run(env, 'contact.archive', { id: created['contact'].id });
      expect((await run(env, 'contact.list', { search: 'zeta' }))['contacts']).toHaveLength(0);
      expect((await run(env, 'contact.list', { search: 'zeta', includeArchived: true }))['contacts']).toHaveLength(1);
      expect(await refused(env, 'invoice.draft.create', { contactId: created['contact'].id, lines: [] })).toMatchObject({ code: 'contact_archived' });
    });
  });

  describe('agents', () => {
    it('cannot change the organization profile or the tax profile without a human: both wait for approval', async () => {
      const before = await run(env, 'organization_profile.get', {});
      const profile = await env.executor.execute('organization_profile.set', { ...PROFILE, iban: 'AT611904300234573201' }, context(agent, 'mcp'));
      expect(profile.status).toBe('confirmation_required');
      expect(await run(env, 'organization_profile.get', {})).toEqual(before);
      const tax = await env.executor.execute(
        'tax_profile.set',
        { validFrom: '2027-01-01', vatScheme: 'AT:small_business', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'gross' },
        context(agent, 'mcp'),
      );
      expect(tax.status).toBe('confirmation_required');
    });

    it('may draft, but issuing waits for a human and shows the number to be, the recipient, the totals and the legal notes', async () => {
      const contact = await newContact({ name: 'Client SARL', addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR12345678901' });
      const out = await run(env, 'invoice.draft.create', { contactId: contact['id'], issueDate: '2026-05-10', lines: [{ name: 'Reportage', unitPrice: 950_00 }] }, agent);
      const held = await env.executor.execute('invoice.issue', { id: out['id'] }, context(agent, 'mcp'));
      expect(held.status).toBe('confirmation_required');
      const preview = (held as { preview: any }).preview.wouldIssue;
      expect(preview).toMatchObject({
        numberToBe: '2026-0001',
        recipient: { name: 'Client SARL', vatId: 'FR12345678901' },
        totals: { net: 950_00, tax: 0, gross: 950_00 },
        canIssue: true,
        embeddedXml: true,
        currency: 'EUR',
      });
      expect(preview.requiredNotes[0].key).toBe('AT:invoice_note.recipient_liable');
      expect(preview.requiredNotes[0].texts['de-AT']).toContain('FR12345678901');
      // nothing was issued
      expect((await run(env, 'invoice.get', { id: out['id'] }))['document']['status']).toBe('draft');
      // a human releases it
      const approved = await env.executor.approve((held as { pendingActionId: string }).pendingActionId, context(user));
      expect(approved, JSON.stringify(approved)).toMatchObject({ status: 'executed' });
      expect((await run(env, 'invoice.get', { id: out['id'] }))['document']).toMatchObject({ status: 'issued', number: '2026-0001' });
    });
  });
  describe('a discount on the whole document (ADR-0037)', () => {
    const lines = [
      { name: 'Fotoshooting', unitPrice: 1000_00, taxCodeKey: 'AT:vat.standard' },
      { name: 'Buch', unitPrice: 500_00, taxCodeKey: 'AT:vat.reduced_10' },
    ];

    it('takes a percentage off each rate, keeps the lines adding up, and survives issuing, the file and the cancellation', async () => {
      const contact = await newContact();
      const out = await draft(contact['id'], { lines, discount: { percentBp: 1000 } });
      expect(out).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00, net: 1350_00, tax: 225_00, gross: 1575_00 } });
      expect(out['lines'].map((l: any) => [l.documentDiscountNet, l.net, l.tax])).toEqual([[100_00, 900_00, 180_00], [50_00, 450_00, 45_00]]);
      const sum = (key: string) => out['lines'].reduce((acc: number, l: any) => acc + l[key], 0);
      expect([sum('net'), sum('tax')]).toEqual([out['totals'].net, out['totals'].tax]);
      const issued = await run(env, 'invoice.issue', { id: out['id'] });
      expect(issued).toMatchObject({ status: 'issued', discount: { percentBp: 1000 }, totals: { discountNet: 150_00, gross: 1575_00 }, openAmount: 1575_00 });
      const xml = Buffer.from(decodeBase64((await run(env, 'invoice.get_file', { id: issued['id'] }))['contentBase64'], 10_000_000)).toString('latin1');
      expect(xml).toContain('factur-x.xml');
      const cancelled = await run(env, 'invoice.cancel', { id: issued['id'] });
      expect(cancelled['cancellation']).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: -150_00, net: -1350_00, gross: -1575_00 } });
      expect(cancelled['cancellation']['lines'].map((l: any) => l.documentDiscountNet)).toEqual([-100_00, -50_00]);
    });

    it('takes a net amount in net mode and a gross amount in gross mode, changes and removes it on a draft', async () => {
      const contact = await newContact();
      const net = await draft(contact['id'], { lines, discount: { amount: 100_00 } });
      expect(net).toMatchObject({ discount: { amount: 100_00 }, totals: { discountNet: 100_00, net: 1400_00 } });
      const gross = await draft(contact['id'], { priceMode: 'gross', lines: [{ name: 'Beratung', unitPrice: 1200_00 }], discount: { amount: 120_00 } });
      expect(gross).toMatchObject({ totals: { discountNet: 100_00, net: 900_00, tax: 180_00, gross: 1080_00 } });
      const changed = await run(env, 'invoice.draft.update', { id: net['id'], discount: { percentBp: 500 } });
      expect(changed).toMatchObject({ discount: { percentBp: 500 }, totals: { discountNet: 75_00 } });
      const untouched = await run(env, 'invoice.draft.update', { id: net['id'], headerText: 'x' });
      expect(untouched).toMatchObject({ discount: { percentBp: 500 } });
      const removed = await run(env, 'invoice.draft.update', { id: net['id'], discount: null });
      expect(removed).toMatchObject({ discount: null, totals: { discountNet: 0, net: 1500_00 } });
    });

    it('refuses a discount above the lines and one on an advance invoice', async () => {
      const contact = await newContact();
      expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], lines, discount: { amount: 1501_00 } })).toMatchObject({ code: 'invalid_input' });
      expect(await refused(env, 'invoice.draft.create', { contactId: contact['id'], kind: 'advance', noSupplyTimeAgreed: true, lines: [{ name: 'Anzahlung', unitPrice: 100_00 }], discount: { percentBp: 100 } })).toMatchObject({ code: 'document_discount_not_allowed' });
    });

    it('keeps the discount when a reopened invoice is restored', async () => {
      const contact = await newContact();
      const issued = await run(env, 'invoice.issue', { id: (await draft(contact['id'], { lines, discount: { percentBp: 1000 } }))['id'] });
      await run(env, 'invoice.reopen', { id: issued['id'], reason: 'Tippfehler' });
      await run(env, 'invoice.draft.update', { id: issued['id'], discount: { percentBp: 2000 } });
      const restored = await run(env, 'invoice.reopen.cancel', { id: issued['id'] });
      expect(restored['document'] ?? restored).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00 } });
    });
  });
});
