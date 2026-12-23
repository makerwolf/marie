/**
 * Applying the contacts (ADR-0022, section 3, "Contacts") through the command layer with in-memory stores and a toy country:
 * they are made in every real run as ordinary contacts, a second run changes nothing, a newer export adds contacts and overwrites
 * none (a person may have edited them), a refusal is counted and the run goes on, and a contact that exists in MARIE already is
 * never touched or merged.
 */
import {
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type ExecutionResult,
  type UnitOfWork,
} from '@marie/core';
import { NO_INVOICING, OutsideKnowledgeError, type CountryModule, type SourceRef } from '@marie/country-api';
import { FILE_ACCESS_LOG, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore } from '@marie/files';
import { ARCHIVED_INVOICE_STORE, createInMemoryArchive, registerArchiveCommands, CONTACT_STORE, DOCUMENT_STORE, registerContactImportCommands, registerMasterDataCommands } from '@marie/invoicing';
import {
  FILING_STORE,
  InMemoryFilingRepository,
  InMemoryImportRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  IMPORT_STORE,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerImportCommands,
  registerLedgerCommands,
  registerTaxProfileCommands,
  registerVatReturnCommands,
} from '@marie/ledger';
import { InMemoryReceiptRepository, RECEIPT_STORE, registerReceiptCommands } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { inMemoryInvoicing, toyContactChecks, toyIdentifiers } from './contact-testing.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { applyPlan, type RunnerPorts } from './runner.js';
import { FIXTURE_SECRETS, fileChecksOf, syntheticExport, toExportData, type ExportBuilder, type SyntheticExport } from './testing.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const source: SourceRef = { citation: 'toy', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false };

/** A country that is not any real one. */
const toy: CountryModule = {
  meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2024-01-01', knowledgeUntil: '2030-12-31' },
  taxProfile: { schemes: () => [{ key: 'XX:standard', chargesVat: true, mayDeductInputVat: true, source }] },
  tax: {
    codes: () => [],
    taxPointDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
    resolve: NO_INVOICING.resolve,
    rateDate: (input) => ({ date: input.paymentDate, assumed: false, source }),
  },
  chart: { template: () => [], systemAccounts: () => ({}) },
  forms: {
    lineLabels: () => ({}),
    dueDate: () => undefined,
    versions: (date) => {
      if (date < '2024-01-01') throw new OutsideKnowledgeError('XX', date, '2024-01-01', '2030-12-31');
      return [{ formKey: 'XX:vat', version: '1', purpose: 'periodic_vat_return', validFrom: '2024-01-01', validTo: null, status: 'published', source }] as never;
    },
    finalize: () => ({ lines: [], problems: [], summary: [] }),
    exportFile: () => {
      throw new Error('not needed');
    },
  },
  thresholds: { monitors: () => [], evaluate: () => undefined },
  invoiceRules: NO_INVOICING.invoiceRules, identifiers: toyIdentifiers, invoiceTexts: NO_INVOICING.invoiceTexts,
  retention: { retainUntil: (_type, relatesTo) => `${Number(relatesTo.slice(0, 4)) + 7}-12-31` },
  conformance: { fixtures: () => [] },
};

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'import:write', 'receipts:read', 'receipts:write', 'files:read', 'audit:read', 'filings:write', 'contacts:read', 'contacts:write']);
const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
const context = (): CommandContext => ({ actor: user, channel: 'job', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup() {
  const filings = new InMemoryFilingRepository();
  const ledger = new InMemoryLedgerRepository(filings);
  const receipts = new InMemoryReceiptRepository(ledger);
  const imports = new InMemoryImportRepository();
  const archive = createInMemoryArchive();
  const { contacts, documents } = inMemoryInvoicing();
  const audit = new InMemoryAuditLog();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) =>
      work({
        audit,
        pending: new InMemoryPendingActionStore(),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, ledger],
          [FILING_STORE, filings],
          [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
          [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
          [RECEIPT_STORE, receipts],
          [IMPORT_STORE, imports],
          [CONTACT_STORE, contacts],
          [DOCUMENT_STORE, documents],
          [ARCHIVED_INVOICE_STORE, archive],
          [FILE_STORE, new InMemoryFileStore()],
          [FILE_ACCESS_LOG, new InMemoryFileAccessLog()],
        ]),
        newId: () => crypto.randomUUID(),
        actAs: () => undefined,
      }),
  };
  const countries = new CountryRegistry();
  countries.register(toy);
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerVatReturnCommands(registry, countries);
  registerReceiptCommands(registry, countries);
  registerImportCommands(registry);
  registerArchiveCommands(registry, countries);
  registerMasterDataCommands(registry, countries);
  registerContactImportCommands(registry, countries);
  const executor = new CommandExecutor({ registry, unitOfWork });
  return { imports, contacts, audit, executor };
}
type Env = ReturnType<typeof setup>;

const planOf = (exported: SyntheticExport): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26', contactChecks: toyContactChecks });

const portsOf = (env: Env, exported: SyntheticExport, wrap: (name: string, input: unknown, run: () => Promise<ExecutionResult>) => Promise<ExecutionResult> = (_name, _input, run) => run()): RunnerPorts => ({
  execute: (name, input) => wrap(name, input, () => env.executor.execute(name, input, context())),
  readFile: async (name) => {
    const bytes = exported.files.get(name);
    if (bytes === undefined) throw new Error('no such file');
    return bytes;
  },
});

const call = async (env: Env, name: string, input: unknown = {}): Promise<Record<string, any>> => {
  const result = await env.executor.execute(name, input, context());
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
const contactsOf = async (env: Env): Promise<Array<Record<string, any>>> => (await call(env, 'contact.list', { includeArchived: true, limit: 200 }))['contacts'];
const named = async (env: Env, name: string): Promise<Record<string, any>> => {
  const found = (await contactsOf(env)).find((contact) => contact['name'] === name);
  if (found === undefined) throw new Error('no such contact');
  return found;
};
const refs = async (env: Env): Promise<Array<Record<string, any>>> => (await call(env, 'import.list_refs', { sourceSystem: 'sevdesk', sourceKind: 'contact' }))['references'];
const codes = (problems: ReadonlyArray<{ reason: string; kind: string; count: number }>): string[] => problems.filter((problem) => problem.kind === 'contact').map((problem) => `${problem.reason}:${problem.count}`);

describe('the first run', () => {
  it('makes the contacts the plan has, as ordinary contacts, with an external reference that holds the customer number', async () => {
    const env = setup();
    const exported = syntheticExport();
    const log: string[] = [];
    const applied = await applyPlan(planOf(exported), portsOf(env, exported), { log: (line) => log.push(line) });
    expect(applied.contacts).toEqual({ created: 4, existing: 0 });
    expect(applied.contactDetails).toEqual({ persons: 1, addresses: 0, eInvoiceAddresses: 0, buyerReferences: 0 });
    expect(log.filter((line) => line.startsWith('contacts:'))).toEqual(['contacts: 4 created, 0 already there']);

    const all = await contactsOf(env);
    expect(all.map((contact) => contact['name']).sort()).toEqual(['Quark Einzel e.U.', 'Quark Zwilling OG', 'Quark Zwilling OG', 'Thud Handels GmbH']);
    const organisation = await named(env, 'Thud Handels GmbH');
    expect(organisation).toMatchObject({
      kind: 'company',
      isBusiness: true,
      addressLine1: 'Blorp Gasse 3',
      addressLine2: null,
      postalCode: '4020',
      city: 'Linz',
      // the country is not guessed
      country: null,
      email: 'office@thud-handels.example',
      phone: '+43 732 55 55 55',
      vatId: 'ATU55667788',
      defaultPaymentDays: 14,
      isCustomer: true,
      isSupplier: false,
      archivedAt: null,
    });
    // the person is a contact person of its organisation; the contact whose VAT number the check refused has none
    expect((await call(env, 'contact.get', { id: organisation['id'] }))['persons']).toMatchObject([{ name: 'Wibble Zork', email: null }]);
    expect(await named(env, 'Quark Einzel e.U.')).toMatchObject({ vatId: null });
    // twins: both are there, nothing is merged
    expect(all.filter((contact) => contact['name'] === 'Quark Zwilling OG')).toHaveLength(2);

    // one reference per contact: kind contact, target type contact, the customer number as its number, a fingerprint of the source row
    const references = await refs(env);
    expect(references).toHaveLength(4);
    for (const reference of references) expect(reference).toMatchObject({ sourceSystem: 'sevdesk', sourceKind: 'contact', targetType: 'contact' });
    expect(references.map((reference) => reference['sourceNumber']).sort()).toEqual(['KD-9001', 'KD-9004', 'KD-9005', 'KD-9006']);
    expect(references.every((reference) => /^[0-9a-f]{64}$/.test(reference['sourceFingerprint']))).toBe(true);
    expect(new Set(references.map((reference) => reference['targetId'])).size).toBe(4);
  });

  it('counts the reason codes: flagged and skipped, as counts only', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    const applied = await applyPlan(plan, portsOf(env, exported));
    expect(codes(buildReport(plan, 'applied', applied).problems)).toEqual([
      'contact_country_unresolved:5',
      'contact_name_missing:1',
      'contact_name_shared:2',
      'contact_person_entry:1',
      'contact_vat_id_refused:1',
      'contact_vat_id_shared:2',
    ]);
    const text = formatReport(buildReport(plan, 'applied', applied));
    expect(text).toContain('contacts: 4 created, 0 already there');
    expect(text).toContain('contact persons added: 1 persons, 0 further addresses');
  });

  it('are ordinary: editable, archivable, found by search, usable like any contact', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const organisation = await named(env, 'Thud Handels GmbH');
    const { id, createdAt: _c, updatedAt: _u, archivedAt: _a, ...fields } = organisation;
    const updated = await call(env, 'contact.update', { id, ...fields, name: 'Thud Handels AG', country: 'XX', vatId: 'XX12345678' });
    expect(updated['contact']).toMatchObject({ name: 'Thud Handels AG', country: 'XX', vatId: 'XX12345678' });
    expect((await call(env, 'contact.archive', { id }))['archivedAt']).not.toBeNull();
    expect((await call(env, 'contact.archive', { id, archived: false }))['archivedAt']).toBeNull();
    expect(((await call(env, 'contact.list', { search: 'Quark' }))['contacts'] as unknown[]).length).toBe(3);
  });

  it('passes the same checks as contact.create: the contact is the one contact.create makes from the same fields', async () => {
    const env = setup();
    const fields = { kind: 'company', name: 'Thud Handels GmbH', addressLine1: 'Blorp Gasse 3', vatId: 'atu 5566 7788', email: 'office@thud-handels.example' };
    const created = (await call(env, 'contact.create', fields))['contact'];
    const imported = (await call(env, 'contact.import', { ...fields, sourceSystem: 'sevdesk', sourceKind: 'contact', sourceId: '1' }))['contact'];
    const strip = ({ id: _i, createdAt: _c, updatedAt: _u, ...rest }: Record<string, any>) => rest;
    expect(strip(imported)).toEqual(strip(created));
    // a value contact.create refuses is refused by contact.import (a country is two upper-case letters; a name is needed)
    for (const bad of [{ country: 'xx' }, { name: '' }, { defaultPaymentDays: 400 }, { isBusiness: 'yes' }]) {
      const result = await env.executor.execute('contact.import', { ...fields, ...bad, sourceSystem: 'sevdesk', sourceKind: 'contact', sourceId: '2' }, context());
      expect(result.status, JSON.stringify(bad)).toBe('rejected');
    }
    expect(await refs(env)).toHaveLength(1);
  });
});

describe('a second run, and a newer export', () => {
  it('a second run makes nothing and changes nothing', async () => {
    const env = setup();
    const exported = syntheticExport();
    await applyPlan(planOf(exported), portsOf(env, exported));
    const before = await contactsOf(env);
    const events = env.audit.events(ORG).length;
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.contacts).toEqual({ created: 0, existing: 4 });
    expect(await contactsOf(env)).toEqual(before);
    expect(await refs(env)).toHaveLength(4);
    expect(second.contactDetails).toBeUndefined();
    expect(codes(second.problems).filter((code) => code.startsWith('contact_source_changed'))).toEqual([]);
    // the only commands that wrote: its own run record
    expect(env.audit.events(ORG).slice(events).map((event) => event.command)).toEqual(['import.start_run', 'import.finish_run']);
  });

  it('adds the new contacts of a newer export, does not overwrite one that was edited, and counts the changed source rows', async () => {
    const env = setup();
    const first = syntheticExport();
    await applyPlan(planOf(first), portsOf(env, first));
    // a person edits a contact in MARIE
    const organisation = await named(env, 'Thud Handels GmbH');
    const { id, createdAt: _c, updatedAt: _u, archivedAt: _a, ...fields } = organisation;
    await call(env, 'contact.update', { id, ...fields, name: 'Thud Handels AG', phone: '+43 1 234' });
    // the newer export: the same contacts, the e-mail of 901 changed, the person 902 unchanged, and a new contact 907
    const newer = syntheticExport((b: ExportBuilder) => {
      b.contact({ id: 907, name: 'Fizz Neukunde GmbH', customerNumber: 'KD-9007', vatNumber: 'ATU77889900' });
      for (const row of b.resources.contacts as Array<Record<string, unknown>>) if (row['id'] === '901') row['vatNumber'] = 'ATU55667799';
    });
    const second = await applyPlan(planOf(newer), portsOf(env, newer));
    expect(second.contacts).toEqual({ created: 1, existing: 4 });
    expect(codes(second.problems)).toContain('contact_source_changed:1');
    expect(codes(second.problems)).not.toContain('contact_vat_id_refused:2');
    // nothing was overwritten
    const kept = (await contactsOf(env)).find((contact) => contact['id'] === id);
    expect(kept).toMatchObject({ name: 'Thud Handels AG', phone: '+43 1 234', vatId: 'ATU55667788' });
    expect(await named(env, 'Fizz Neukunde GmbH')).toMatchObject({ vatId: 'ATU77889900' });
    expect(await refs(env)).toHaveLength(5);
    // the reference keeps the fingerprint of the row it was made from, so the changed row is counted in every later run too
    const third = await applyPlan(planOf(newer), portsOf(env, newer));
    expect(third.contacts).toEqual({ created: 0, existing: 5 });
    expect(codes(third.problems)).toContain('contact_source_changed:1');
  });
});

describe('what goes wrong', () => {
  it('a refusal is counted by its code, the run goes on, and no year is left open for it', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    // a contact that contact.create would refuse (a postal code longer than MARIE stores)
    const broken: ImportPlan = { ...plan, contacts: plan.contacts.map((contact) => (contact.sourceId === '905' ? { ...contact, postalCode: '1'.repeat(30) } : contact)) };
    const applied = await applyPlan(broken, portsOf(env, exported));
    expect(applied.contacts).toEqual({ created: 3, existing: 0 });
    const refused = applied.problems.filter((problem) => problem.reason.startsWith('rejected:'));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ kind: 'contact', count: 1 });
    expect(refused[0]?.reason).toMatch(/^rejected:[a-z_]+$/);
    // the years are closed as they would be without the contact
    expect(applied.yearsClosed).toEqual([2023, 2024, 2025]);
    expect(applied.yearsLeftOpen).toEqual([]);
    expect(applied.problems.some((problem) => problem.reason === 'year_left_open' || problem.reason === 'dependency_failed')).toBe(false);
    // a later run with the cause removed makes it
    const later = await applyPlan(plan, portsOf(env, exported));
    expect(later.contacts).toEqual({ created: 1, existing: 3 });
  });

  it('a run interrupted while the contacts are made continues where it stopped', async () => {
    const env = setup();
    const exported = syntheticExport();
    let seen = 0;
    const failing = portsOf(env, exported, async (name, _input, run) => {
      if (name === 'contact.import' && (seen += 1) === 3) throw new Error('the connection went away');
      return run();
    });
    await expect(applyPlan(planOf(exported), failing)).rejects.toThrow();
    expect(await contactsOf(env)).toHaveLength(2);
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.contacts).toEqual({ created: 2, existing: 2 });
    expect(await contactsOf(env)).toHaveLength(4);
    expect(await refs(env)).toHaveLength(4);
  });

  it('a contact that exists in MARIE already is never touched or merged; one with the same VAT number is flagged and the planned one is made all the same', async () => {
    const env = setup();
    const own = (await call(env, 'contact.create', { kind: 'company', name: 'Thud Handels GmbH', vatId: 'ATU55667788', email: 'mine@example.test', notes: 'my own' }))['contact'];
    const other = (await call(env, 'contact.create', { kind: 'company', name: 'Quark Zwilling OG', vatId: 'ATU1' }))['contact'];
    const exported = syntheticExport();
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.contacts).toEqual({ created: 4, existing: 0 });
    expect(codes(applied.problems)).toContain('contact_matches_existing:1');
    const all = await contactsOf(env);
    expect(all).toHaveLength(6);
    // the two that were there are as they were
    expect(all.find((contact) => contact['id'] === own['id'])).toEqual(own);
    expect(all.find((contact) => contact['id'] === other['id'])).toEqual(other);
    // and have no reference: they were not imported
    expect((await refs(env)).map((reference) => reference['targetId'])).not.toContain(own['id']);
    // the flag is said once: a second run does not say it again
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(codes(second.problems)).not.toContain('contact_matches_existing:1');
  });
});

describe('what a run says about contacts', () => {
  it('holds no name, address, e-mail, phone number, VAT number or customer number: not in the report, not on the console, not in the run record', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    const log: string[] = [];
    const applied = await applyPlan(plan, portsOf(env, exported), { log: (line) => log.push(line) });
    const [run] = (await call(env, 'import.list_runs', {}))['runs'];
    const report = buildReport(plan, 'applied', applied);
    const everything = [formatReport(buildReport(plan, 'dry_run')), formatReport(report), JSON.stringify(report), log.join('\n'), JSON.stringify(run.counts)].join('\n');
    for (const secret of [...FIXTURE_SECRETS, 'Fizz Neukunde GmbH']) expect(everything, secret).not.toContain(secret);
    for (const contact of plan.contacts) expect(everything).not.toContain(contact.fingerprint);
    expect(run.counts.contacts).toEqual({ created: 4, existing: 0 });
  });

  it('a dry run writes nothing of the contacts', async () => {
    const env = setup();
    const exported = syntheticExport();
    const plan = planOf(exported);
    expect(buildReport(plan, 'dry_run').planned.contacts).toBe(4);
    expect(await contactsOf(env)).toEqual([]);
    expect(await refs(env)).toEqual([]);
  });
});

describe('contact persons and further addresses (ADR-0071)', () => {
  const extend = (b: ExportBuilder): void => {
    b.wayKey(2, 'Arbeit', 'COMM_WAY_KEY_WORK').wayKey(8, 'Rechnungsadresse', 'COMM_WAY_KEY_INVOICE_ADDRESS');
    b.way(901, { type: 'EMAIL', value: 'rechnung@thud.example', key: 8 });
    b.way(901, { type: 'EMAIL', value: 'werk@thud.example', key: 2 });
    b.way(902, { type: 'EMAIL', value: 'wibble@thud.example', key: 2 });
    for (const row of b.resources.contacts as Array<Record<string, unknown>>) if (row['id'] === '901') row['buyerReference'] = 'KST 7';
  };
  const organisationOf = async (env: Env): Promise<Record<string, any>> => call(env, 'contact.get', { id: (await named(env, 'Thud Handels GmbH'))['id'] });
  const rows = (found: Record<string, any>) => (found['persons'] as Array<Record<string, any>>).map((person) => [person['name'], person['department'], person['email']]);

  it('a first run sets the fields, makes the entries, and a second run adds nothing, also after an entry was deleted', async () => {
    const env = setup();
    const exported = syntheticExport(extend);
    const first = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(first.contactDetails).toEqual({ persons: 1, addresses: 1, eInvoiceAddresses: 0, buyerReferences: 0 });
    const found = await organisationOf(env);
    expect(found['contact']).toMatchObject({ eInvoiceAddress: 'rechnung@thud.example', eInvoiceAddressScheme: 'EM', buyerReference: 'KST 7' });
    expect(rows(found)).toEqual(expect.arrayContaining([['Wibble Zork', null, 'wibble@thud.example'], [null, 'Arbeit', 'werk@thud.example']]));
    // the audit log of the addition holds no name and no address
    const event = env.audit.events(ORG).find((candidate) => candidate.command === 'import.add_contact_details');
    expect(JSON.stringify(event)).not.toMatch(/Wibble|@/u);
    await call(env, 'contact_person.delete', { id: (found['persons'] as Array<{ id: string }>)[0]?.id });
    const second = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(second.contactDetails).toBeUndefined();
    expect((await organisationOf(env))['persons']).toHaveLength(1);
  });

  it('after a run of before (the person is a contact of its own): the person gets an entry, the contact stays, the fields are not touched by a run', async () => {
    const env = setup();
    const before = syntheticExport();
    const old = planOf(before);
    await applyPlan({ ...old, contacts: old.contacts.map((contact) => ({ ...contact, organisationSourceId: null, becomesPerson: false })) }, portsOf(env, before));
    expect(await contactsOf(env)).toHaveLength(5);
    const exported = syntheticExport(extend);
    const applied = await applyPlan(planOf(exported), portsOf(env, exported));
    expect(applied.contactDetails).toEqual({ persons: 1, addresses: 1, eInvoiceAddresses: 0, buyerReferences: 0 });
    expect(await contactsOf(env)).toHaveLength(5);
    expect((await organisationOf(env))['contact']).toMatchObject({ eInvoiceAddress: null, buyerReference: null });
  });

  it('a person that a document names stays a contact and never becomes an entry, also in a later run', async () => {
    const env = setup();
    const exported = syntheticExport((b) => {
      b.invoice({ id: 7777, date: '2024-02-01', contact: 902, positions: [{ rate: 20, net: 10000 }] });
    });
    for (let run = 0; run < 2; run += 1) {
      const applied = await applyPlan(planOf(exported), portsOf(env, exported));
      expect(applied.contactDetails).toBeUndefined();
    }
    expect(await contactsOf(env)).toHaveLength(5);
    expect((await organisationOf(env))['persons']).toEqual([]);
  });
});
